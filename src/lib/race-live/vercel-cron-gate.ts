import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { raceWindowOpen } from './phone';
import { PURGE_AFTER_MS } from './server';

/** The service-role client the feature reads take (lib/features/server.ts). */
type Db = NonNullable<Parameters<typeof readEnablementRows>[1]>;

/**
 * R12: the Vercel cron (vercel.json, every minute) that replaces the GitHub Actions loop in
 * .github/workflows/race-live.yml. Vercel crons on a merged branch run in production, so this gate
 * is what keeps it OFF: the scheduled call does nothing unless BOTH
 *   1. the `race_live_vercel_cron` feature has a club-scope row turned on (default off), and
 *   2. an active race_live_config is inside its poll window — or inside the day after the purge
 *      deadline (poll_to + 24 h … + 48 h), so the LiveTrack links still get deleted on schedule.
 * A read that fails is an error, never "off" and never "open": the caller answers 500 so it shows.
 */
export const VERCEL_CRON_FEATURE = 'race_live_vercel_cron' as const;
/** How long after the purge deadline the cron keeps waking up so raceLiveTick can purge. */
export const PURGE_WAKE_MS = 24 * 3600e3;

export type GateConfig = { event_id: string; active: boolean; poll_from: string | null; poll_to: string | null };

export type GateResult =
  | { open: true; events: string[] }
  | { open: false; skipped: 'flag_off' | 'no_race_window' };

/** Pure: which active configs need the tick at `nowMs` (polling window, or the purge day after). */
export function eventsNeedingTick(configs: GateConfig[], nowMs: number): string[] {
  return configs
    .filter((c) => {
      if (raceWindowOpen(c, nowMs)) return true;
      if (!c.active || !c.poll_to) return false;
      const purgeAt = Date.parse(c.poll_to) + PURGE_AFTER_MS;
      return nowMs > purgeAt && nowMs <= purgeAt + PURGE_WAKE_MS;
    })
    .map((c) => c.event_id);
}

/**
 * Is `race_live_vercel_cron` on club-wide? Shared by the cron gate below and the staff "pull now"
 * route (POST /api/admin/race-live/pull). A failed read throws — never "off", never "on".
 */
export async function vercelCronFlagOn(db: Db): Promise<boolean> {
  const { rows, failed } = await readEnablementRows([VERCEL_CRON_FEATURE], db);
  if (failed) throw new Error('race-live cron gate: feature_enablements read failed');
  return resolveClubScope(VERCEL_CRON_FEATURE, rows ?? []);
}

export async function vercelCronGate(db: Db, nowMs: number): Promise<GateResult> {
  if (!(await vercelCronFlagOn(db))) return { open: false, skipped: 'flag_off' };

  const { data, error } = await db.from('race_live_config').select('event_id, active, poll_from, poll_to').eq('active', true);
  if (error) {
    if (isMissingTable(error)) return { open: false, skipped: 'no_race_window' };
    throw new Error(`race-live cron gate: race_live_config read failed (${error.message ?? error.code ?? 'error'})`);
  }
  const events = eventsNeedingTick((data || []) as GateConfig[], nowMs);
  return events.length ? { open: true, events } : { open: false, skipped: 'no_race_window' };
}
