import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';

/**
 * "The coach still has to hear about this pain" — kept in the database from BEFORE the answer is saved
 * until the alert went out, so a request that died in between is finished by the next one.
 *
 * The alert used to fire when the saved answer turned to pain. A server that failed after the save and
 * before the alert left an answer that already said pain, so the retry had nothing new to tell.
 *
 * One `#ledger:` row of `scheduled_notifications` per run (never shown, never counted, never purged):
 *   - its id is derived from the runner and the run, so the primary key allows one, whoever asks first;
 *   - sent_count 0, last_sent_at null  = owed;
 *   - sent_count 0, last_sent_at T     = a request took it at T and is sending;
 *   - sent_count 1                     = told; title_en says whom (coach / managers), for the answer to a retry.
 * A pain taken back removes the row, so a pain reported again later is told again, as before.
 * An old answer has no row and is read as told: a re-save must not alert about it.
 */

type Db = SupabaseClient;

export const PAIN_ALERT_LEDGER_KIND = 'feedback_alert_ledger';

/** Longer than the route may run (maxDuration 60 s): past it, whoever took the alert is dead. */
export const PAIN_ALERT_LEASE_MS = 90_000;

export const LEDGER_TABLE = 'scheduled_notifications';
const TABLE = LEDGER_TABLE;

/** A stable UUID for the run's one row. It carries neither the runner nor the word pain. */
export function painAlertId(athleteId: string, garminActivityId: number): string {
  return ledgerId(`feedback-alert:${athleteId}:${garminActivityId}`);
}

/** A stable UUID from a name: the primary key then allows one row for it. Also the cron tick's (lib/cron/tick-ledger.ts). */
export function ledgerId(name: string): string {
  const h = createHash('sha256').update(name).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** What an alert is about. `hard` and `ask` have a record only behind notif_hard_ask_alert_retry (hard-ask-alert.ts). */
export type AlertWhy = 'pain' | 'hard' | 'ask';
export type RestWhy = Exclude<AlertWhy, 'pain'>;

export function feedbackAlertId(athleteId: string, garminActivityId: number, why: AlertWhy): string {
  return why === 'pain' ? painAlertId(athleteId, garminActivityId) : ledgerId(`feedback-alert:${athleteId}:${garminActivityId}:${why}`);
}

/**
 * The key of what a pain's record told the staff who may not see the pain. A "very hard" record that took over from a
 * pain taken back has that record's created_at, so the same key is found from it (forgetTakenBack).
 */
export const restObjectId = (athleteId: string, garminActivityId: number, claim: { objectId: string }): string =>
  `${painAlertId(athleteId, garminActivityId)}:${claim.objectId.slice(claim.objectId.lastIndexOf(':') + 1)}:rest`;

/** The rest of the same save, kept in the record's body_en: 'hard', 'ask' or 'hard ask'. */
export const restText = (rest: readonly RestWhy[]): string | null => rest.join(' ') || null;
export const restOf = (text: string | null | undefined): RestWhy[] =>
  (text ?? '').split(' ').filter((w): w is RestWhy => w === 'hard' || w === 'ask');

/** Who a pain report reached, as the runner's screen says it. */
export type PainTo = 'coach' | 'managers' | null;

/** An open record whose alert goes on under another one: since when it is owed, who is sending it, the tries made. */
export interface OpenSince { created_at: string; last_sent_at: string | null; recur_interval: number | null }

/**
 * Write "owed" unless the row is already there. False: this database has no such table (the old way then).
 * `rest`: what else this save says; a row left by a request that died before saving gets this save's.
 */
export async function owePainAlert(db: Db, id: string, athleteId: string, garminActivityId: number, rest?: readonly RestWhy[], from?: OpenSince): Promise<boolean> {
  const { error } = await db.from(TABLE).insert({
    id, kind: PAIN_ALERT_LEDGER_KIND, title_he: 'ledger', body_he: String(garminActivityId), url: `#ledger:feedback-alert:${id}`,
    audience_type: 'athlete', audience_id: athleteId, schedule_type: 'now',
    status: 'sent', last_sent_at: null, sent_count: 0, created_at: new Date().toISOString(),
    ...(rest?.length ? { body_en: restText(rest) } : {}),
    ...(from ?? {}),
  });
  if (!error) return true;
  if ((error as { code?: string }).code === '23505') {
    if (rest) {
      const again = await db.from(TABLE).update({ body_en: restText(rest) }).eq('id', id).eq('sent_count', 0);
      if (again.error) throw again.error;
    }
    return true;
  }
  if (isMissingTable(error)) return false;
  throw error;
}

/** The runner took the pain back: nothing is owed, and a later pain is a new one. */
export async function dropPainAlert(db: Db, id: string): Promise<void> {
  const { error } = await db.from(TABLE).delete().eq('id', id).eq('kind', PAIN_ALERT_LEDGER_KIND);
  if (error && !isMissingTable(error)) throw error;
}

export interface PainAlertClaim { id: string; stamp: string; objectId: string; rest: RestWhy[] }
/** Nothing to send. `to`: whom the record names; null for an old answer, which has none. */
export interface PainAlertTold { told: true; to: PainTo }

interface LedgerRow { sent_count: number; title_en?: string | null }
const toldBy = (row: LedgerRow | null): PainAlertTold =>
  ({ told: true, to: row?.title_en === 'coach' || row?.title_en === 'managers' ? row.title_en : null });

/**
 * Take the alert, for one request only: a conditional update, so of two at once one gets the row.
 * told = nothing to do (sent, or an old answer with no row); 'busy' = another request is sending it.
 */
export async function claimPainAlert(db: Db, id: string, now = Date.now()): Promise<PainAlertClaim | PainAlertTold | 'busy'> {
  const stamp = new Date(now).toISOString();
  const take = () => db.from(TABLE).update({ last_sent_at: stamp }).eq('id', id).eq('sent_count', 0);
  for (const attempt of [
    () => take().is('last_sent_at', null),
    () => take().lt('last_sent_at', new Date(now - PAIN_ALERT_LEASE_MS).toISOString()),
  ]) {
    const { data, error } = await attempt().select('created_at, body_en');
    if (error) {
      if (isMissingTable(error)) return toldBy(null);
      throw error;
    }
    const row = (data as Array<{ created_at: string; body_en: string | null }> | null)?.[0];
    // created_at tells this pain from an earlier one on the same run that was taken back.
    if (row) return { id, stamp, objectId: `${id}:${Date.parse(row.created_at)}`, rest: restOf(row.body_en) };
  }
  const { data, error } = await db.from(TABLE).select('sent_count, title_en').eq('id', id).maybeSingle();
  if (error) throw error;
  const row = data as LedgerRow | null;
  return row?.sent_count === 0 ? 'busy' : toldBy(row);
}

/** Everybody was told. Tried twice; if it still fails, the per-person keys stop a second alert. */
export async function settlePainAlert(db: Db, c: PainAlertClaim, to: PainTo): Promise<void> {
  for (let i = 0; i < 2; i++) {
    try {
      const { error } = await db.from(TABLE).update({ sent_count: 1, last_sent_at: null, title_en: to }).eq('id', c.id).eq('last_sent_at', c.stamp);
      if (!error) return;
    } catch { /* once more */ }
  }
  console.error('[pain] the alert went out and could not be marked as sent');
}

/** Not everybody was told: owed again, so the retry need not wait for the lease. */
export async function releasePainAlert(db: Db, c: PainAlertClaim): Promise<void> {
  try {
    await db.from(TABLE).update({ last_sent_at: null }).eq('id', c.id).eq('last_sent_at', c.stamp).eq('sent_count', 0);
  } catch { /* the lease runs out by itself */ }
}

/** Which (kind, object, person) keys of this alert are already on a row. A failed read throws: it is not "nobody". */
export async function painAlertTold(db: Db, objectIds: string[]): Promise<Set<string>> {
  const { data, error } = await db.from(TABLE).select('dedup_key').in('object_id', objectIds);
  if (error) {
    if (isMissingColumn(error)) return new Set(); // before migration 400 a row carries no key
    throw error;
  }
  return new Set(((data || []) as Array<{ dedup_key: string | null }>).map((r) => r.dedup_key ?? '').filter(Boolean));
}

/** Wait a little for the request that is sending. Null: it is still open, ask again. */
export async function waitForPainAlert(db: Db, id: string, opts: { tries?: number; everyMs?: number } = {}): Promise<PainAlertTold | null> {
  for (let i = 0; i < (opts.tries ?? 10); i++) {
    await new Promise((r) => setTimeout(r, opts.everyMs ?? 300));
    const { data, error } = await db.from(TABLE).select('sent_count, title_en').eq('id', id).maybeSingle();
    const row = data as LedgerRow | null;
    if (!error && (!row || row.sent_count > 0)) return toldBy(row);
  }
  return null;
}
