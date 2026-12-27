import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveClubScope } from '@/lib/features/flags';
import { enablementRows } from '@/lib/features/server';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import {
  LEDGER_TABLE, PAIN_ALERT_LEDGER_KIND, feedbackAlertId, owePainAlert, restOf, restText, type AlertWhy, type OpenSince, type RestWhy,
} from './pain-alert-ledger';

/**
 * The "very hard run" and "please answer" alerts, kept the way the pain alert is (pain-alert-ledger.ts): owed before
 * the answer is saved, taken by one request, finished by the next save or by the tick. Off = sent as before, and
 * lost when the server fails between the save and the alert.
 *
 * One record per ALERT, not per answer. One save with a very hard run and a question sends one alert ("very hard"),
 * so it has one record, `hard`, with `ask` as its rest. With a pain the record is the pain's, and its rest is what
 * the staff who may not see the pain are told.
 */

type Db = SupabaseClient;

export const HARD_ASK_ALERT_FEATURE = 'notif_hard_ask_alert_retry' as const;

/** Which of the three an answer says. */
export type Says = Record<AlertWhy, boolean>;

export function saysOf(row: { pain?: boolean | null; difficulty?: number | null; wants_feedback?: boolean | null } | null): Says {
  return { pain: row?.pain === true, hard: Number(row?.difficulty) >= 9, ask: row?.wants_feedback === true };
}

/** Club scope. A read that failed is "off": the alert then goes out as before. */
export async function hardAskAlertOn(db: Db): Promise<boolean> {
  const rows = await enablementRows(HARD_ASK_ALERT_FEATURE, db);
  return !!rows && resolveClubScope(HARD_ASK_ALERT_FEATURE, rows);
}

/**
 * The runner took something back: its record goes, so that saying it again later is told again, as before.
 * If that record was still open and carried something the answer still says, that part gets a record of its own first.
 */
export async function forgetTakenBack(db: Db, athleteId: string, run: number, was: Says, is: Says): Promise<void> {
  const whys: AlertWhy[] = ['pain', 'hard', 'ask'];
  const off = whys.filter((w) => was[w] && !is[w]);
  if (!off.length) return;
  const idOf = (w: AlertWhy) => feedbackAlertId(athleteId, run, w);
  const { data, error } = await db.from(LEDGER_TABLE).select('id, body_en, created_at, last_sent_at, recur_interval').in('id', whys.map(idOf)).eq('sent_count', 0);
  if (error) {
    if (isMissingTable(error)) return;
    throw error;
  }
  for (const row of (data || []) as Array<{ id: string; body_en: string | null } & OpenSince>) {
    const rest = restOf(row.body_en);
    const left = rest.filter((w) => is[w]);
    if (off.some((w) => idOf(w) === row.id)) {
      // Some may have been told this very thing already (the staff who may not see a pain): the new record goes on from
      // the old one, so they are found and skipped, and one being sent right now is waited for.
      const same = row.id === idOf('pain') && left[0] === rest[0];
      const from = same ? { created_at: row.created_at, last_sent_at: row.last_sent_at, recur_interval: row.recur_interval } : undefined;
      if (left.length) await owePainAlert(db, idOf(left[0]), athleteId, run, left.slice(1), from);
    } else if (left.length < rest.length) {
      const cut = await db.from(LEDGER_TABLE).update({ body_en: restText(left) }).eq('id', row.id).eq('sent_count', 0);
      if (cut.error) throw cut.error;
    }
  }
  const gone = await db.from(LEDGER_TABLE).delete().in('id', off.map(idOf)).eq('kind', PAIN_ALERT_LEDGER_KIND);
  if (gone.error) throw gone.error;
}

/** What one save newly says besides a pain, the one that names the alert first. */
export const newRest = (was: Says, is: Says): RestWhy[] => (['hard', 'ask'] as const).filter((w) => is[w] && !was[w]);

/** The switch is off: only leave no record behind that would silence the same alert once it is on again. Best-effort. */
export async function dropHardAskRecords(db: Db, athleteId: string, run: number, was: Says, is: Says): Promise<void> {
  try {
    await db.from(LEDGER_TABLE).delete().eq('kind', PAIN_ALERT_LEDGER_KIND)
      .in('id', (['hard', 'ask'] as const).filter((w) => was[w] && !is[w]).map((w) => feedbackAlertId(athleteId, run, w)));
  } catch { /* off is off: the save does not depend on it */ }
}
