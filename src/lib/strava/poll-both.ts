/**
 * The scheduled Strava poll for members who have BOTH Garmin and Strava.
 *
 * poll-rotation.ts asks only the members with no Garmin: "everybody else is already
 * polled by the Garmin pass". That holds for a run recorded on the watch and not for
 * one recorded in Strava alone (a phone, another watch), and with the webhook silent
 * nothing scheduled ever sees that run.
 *
 * Slower than the Strava-only poll and after it, because for these members it is the
 * second net: ONE member every second tick, whatever their number, so the cost is
 * fixed and only the wait grows. 18 h x 6 = 108 requests a day, on top of the
 * 432 of the Strava-only poll, out of Strava's 1,000 a day / 100 per 15 minutes.
 * With M such members each is asked about every M x 10 minutes of the window, and
 * the sync reads 14 days back, so a long wait delays a run and never loses it.
 *
 * Behind `strava_poll_both` (club switch, off).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { readClubEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';

/** One member on every Nth tick of the 5-minute cron. */
export const BOTH_EVERY_TICKS = 2;
const TICK_MINUTES = 5;
/** The sync window, Israel time (cron/sync FIRST_HOUR / LAST_HOUR). */
const WINDOW_START_MIN = 5 * 60;
const WINDOW_END_MIN = 23 * 60;
/** Turns in one day's window: 108. */
export const BOTH_TURNS_PER_DAY = (WINDOW_END_MIN - WINDOW_START_MIN) / (TICK_MINUTES * BOTH_EVERY_TICKS);
/** Strava already answered for this member (app open, webhook) this recently: the turn goes to the next one. */
export const BOTH_MIN_GAP_MS = 2 * 3_600_000;
/** After Strava refused the member's credential: one try a day. A reconnect clears the mark at once. */
export const BOTH_AUTH_RETRY_MS = 24 * 3_600_000;
/** Runs whose laps are fetched in one visit (2-3 requests each); the laps backfill brings the rest. */
export const BOTH_ENRICH_LIMIT = 3;
/** The least time left in the tick to start a visit. */
export const BOTH_MIN_MS = 25_000;

export interface BothCandidate { id: string; strava_last_sync_at?: string | null; strava_auth_failed_at?: string | null }

/**
 * Which turn this moment is, or null when this tick has none. Counted over the window
 * only: a plain clock count would give a club of 144 the same hour every day, and the
 * members whose hour is at night would never be asked.
 */
export function bothTurn(now = Date.now()): number | null {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  if (minute < WINDOW_START_MIN || minute >= WINDOW_END_MIN) return null;
  const tick = Math.floor((minute - WINDOW_START_MIN) / TICK_MINUTES);
  if (tick % BOTH_EVERY_TICKS !== 0) return null;
  const day = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / 86_400_000;
  return day * BOTH_TURNS_PER_DAY + tick / BOTH_EVERY_TICKS;
}

const within = (iso: string | null | undefined, ms: number, now: number) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) && now - t < ms;
};

/**
 * The member whose turn it is, or the next one who can be asked now. The turn moves by
 * one each time whatever happened before, so a member who keeps failing holds up nobody
 * and everybody's own turn comes round.
 */
export function pickBoth(members: BothCandidate[], turn: number, now = Date.now()): string | null {
  const sorted = [...members].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (let i = 0; i < sorted.length; i++) {
    const m = sorted[(turn + i) % sorted.length];
    if (within(m.strava_auth_failed_at, BOTH_AUTH_RETRY_MS, now)) continue;
    if (within(m.strava_last_sync_at, BOTH_MIN_GAP_MS, now)) continue;
    return m.id;
  }
  return null;
}

/** The club switch. Unreadable = off: the pass only ever adds requests. */
export async function pollBothEnabled(db: SupabaseClient): Promise<boolean> {
  try {
    const { rows, failed } = await readClubEnablementRows(['strava_poll_both'], db);
    return !failed && resolveClubScope('strava_poll_both', rows ?? []);
  } catch {
    return false;
  }
}

export interface PollBothResult { candidates: number; athleteId: string; synced: number; rateLimited?: true; authFailed?: true; error?: string }

/** One visit at most. null = switched off, not this tick's turn, or nobody to ask. */
export async function pollBothProviders(
  db: SupabaseClient,
  sync: (request: Request) => Promise<Response>,
  now = Date.now(),
): Promise<PollBothResult | null> {
  const turn = bothTurn(now);
  if (turn === null || !(await pollBothEnabled(db))) return null;
  const { data, error } = await db
    .from('athletes')
    .select('id, strava_last_sync_at, strava_auth_failed_at')
    .eq('status', 'active')
    .not('strava_auth', 'is', null)
    .not('garmin_auth', 'is', null)
    .returns<BothCandidate[]>();
  if (error) throw error;
  const athleteId = pickBoth(data ?? [], turn, now);
  if (!athleteId) return null;
  const body = await sync(new Request('http://internal/cron', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ athleteId, recentOnly: true, secondSource: true }),
  })).then((r) => r.json());
  const result = body?.results?.[0];
  const failure = result?.error ?? body?.error;
  return {
    candidates: data?.length ?? 0,
    athleteId,
    synced: body?.synced || 0,
    ...(result?.rateLimited ? { rateLimited: true as const } : {}),
    ...(result?.authFailed ? { authFailed: true as const } : {}),
    ...(failure ? { error: String(failure) } : {}),
  };
}
