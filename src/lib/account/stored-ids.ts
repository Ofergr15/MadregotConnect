import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { RANGE_KEY, rangeWithout } from '@/lib/packs/pace-range-model';
import { DRAFT_KEY, draftWithout } from '@/lib/plans/injured-pack';

/**
 * Rows that are kept under a person's id in tables with no `athlete_id` column, so neither the copies (./leftovers) nor
 * the purge (lib/admin/purge-athlete) found them. Both call this.
 *
 *   app_settings  packwelcome:<pack>:<person>            welcomed to a pack: the row goes
 *   app_settings  packjoin:<leader>:<pack>:<person>      a leader was told of them, or they were the leader: the row goes
 *   app_settings  birthday_year:<person>:<birthday>      what was prepared for their birthday story: its photos
 *                                                        and then the row, which is the only thing that says where they are.
 *                                                        A photo that somebody else's story also names stays
 *   app_settings  connectnudge:<person>, connectfail:<provider>:<person>   reminders to connect a watch: the row goes
 *   app_settings  watch_try:<person>                     the workout they tried on their own watch: the row goes
 *   app_settings  askclosed:<person>                     their question to the coach that was closed unanswered: the row goes
 *   app_settings  norunhandled:<person>                  their days without a run are being handled: the row goes
 *   app_settings  norunhandled:<somebody else>           they are who handles it (`by`): only their id comes out
 *   app_settings  injured_pack:<person>                  they wait for an easy week (lib/plans/injured-pack): the row goes
 *   app_settings  injured_pack:<somebody else>           they put them there (`by`): only their id comes out
 *   app_settings  injured_pack_draft                     a week of their own in that draft: only they come out of it, `by` too
 *   app_settings  pack_hidden:<person>:<run>             a result they hid from their pack (lib/packs/result-hidden): the row goes
 *   app_settings  pack_pace_range:<pack>                 they set a pack's range (`by` in its list): only their id comes out
 *   app_settings  chats_closed:<person>                  the chats they were taken out of when they were removed: the row goes
 *   app_settings  report_said:<person>:<report>:<by>     what they wrote, kept with a report of it: the row goes
 *   app_settings  report_said:<somebody>:<report>:<person>   they reported it: the row goes only when the report itself is gone
 *   app_settings  packwelcome:<pack>:<somebody else>     they sent the welcome (`by` in the value): only their id comes
 *                                                        out. The row stays, or the other person is welcomed again
 *   app_settings  feedback_question                      they wrote it (`by`): only their id comes out
 *   app_settings  event_cancelled:<event>                they cancelled the event (`by`): only their id comes out
 *   scheduled_notifications, kind plan_told              told of a week's plan (lib/plan-builder/week-told.ts)
 *   login_codes  set-email:<person>:<hash>               codes for an address they were adding (lib/account/set-email)
 *   feature_enablements, scope athlete                   opened or closed for them alone (the inquiries list too)
 *
 * Everything is read first, and one read that failed = nothing is deleted. Each key is taken apart and the id compared
 * whole, so an id that only begins or ends like theirs is never theirs. Never throws. `write: false` only counts.
 * Stays, as the record of who did what: `feature_enablement_audit`, and `set_by` on other people's switches.
 */
export interface StoredIdsReport { found: number; removed: Record<string, number>; failed: string[] }

type Err = { code?: string; message?: string } | null;
interface Setting { key: string; value: string | null; updated_at?: string }

const missingTable = (e: Err) => !!e && (e.code === '42P01' || e.code === 'PGRST205');
/** Keys per request: they travel in the address, and each is up to 90 characters. */
const KEYS = 40;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const partsOf = (key: string, prefix: string, length: number) => {
  const p = key.split(':');
  return p[0] === prefix && p.length === length ? p : null;
};
/** Is this row nothing but a note about this person? */
export function isTheirSetting(key: string, id: string): boolean {
  const join = partsOf(key, 'packjoin', 4);
  return partsOf(key, 'packwelcome', 3)?.[2] === id || join?.[1] === id || join?.[3] === id
    || partsOf(key, 'birthday_year', 3)?.[1] === id || partsOf(key, 'connectnudge', 2)?.[1] === id || partsOf(key, 'connectfail', 3)?.[2] === id
    || partsOf(key, 'watch_try', 2)?.[1] === id || partsOf(key, 'askclosed', 2)?.[1] === id
    || partsOf(key, 'norunhandled', 2)?.[1] === id || partsOf(key, 'injured_pack', 2)?.[1] === id
    || partsOf(key, 'pack_hidden', 3)?.[1] === id
    || partsOf(key, 'chats_closed', 2)?.[1] === id || partsOf(key, 'report_said', 4)?.[1] === id;
}

/** A row that stays, without their id in `by`. Null = it is not in there. */
export function withoutTheirId(s: Setting, id: string): string | null {
  if (s.key === DRAFT_KEY) return draftWithout(s.value, id);
  if (partsOf(s.key, RANGE_KEY, 2)) return rangeWithout(s.value, id);
  if (s.key !== 'feedback_question' && !partsOf(s.key, 'packwelcome', 3) && !partsOf(s.key, 'event_cancelled', 2) && !partsOf(s.key, 'norunhandled', 2)
    && !partsOf(s.key, 'injured_pack', 2)) return null;
  let v: Record<string, unknown> | null = null;
  try { v = JSON.parse(s.value ?? '') as Record<string, unknown>; } catch { return null; }
  if (!v || typeof v !== 'object' || v.by !== id) return null;
  // Whether a welcome that stopped halfway arrived is looked up by its sender. With no sender left it counts as sent.
  return JSON.stringify({ ...v, by: null, ...(v.state === 'sending' ? { state: 'sent' } : {}) });
}

/** The photos of a birthday story, as api/admin/birthdays/photo names them: a random name per upload, in a public bucket. */
export function birthdayPhotos(value: string | null): string[] {
  let photos: unknown;
  try { photos = (JSON.parse(value ?? '') as { photos?: unknown } | null)?.photos; } catch { return []; }
  return Object.values((photos && typeof photos === 'object' ? photos : {}) as Record<string, unknown>).flatMap((url) => {
    const path = typeof url === 'string' ? /\/feed-media\/(birthday\/[0-9a-f-]{36}\.(?:jpg|png|webp))(?:\?|$)/.exec(url)?.[1] : null;
    return path ? [path] : [];
  });
}

export async function eraseStoredIds(db: SupabaseClient, person: string, opts: { write?: boolean } = {}): Promise<StoredIdsReport> {
  const write = opts.write ?? true;
  const out: StoredIdsReport = { found: 0, removed: {}, failed: [] };
  // The database takes an id in capitals for the same one; a text key does not.
  const athleteId = person.toLowerCase();
  if (!UUID.test(athleteId)) return { ...out, failed: ['stored ids: not a person\'s id'] };

  // Asked twice, as in ./leftovers. A table that is not there holds nothing.
  const read = async <T>(what: string, page: (from: number, to: number) => PromiseLike<{ data: unknown; error: Err }>): Promise<T[]> => {
    const once = () => fetchAllRows<T>(async (from, to) => { const { data, error } = await page(from, to); return { data: data as T[] | null, error }; });
    try { return await once().catch((e: Err) => { if (missingTable(e)) throw e; return once(); }); } catch (e) {
      if (missingTable(e as Err)) return [];
      out.failed.push(`${what}: ${(e as Err)?.message ?? 'not read'}`);
      return [];
    }
  };
  const settings = (what: string, ...like: Array<[column: 'key' | 'value', pattern: string]>) => read<Setting>(what, (from, to) =>
    like.reduce((q, [column, pattern]) => q.like(column, pattern), db.from('app_settings').select('key, value, updated_at')).order('key').range(from, to));
  const [welcomed, joins, birthdays, nudges, connects, tries, asks, closed, said, reported, sentBy, question, cancels, noRun, noRunBy, easyWaits, easyWaitsBy, easyDraft, packHidden, packRange, told, own, codes] = await Promise.all([
    settings('app_settings packwelcome', ['key', `packwelcome:%:${athleteId}`]),
    settings('app_settings packjoin', ['key', 'packjoin:%'], ['key', `%:${athleteId}%`]),
    settings('app_settings birthday_year', ['key', `birthday_year:${athleteId}:%`]),
    settings('app_settings connectnudge', ['key', `connectnudge:${athleteId}`]),
    settings('app_settings connectfail', ['key', `connectfail:%:${athleteId}`]),
    settings('app_settings watch_try', ['key', `watch_try:${athleteId}`]),
    settings('app_settings askclosed', ['key', `askclosed:${athleteId}`]),
    settings('app_settings chats_closed', ['key', `chats_closed:${athleteId}`]),
    settings('app_settings report_said', ['key', `report_said:${athleteId}:%`]),
    settings('app_settings report_said by', ['key', 'report_said:%'], ['key', `%:${athleteId}`]),
    settings('app_settings packwelcome by', ['key', 'packwelcome:%'], ['value', `%${athleteId}%`]),
    settings('app_settings feedback_question', ['key', 'feedback_question'], ['value', `%${athleteId}%`]),
    settings('app_settings event_cancelled by', ['key', 'event_cancelled:%'], ['value', `%${athleteId}%`]),
    settings('app_settings norunhandled', ['key', `norunhandled:${athleteId}`]),
    settings('app_settings norunhandled by', ['key', 'norunhandled:%'], ['value', `%${athleteId}%`]),
    settings('app_settings injured_pack', ['key', `injured_pack:${athleteId}`]),
    settings('app_settings injured_pack by', ['key', 'injured_pack:%'], ['value', `%${athleteId}%`]),
    settings('app_settings injured_pack_draft', ['key', DRAFT_KEY], ['value', `%${athleteId}%`]),
    settings('app_settings pack_hidden', ['key', `pack_hidden:${athleteId}:%`]),
    settings('app_settings pack_pace_range by', ['key', `${RANGE_KEY}:%`], ['value', `%${athleteId}%`]),
    read<{ id: string }>('scheduled_notifications', (from, to) => db.from('scheduled_notifications').select('id').eq('kind', 'plan_told').eq('audience_type', 'athlete').eq('audience_id', athleteId).order('id').range(from, to)),
    read<{ id: string }>('feature_enablements', (from, to) => db.from('feature_enablements').select('id').eq('scope_type', 'athlete').eq('scope_id', athleteId).order('id').range(from, to)),
    read<{ id: string }>('login_codes', (from, to) => db.from('login_codes').select('id').like('email', `set-email:${athleteId}:%`).order('id').range(from, to)),
  ]);
  // A report goes with the row of whoever filed it. What was kept with it would stay with nobody to read it.
  const theirs = reported.flatMap((s) => { const p = partsOf(s.key, 'report_said', 4); return p?.[3] === athleteId ? [{ key: s.key, report: p[2] }] : []; });
  const still = new Set<string>();
  for (let i = 0; i < theirs.length; i += KEYS) {
    const some = theirs.slice(i, i + KEYS).map((t) => t.report);
    for (const r of await read<{ id: string }>('content_reports', (from, to) => db.from('content_reports').select('id').in('id', some).order('id').range(from, to))) still.add(r.id);
  }
  if (out.failed.length) return out;
  const orphans = theirs.filter((t) => !still.has(t.report)).map((t) => t.key);

  const keys = [...new Set([...welcomed, ...joins, ...birthdays, ...nudges, ...connects, ...tries, ...asks, ...closed, ...noRun, ...easyWaits, ...packHidden, ...said].map((s) => s.key).filter((k) => isTheirSetting(k, athleteId)).concat(orphans))];
  const blank = [...sentBy, ...question, ...cancels, ...noRunBy, ...easyWaitsBy, ...easyDraft, ...packRange].flatMap((s) => {
    const value = isTheirSetting(s.key, athleteId) ? null : withoutTheirId(s, athleteId);
    return value === null ? [] : [{ ...s, to: value }];
  });
  out.found = keys.length + blank.length + told.length + own.length + codes.length;
  if (!write) return out;

  const run = async (what: string, count: number, call: () => PromiseLike<{ error: Err }>) => {
    const once = async (): Promise<Err> => { try { return (await call()).error; } catch (e) { return { message: (e as Error)?.message ?? 'failed' }; } };
    const error = (await once()) && (await once());
    if (error) out.failed.push(`${what}: ${error.message}`);
    else out.removed[what] = (out.removed[what] ?? 0) + count;
  };
  let photos = [...new Set(birthdays.filter((s) => keys.includes(s.key)).flatMap((s) => birthdayPhotos(s.value)))];
  if (photos.length) {
    // The birthdays screen takes any link, so somebody else's story can name the same file: that photo stays.
    const everyone = await settings('birthday photos of others', ['key', 'birthday_year:%']);
    const shared = new Set(everyone.filter((s) => !keys.includes(s.key)).flatMap((s) => birthdayPhotos(s.value)));
    photos = out.failed.length ? [] : photos.filter((p) => !shared.has(p));
  }
  if (photos.length) await run('birthday photos', photos.length, () => db.storage.from('feed-media').remove(photos));
  // Not removed, or not known whose they are: the rows stay, or nobody would know where the photos are.
  const go = out.failed.length ? keys.filter((k) => !birthdays.some((s) => s.key === k)) : keys;
  for (let i = 0; i < go.length; i += KEYS) {
    const some = go.slice(i, i + KEYS);
    await run('app_settings', some.length, () => db.from('app_settings').delete().in('key', some));
  }
  // Only while it is what was read: a save made meanwhile is not overwritten. The question by its time, as its own save
  // does it: its words are too long for an address.
  for (const s of blank) {
    const [column, was] = s.key === 'feedback_question' || s.key === DRAFT_KEY || s.key.startsWith(`${RANGE_KEY}:`) ? ['updated_at', s.updated_at as string] : ['value', s.value as string];
    await run('app_settings (by)', 1, () => db.from('app_settings').update({ value: s.to }).eq('key', s.key).eq(column, was));
  }
  if (told.length) await run('scheduled_notifications (plan_told)', told.length, () => db.from('scheduled_notifications').delete().eq('kind', 'plan_told').eq('audience_type', 'athlete').eq('audience_id', athleteId));
  if (own.length) await run('feature_enablements', own.length, () => db.from('feature_enablements').delete().eq('scope_type', 'athlete').eq('scope_id', athleteId));
  if (codes.length) await run('login_codes', codes.length, () => db.from('login_codes').delete().like('email', `set-email:${athleteId}:%`));
  return out;
}

/** For a door that deletes the athlete row itself, right after it did. What failed is in the log. */
export async function eraseStoredIdsAfterDelete(db: SupabaseClient, athleteId: string): Promise<void> {
  const { failed } = await eraseStoredIds(db, athleteId);
  if (failed.length) console.error(`[delete] ${athleteId}: rows kept under this id were left:`, failed.join('; '));
}
