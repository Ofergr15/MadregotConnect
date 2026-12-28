/**
 * OFFLINE GAP FILL (round 8, task 215; the #250 dry-run finding). When a runner's phone restarts
 * mid-race (app killed, reboot) it comes back with `resume: true` and counters from 0, and
 * mergePhonePosition continues the track from where it stood. The distance run while the phone
 * was OFF was lost: 703 m for a 3-minute restart in the dry run, so the board shows the runner
 * behind where they really are for the rest of the race.
 *
 * With RACE_LIVE_GAP_FILL=1 (default OFF) the server estimates that gap from the next fresh
 * position and adds it to the track — distance only (elapsed already keeps the wall clock), and
 * marked as estimated: race_positions.gap_fill_m (migration 365) holds how many metres of the
 * stored distance are estimated, and the response says `estimatedGapM`.
 *
 * The estimate (pure, below): the time the phone was off × the runner's own pace so far, never
 * less than the straight line from the last point to the new session's start (a straight line is
 * the shortest the runner can have gone), never faster than MAX_GAP_SPEED_MPS, and nothing for an
 * outage longer than MAX_GAP_SEC (too long to guess).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { PHONE_MAX_DISTANCE_M, phoneEtaSec, type PhonePosition } from './phone';
import { errorCode } from '@/lib/errors/swallowed';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient;

/** Faster than a 2:34/km pace is not a marathoner's gap. */
export const MAX_GAP_SPEED_MPS = 6.5;
/** An outage longer than this is not filled. */
export const MAX_GAP_SEC = 60 * 60;
/** The runner's pace needs this much track behind it to be a pace. */
const MIN_PACE_TRACK_M = 500;

export function gapFillEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.RACE_LIVE_GAP_FILL === '1' || env.RACE_LIVE_GAP_FILL === 'true';
}

/** Great-circle distance in metres. */
export function haversineM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface GapPrev { distance_m: number; elapsed_sec: number | null; at: string; lat: number | null; lon: number | null }

/** Wall-clock seconds the phone was off: between the last point and this one, minus what the new session itself has run. */
export function offlineSec(prev: Pick<GapPrev, 'at'>, next: Pick<PhonePosition, 'at' | 'elapsedSec'>): number {
  return (Date.parse(next.at) - Date.parse(prev.at)) / 1000 - next.elapsedSec;
}

/** Metres run while the phone was off, estimated; 0 when there is nothing sound to go on. */
export function estimateGapM(prev: GapPrev, next: PhonePosition): number {
  const offSec = offlineSec(prev, next);
  if (!(offSec > 0) || offSec > MAX_GAP_SEC) return 0;
  const paceGap = prev.distance_m >= MIN_PACE_TRACK_M && (prev.elapsed_sec ?? 0) > 0
    ? offSec * (prev.distance_m / (prev.elapsed_sec as number))
    : 0;
  // The new session's start is at most next.distanceM back from here, so at least this was run offline.
  const straight = prev.lat !== null && prev.lon !== null ? haversineM({ lat: prev.lat, lon: prev.lon }, next) : 0;
  const floor = Math.max(0, straight - next.distanceM);
  const est = Math.min(Math.max(paceGap, floor), offSec * MAX_GAP_SPEED_MPS);
  return Math.max(0, Math.round(est));
}

export interface MergedRow { distance_m: number; elapsed_sec: number; baseDistanceM: number; baseElapsedSec: number }

/**
 * For a write mergePhonePosition treated as a restart (baseDistanceM > 0): the merged row with the
 * estimated gap added, plus the extra column to store. Anything else — flag off, not a restart,
 * migration 365 missing, a read error — returns the row unchanged and nothing extra.
 */
export async function fillOfflineGap(
  db: Db,
  p: { eventId: string; athleteId: string; next: PhonePosition; row: MergedRow; env?: Record<string, string | undefined> },
): Promise<{ row: MergedRow; extra: Record<string, number>; estimatedGapM: number }> {
  const none = { row: p.row, extra: {}, estimatedGapM: 0 };
  if (!gapFillEnabled(p.env) || !p.next.resume || !(p.row.baseDistanceM > 0)) return none;
  try {
    const { data, error } = await db.from('race_positions')
      .select('distance_m, elapsed_sec, at, lat, lon, gap_fill_m, gap_fill_sec')
      .eq('event_id', p.eventId).eq('athlete_id', p.athleteId).maybeSingle();
    if (error) {
      if (!isMissingColumn(error)) console.error('race-live gap fill read', error.message);
      return none;
    }
    if (!data) return none;
    const prev = data as GapPrev & { gap_fill_m: number | null; gap_fill_sec: number | null };
    const gap = estimateGapM(prev, p.next);
    if (!gap) return none;
    const baseDistanceM = p.row.baseDistanceM + gap;
    const distance_m = Math.min(PHONE_MAX_DISTANCE_M, baseDistanceM + p.next.distanceM);
    const added = distance_m - p.row.distance_m;
    if (added <= 0) return none;
    return {
      row: { ...p.row, distance_m, baseDistanceM: baseDistanceM - (gap - added) },
      // Task 259: the seconds of that estimated stretch too, so pace / ETA can leave the whole segment out.
      extra: { gap_fill_m: (prev.gap_fill_m ?? 0) + added, gap_fill_sec: (prev.gap_fill_sec ?? 0) + Math.round(offlineSec(prev, p.next)) },
      estimatedGapM: added,
    };
  } catch (err) {
    console.error('race-live gap fill', errorCode(err));
    return none;
  }
}

// ─── Reading it back (task 259) ──────────────────────────────────────────────
// An estimated segment is FLAGGED (the board's position carries `estimatedM`) and EXCLUDED FROM
// PACE: the ETA is the runner's measured pace — (distance_m − gap_fill_m) over
// (elapsed_sec − gap_fill_sec) — times the race distance, so a guess never speeds a runner up or
// slows them down. The native-side contract is in docs/race-live.md ("Offline gap fill").

export interface StoredPosition { distance_m: number; elapsed_sec: number | null; gap_fill_m?: number | null; gap_fill_sec?: number | null }

/** Metres of the stored distance that are estimated; null when none. */
export function estimatedMetres(p: StoredPosition): number | null {
  const m = Number(p.gap_fill_m);
  return Number.isFinite(m) && m > 0 ? Math.round(m) : null;
}

/** The measured part of a stored position: the estimated distance and its offline seconds taken out. */
export function measuredPart(p: StoredPosition): { distanceM: number; elapsedSec: number } {
  const gm = estimatedMetres(p) ?? 0;
  const gs = gm > 0 ? Math.max(0, Number(p.gap_fill_sec) || 0) : 0;
  return { distanceM: Math.max(0, p.distance_m - gm), elapsedSec: Math.max(0, (p.elapsed_sec ?? 0) - gs) };
}

/** Finish ETA from the measured pace only (phoneEtaSec on the measured part). */
export function measuredEtaSec(p: StoredPosition): number | null {
  const m = measuredPart(p);
  return phoneEtaSec(m.distanceM, m.elapsedSec);
}

const POSITION_COLS = 'athlete_id, lat, lon, distance_m, elapsed_sec, at';

/** race_positions for an event, with the gap-fill columns when migrations 365 + 384 are in (else without). */
export async function readRacePositions(db: Db, eventId: string): Promise<Array<StoredPosition & { athlete_id: string; lat: number; lon: number; at: string }>> {
  const full = await db.from('race_positions').select(`${POSITION_COLS}, gap_fill_m, gap_fill_sec`).eq('event_id', eventId);
  if (!full.error) return full.data || [];
  // A failed read must not look like "nobody has a position" (Q29-4, lib/race-live/server.ts checked()).
  if (!isMissingColumn(full.error)) throw new Error(`race-live read failed (race_positions): ${full.error.message ?? full.error.code ?? 'error'}`);
  const plain = await db.from('race_positions').select(POSITION_COLS).eq('event_id', eventId);
  if (plain.error) throw new Error(`race-live read failed (race_positions): ${plain.error.message ?? plain.error.code ?? 'error'}`);
  return plain.data || [];
}
