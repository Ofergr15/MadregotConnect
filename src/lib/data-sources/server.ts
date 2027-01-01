/**
 * Database half of the native data-sources routes. Self-only: every function
 * takes the athlete id the ROUTE resolved from the JWT — never one from a request.
 */
import { errorCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';
import { encrypt } from '@/lib/encryption';
import { NOT_REMOVED, wroteNothing } from '@/lib/auth/account-inactive';
import { clearConnectFailure } from './connect-failure';
import { accountConnected, connectedAccountRef } from '@/lib/garmin/account-change';
import { runnerDay } from '@/lib/watch/local-day';
import { PROVIDER_HEALTH_COLUMNS_101 } from '@/lib/providers/health';
import { historyImportStatus, readHistoryCursors } from '@/lib/garmin/history-schedule';
import {
  CONNECTED_AT_COLUMNS_192,
  buildDataSourcesPayload,
  type AthleteSourceRow,
  type DataSourcesPayload,
  type HistoryProgress,
  type RecentRun,
} from './native';

import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
type Db = SupabaseClient<any, any, any>;

/** Missing column (unapplied migration): Postgres 42703 / PostgREST PGRST204. */
export function isMissingColumn(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42703' || error?.code === 'PGRST204';
}

const BASE = `garmin_auth, strava_auth, data_source, ${PROVIDER_HEALTH_COLUMNS_101}`;

export async function readSourceRow(db: Db, athleteId: string): Promise<AthleteSourceRow | null> {
  const withNew = await db.from('athletes').select(`${BASE}, ${CONNECTED_AT_COLUMNS_192}`).eq('id', athleteId).maybeSingle();
  if (!withNew.error) return (withNew.data as AthleteSourceRow) ?? null;
  if (!isMissingColumn(withNew.error)) throw withNew.error;
  const pre = await db.from('athletes').select(BASE).eq('id', athleteId).maybeSingle();
  if (pre.error) throw pre.error;
  return (pre.data as AthleteSourceRow) ?? null;
}

/**
 * The status the screen draws. Reads the blob columns to answer "is there one",
 * and nothing derived from them leaves except booleans and timestamps.
 *
 * Runs that were not read are not "no runs yet": it throws. `done`: for the answer to something that was already
 * done (connected, disconnected, synced), which must not read as failed for that: the runs are left out and `runsUnread` says so.
 */
export async function loadDataSourcesStatus(db: Db, athleteId: string, opts: { done?: boolean } = {}): Promise<DataSourcesPayload | null> {
  const row = await readSourceRow(db, athleteId);
  if (!row) return null;

  const { data: runRows, error: runsError } = await db
    .from('athlete_activities')
    .select('id, activity_name, start_time, distance, duration, source').or(RUNS_ONLY_OR)
    .eq('athlete_id', athleteId)
    .order('start_time', { ascending: false })
    .limit(3);
  if (runsError && !opts.done) throw runsError;
  if (runsError) console.error('data-sources: the last runs were not read:', errorCode(runsError));
  const runs: RecentRun[] = (runRows ?? []).map((r: any) => ({
    id: String(r.id),
    name: r.activity_name ?? null,
    startTime: r.start_time,
    distanceM: r.distance ?? null,
    durationS: r.duration ?? null,
    source: r.source ?? null,
  }));

  let history: HistoryProgress = { state: 'none', imported: 0, reachedMonth: null };
  try {
    const cursors = await readHistoryCursors(db as any);
    const h = historyImportStatus(cursors[athleteId], !!row.garmin_auth);
    history = { state: h.state, imported: h.imported, reachedMonth: h.oldest ? h.oldest.slice(0, 7) : null };
  } catch {
    // History is a nicety on this screen; its absence must not blank the status.
  }
  return { ...buildDataSourcesPayload(row, runs, history), ...(runsError ? { runsUnread: true as const } : {}) };
}

/**
 * Encrypt and write the Garmin credential. The blob is built and stored here and
 * nowhere else — the caller gets one word, never the ciphertext.
 *
 * 'removed' = staff removed the person while they were signing in to Garmin: nothing was
 * written. The filter is in the UPDATE itself, an earlier read cannot see that. A write that
 * fails still throws.
 */
export async function storeGarminTokens(
  db: Db,
  athleteId: string,
  tokens: unknown,
  email: string,
  via: 'sso' | 'password',
  /** The phone's own, when it sent one (lib/watch/local-day). */
  timeZone?: unknown,
): Promise<'saved' | 'removed'> {
  const garmin_auth = encrypt({ email, tokens: tokens as Record<string, unknown>, lastAuth: new Date().toISOString() });
  const base = {
    garmin_auth,
    // A reconnect clears the old failure; the next sync stamps last_sync.
    garmin_auth_failed_at: null,
  };
  const now = new Date().toISOString();
  const before = await connectedAccountRef(db, athleteId);
  let written = await db.from('athletes').update({ ...base, garmin_connected_at: now, garmin_connected_via: via }).eq('id', athleteId).or(NOT_REMOVED).select('id, status');
  if (written.error) {
    if (!isMissingColumn(written.error)) throw written.error;
    written = await db.from('athletes').update(base).eq('id', athleteId).or(NOT_REMOVED).select('id, status');
    if (written.error) throw written.error;
  }
  if (wroteNothing(written.data)) return 'removed';
  await clearConnectFailure(db, 'garmin', athleteId);
  await accountConnected(db, athleteId, before, tokens, runnerDay(timeZone));
  return 'saved';
}

/** Runs kept + workouts still on the watch — the numbers the disconnect sheet shows. Not read is not 0: it throws. */
export async function disconnectCounts(db: Db, athleteId: string, today: string): Promise<{ runsKept: number; workoutsOnWatch: number }> {
  const [runs, wk] = await Promise.all([
    db.from('athlete_activities').select('id', { count: 'exact', head: true }).or(RUNS_ONLY_OR).eq('athlete_id', athleteId),
    db.from('workout_deliveries').select('id', { count: 'exact', head: true })
      .eq('athlete_id', athleteId).eq('status', 'success').gte('workout_date', today),
  ]);
  // No table yet is none.
  for (const { error } of [runs, wk]) if (error && !isSchemaMissing(error)) throw error;
  return { runsKept: runs.count ?? 0, workoutsOnWatch: wk.count ?? 0 };
}
