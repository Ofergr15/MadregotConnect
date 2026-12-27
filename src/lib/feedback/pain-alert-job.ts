import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveClubScope } from '@/lib/features/flags';
import { enablementRows } from '@/lib/features/server';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { sendFeedbackAlerts } from './feedback-alerts';
import { hardAskAlertOn, saysOf, type Says } from './hard-ask-alert';
import { PAIN_ALERT_LEASE_MS, PAIN_ALERT_LEDGER_KIND, claimPainAlert, feedbackAlertId, releasePainAlert, type AlertWhy } from './pain-alert-ledger';

/**
 * The tick's half of the pain alert: a request that died after saving a pain leaves the alert owed
 * (pain-alert-ledger.ts), and until now only the runner's next save of that run finished it. Someone who
 * closed the app saw "saved" and never sent again.
 *
 * It takes the alert by the same claim as a save does, so a save and a tick at once send it once, and sends
 * through the same function, so the people and the words are the same. The people already on a row are skipped.
 *
 * The "very hard" and "please answer" alerts go the same way behind their own switch (hard-ask-alert.ts).
 */

type Db = SupabaseClient;

export const PAIN_ALERT_JOB_FEATURE = 'notif_pain_alert_job' as const;

/** Nothing older is sent: a day later "reports pain" is no longer news, and the coach's list shows it anyway. */
export const PAIN_ALERT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A younger one may still belong to a request that is running. */
export const PAIN_ALERT_MIN_AGE_MS = PAIN_ALERT_LEASE_MS + 30_000;
/** The tick has 60 s for everything it does. */
export const PAIN_ALERTS_PER_TICK = 5;
/**
 * How old the alert must be for each try: at once, then 30 minutes, 2, 8 and 22 hours. Five tries on five ticks in a
 * row would all fall inside one longer outage. The tries made are counted in the row's recur_interval.
 */
export const PAIN_ALERT_TRY_AT_MS: readonly number[] = [0, 30, 2 * 60, 8 * 60, 22 * 60].map((min) => min * 60_000);

const TABLE = 'scheduled_notifications';

interface OpenRow { id: string; created_at: string; audience_id: string | null; body_he: string | null; recur_interval: number | null }

/** What the saved answer says now; nothing when it was withdrawn or never saved. Null: could not be read. */
async function saysNow(db: Db, athleteId: string, run: number): Promise<Says | null> {
  const read = (cols: string) => db.from('workout_feedback').select(cols).eq('athlete_id', athleteId).eq('garmin_activity_id', run).maybeSingle();
  let { data, error } = await read('pain, difficulty, wants_feedback, withdrawn_at');
  if (error && isMissingColumn(error)) ({ data, error } = await read('pain, difficulty, wants_feedback')); // before migration 191
  if (error) return null;
  const row = data as unknown as { pain?: boolean | null; difficulty?: number | null; wants_feedback?: boolean | null; withdrawn_at?: string | null } | null;
  return saysOf(row?.withdrawn_at ? null : row);
}

export async function runOpenPainAlerts(db: Db, now: Date = new Date()): Promise<{ sent: number; missed: number }> {
  const out = { sent: 0, missed: 0 };
  const flags = await enablementRows(PAIN_ALERT_JOB_FEATURE, db);
  const hardAsk = await hardAskAlertOn(db);
  const whys: AlertWhy[] = [
    ...(flags && resolveClubScope(PAIN_ALERT_JOB_FEATURE, flags) ? ['pain' as const] : []),
    ...(hardAsk ? ['hard' as const, 'ask' as const] : []),
  ];
  if (!whys.length) return out;

  // Who already heard is known by dedup_key (migration 400). Without it a second try would tell them again.
  const keys = await db.from(TABLE).select('dedup_key').limit(1);
  if (keys.error) {
    if (isMissingColumn(keys.error) || isMissingTable(keys.error)) return out;
    throw keys.error;
  }

  const at = now.getTime();
  const { data, error } = await db.from(TABLE).select('id, created_at, audience_id, body_he, recur_interval')
    .eq('kind', PAIN_ALERT_LEDGER_KIND).eq('sent_count', 0)
    .gte('created_at', new Date(at - PAIN_ALERT_MAX_AGE_MS).toISOString())
    .lte('created_at', new Date(at - PAIN_ALERT_MIN_AGE_MS).toISOString())
    .order('created_at', { ascending: true }).limit(200);
  if (error) throw error;

  const due = (r: OpenRow) => at - Date.parse(r.created_at) >= (PAIN_ALERT_TRY_AT_MS[r.recur_interval ?? 0] ?? Infinity);
  const open = ((data || []) as OpenRow[]).filter(due).flatMap((row) => {
    const athleteId = row.audience_id ?? '';
    const run = Number(row.body_he);
    // The row must be the one of this runner and this run, and of an alert whose switch is on.
    const why = Number.isSafeInteger(run) ? whys.find((w) => feedbackAlertId(athleteId, run, w) === row.id) : undefined;
    return why ? [{ row, athleteId, run, why }] : [];
  }).slice(0, PAIN_ALERTS_PER_TICK);
  for (const { row, athleteId, run, why } of open) {
    try {
      const claim = await claimPainAlert(db, row.id, Date.now());
      if (typeof claim !== 'object' || !('objectId' in claim)) continue; // told, or a save is sending it now
      const counted = await db.from(TABLE).update({ recur_interval: (row.recur_interval ?? 0) + 1 }).eq('id', row.id);
      // Read after the claim: the runner may have taken it back, or the answer was never saved.
      const says = counted.error ? null : await saysNow(db, athleteId, run);
      if (!says?.[why]) {
        await releasePainAlert(db, claim);
        if (says === null) out.missed++;
        continue;
      }
      const rest = hardAsk ? claim.rest.filter((w) => says[w]) : [];
      const r = await sendFeedbackAlerts(db, {
        athleteId, garminActivityId: run, claim,
        painNew: why === 'pain', hardNew: why === 'hard' || rest.includes('hard'), askNew: why === 'ask' || rest.includes('ask'),
      });
      if (r.missed) out.missed++;
      else out.sent++;
    } catch (err) {
      out.missed++;
      console.error('[pain] an open alert was not sent by the tick:', (err as Error)?.name);
    }
  }
  return out;
}
