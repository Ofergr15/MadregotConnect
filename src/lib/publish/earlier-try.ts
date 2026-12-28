import { errorCode } from '@/lib/errors/swallowed';
import { createHash, randomUUID } from 'node:crypto';
import type { createServerClient } from '@/lib/supabase/server';
import type { AudienceTarget } from './model';

/**
 * A message to several packs or people that failed part-way: the second try skips whoever already got it.
 *
 * Before a message goes to more than one target, the sender's `app_settings` row keeps which scheduled_notifications row is
 * each target's (ids only, no names and no text). It is dropped when everybody was sent to, so a second send after a full
 * success is a new message, as always. When it is still there within ten minutes of the try's end, those rows are the proof: 'sent' to at
 * least one device = got it. Not guessed: a failed read, a row that was sent and could not be marked, a
 * target whose send stopped in the middle. Then EarlierTryUnsure, and nothing is sent.
 *
 * To the whole club (R125-02) it is kept after a full success too: a double tap, or an answer that got lost, sent it to
 * everybody twice. The same words within the same ten minutes are that message again, and nothing is sent.
 */
type Db = ReturnType<typeof createServerClient>;
type State = 'open' | 'failed' | 'done';
export interface TryRecord { at: string; state: State; messageId: string | null; rows: Array<{ to: string; id: string; unsure?: true }> }
type Row = { id: string; status: string; sent_count: number | null; next_run_at: string | null };
type Store = Record<string, TryRecord>;

export const RETRY_WITHIN_MS = 10 * 60_000;
/** A try with no end written may still be running (Vercel stops a request after five minutes). */
const MAY_RUN_MS = 5 * 60_000 + 10_000;

export class EarlierTryUnsure extends Error {}
export const EARLIER_TRY_UNSURE = {
  code: 'earlier_try_unsure',
  error: 'לא ברור מי כבר קיבל את ההודעה הזו בניסיון הקודם. ייתכן שחלק כבר קיבלו אותה, ולכן לא נשלח עכשיו כלום.',
} as const;

export const targetKey = (t: AudienceTarget) => `${t.audience_type}:${t.audience_id ?? ''}`;
const settingKey = (sender: string) => `publish_tries:${sender}`;
/** The same message: same words, same picture, same kind of audience. */
export const messageKey = (m: { mode: string; text: string; imageUrl: string | null }) =>
  createHash('sha256').update(JSON.stringify([m.mode, m.text, m.imageUrl])).digest('hex').slice(0, 32);

const fresh = (r: TryRecord | undefined, now: number) => !!r && now - Date.parse(r.at) < RETRY_WITHIN_MS;

async function readStore(db: Db, sender: string): Promise<Store> {
  const { data, error } = await db.from('app_settings').select('value').eq('key', settingKey(sender)).maybeSingle();
  if (error) throw error;
  const v = (data as { value?: unknown } | null)?.value;
  if (!v) return {};
  return (typeof v === 'string' ? JSON.parse(v) : v) as Store;
}

/** Writes one message's record, or takes it away (null). Records older than ten minutes go with it. */
async function writeTry(db: Db, sender: string, key: string, record: TryRecord | null): Promise<void> {
  const now = Date.now();
  const store = Object.fromEntries(Object.entries(await readStore(db, sender)).filter(([k, r]) => k !== key && fresh(r, now)));
  if (record) store[key] = record;
  const { error } = await db.from('app_settings')
    .upsert({ key: settingKey(sender), value: JSON.stringify(store), updated_at: new Date(now).toISOString() }, { onConflict: 'key' });
  if (error) throw error;
}

export interface EarlierTry {
  record: TryRecord | null;
  /** Targets that surely got it. */
  got: Set<string>;
  /** Sent to, and no device took it: their row, to be used again, so their inbox does not show the message twice. */
  again: Map<string, string>;
  /** Devices that took it at the ones who got it. */
  phones: number;
}
export const NO_EARLIER_TRY: EarlierTry = { record: null, got: new Set(), again: new Map(), phones: 0 };

/** What the earlier try of this very message left. Throws EarlierTryUnsure when it left something that is not known.
 * `club`: to everybody, so one that went out in full counts too. */
export async function earlierTry(db: Db, sender: string, key: string, targets: AudienceTarget[], club = false): Promise<EarlierTry> {
  const none = NO_EARLIER_TRY;
  try {
    const record = (await readStore(db, sender))[key];
    const now = Date.now();
    if (!record || !fresh(record, now)) return none;
    const rows = new Map<string, Row>();
    for (let i = 0; i < record.rows.length; i += 100) {
      const { data, error } = await db.from('scheduled_notifications').select('id, status, sent_count, next_run_at').in('id', record.rows.slice(i, i + 100).map((r) => r.id));
      if (error) throw error;
      for (const r of (data || []) as Row[]) rows.set(r.id, r);
    }
    const left = record.rows.map((r) => ({ ...r, row: rows.get(r.id) }));
    // Everybody was sent to; only the record stayed behind. So this is a new message.
    if (!club && record.state === 'open' && new Set(left.filter((r) => r.row?.status === 'sent').map((r) => r.to)).size === new Set(left.map((r) => r.to)).size) return none;
    const asked = new Set(targets.map(targetKey));
    const mine = left.filter((r) => asked.has(r.to));
    if (!mine.length) return { ...none, record };
    const ended = club && mine.every((r) => r.row?.status === 'sent' && !r.row.next_run_at);
    if (record.state === 'open' && !ended && now - Date.parse(record.at) < MAY_RUN_MS) throw new EarlierTryUnsure('still running, or cut');
    const got = new Set<string>(); const again = new Map<string, string>(); const unsure = new Set<string>(); let phones = 0;
    for (const { to, id, row, unsure: cut } of mine) {
      if (row?.status === 'sent' && (row.sent_count ?? 0) > 0) { got.add(to); phones += row.sent_count ?? 0; }
      // A row left for the scanner is 'sent' from the moment it is taken, with the count written after: 0 is not "nobody" there.
      else if (cut || row?.status === 'scheduled' || (row?.status === 'sent' && row.next_run_at)) unsure.add(to);
      else if (row?.status === 'sent') again.set(to, id);
    }
    if ([...unsure].some((to) => !got.has(to))) throw new EarlierTryUnsure('sent, or not');
    for (const to of got) again.delete(to);
    return { record, got, again, phones };
  } catch (err) {
    if (err instanceof EarlierTryUnsure) throw err;
    throw new EarlierTryUnsure('not read', { cause: err });
  }
}

/** Before the first send: whose row is whose. Null when one target alone (not the club) is sent to and nothing came before. Throws when it could not be kept. */
export async function openTry(db: Db, sender: string, key: string, prior: EarlierTry, targets: AudienceTarget[], total: number, messageId: string | null, club = false):
Promise<{ record: TryRecord; idOf: Map<string, string> } | null> {
  if (total < 2 && !prior.record && !club) return null;
  const idOf = new Map(targets.map((t) => [targetKey(t), prior.again.get(targetKey(t)) ?? randomUUID()]));
  const known = new Set((prior.record?.rows ?? []).map((r) => r.id));
  const record: TryRecord = {
    at: new Date().toISOString(), state: 'open', messageId,
    rows: [...(prior.record?.rows ?? []), ...[...idOf].filter(([, id]) => !known.has(id)).map(([to, id]) => ({ to, id }))],
  };
  await writeTry(db, sender, key, record);
  return { record, idOf };
}

/** The try ended: kept while somebody was left out, dropped when nobody was (or nobody was sent to). To the club it is kept once it went.
 * `cut`: the target whose send threw, so some of them may have it. Never throws; false = not written. */
export async function closeTry(db: Db, sender: string, key: string, record: TryRecord, done: Set<string>, cut: string | null = null, club = false): Promise<boolean> {
  const left = record.rows.some((r) => !done.has(r.to));
  const keep = (done.size > 0 || !!cut) && (club || left);
  const rows = record.rows.map((r) => (r.to === cut ? { ...r, unsure: true as const } : r));
  for (let i = 0; i < 2; i++) {
    try { await writeTry(db, sender, key, keep ? { ...record, rows, at: new Date().toISOString(), state: left ? 'failed' : 'done' } : null); return true; } catch (err) {
      console.error('[publish/earlier-try] the end of a try was not kept:', errorCode(err));
    }
  }
  return false;
}

/** The words for a send that stopped part-way. `safe`: a second try is known to skip whoever got it. */
export function partlySentText(mode: string, reached: number, total: number, safe: boolean): string {
  const said = `השליחה נעצרה באמצע: ההודעה הגיעה ל־${reached} מתוך ${total} ${mode === 'groups' ? 'דבוקות' : 'אנשים'}.`;
  return safe
    ? `${said} אפשר לשלוח אותה שוב בעשר הדקות הקרובות, ומי שכבר קיבל לא יקבל שוב.`
    : `${said} לא בטוח שמי שכבר קיבל לא יקבל שוב, ולכן עדיף לא לשלוח את אותה הודעה לכולם.`;
}
/** The club has it already: said with how to send the same words on purpose. */
export const ALREADY_SENT = 'ההודעה הזו כבר נשלחה לכולם בעשר הדקות האחרונות, ולכן לא נשלחה שוב. כדי לשלוח אותה שוב בכוונה אפשר לחכות עשר דקות או לשנות את הנוסח.';
export const skippedText = (mode: string, n: number) => (mode === 'all' ? ALREADY_SENT : mode === 'groups'
  ? `דבוקות שכבר קיבלו את ההודעה בניסיון הקודם, ולא נשלח להן שוב: ${n}.`
  : `אנשים שכבר קיבלו את ההודעה בניסיון הקודם, ולא נשלח להם שוב: ${n}.`);
