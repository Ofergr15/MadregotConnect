import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { runnerPositionLimiter } from '@/lib/race-live/load-guard';
import { mergePhonePosition, parsePhonePosition, phoneWriteAllowed } from '@/lib/race-live/phone';
import { fillOfflineGap } from '@/lib/race-live/gap-fill';
import { entriesWithSharing, writePosition } from '@/lib/race-live/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { isYouthCaller } from '@/lib/youth/world';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * POST { lat, lon, distanceM, elapsedSec, at } — the caller's OWN phone position during the race (b24).
 * DELETE — stop sharing: the caller's position row goes at once, and the stop is stored on their
 *   race_entries row (sharing_stopped_at, 225) so the LiveTrack poller does not write it back (Q26-5).
 * POST { …, resume: true } is the only thing that lifts that stop; a plain POST after a stop is 403.
 *
 * Identity is the JWT's (resolveVerifiedCaller); there is no athleteId in the body and no way to write
 * anyone else's row — not even as staff. Needs `race_live_phone` on for the caller, an active race window,
 * and a race_entries row that is not opted out. Stores ONE latest row (race_positions), the same row and
 * the same visibility/retention as LiveTrack positions (docs/race-live.md, "Phone location").
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.athleteId) return NextResponse.json({ error: 'no athlete', code: 'forbidden' }, { status: 403 });
  // U21 youth (migration 414): no live location for a youth athlete. Fails closed.
  if (await isYouthCaller(createServerClient(), caller)) return NextResponse.json({ error: 'youth', code: 'youth_no_live_location' }, { status: 403 });
  // Per-runner brake (task 176), before any DB read: a retry storm costs nothing downstream.
  const limitKey = `${eventId}:${caller.athleteId}`;
  if (!runnerPositionLimiter.allow(limitKey)) {
    return NextResponse.json({ error: 'rate-limited', code: 'rate_limited' }, { status: 429, headers: { 'retry-after': String(runnerPositionLimiter.retryAfterSec(limitKey)) } });
  }
  const db = createServerClient();
  if (!(await isFeatureEnabled('race_live_phone', caller.athleteId, db).catch(() => false))) return NextResponse.json({ error: 'off', code: 'forbidden' }, { status: 403 });
  const nowMs = Date.now();
  const body = await request.json().catch(() => null);
  const next = parsePhonePosition(body, nowMs);
  const resume = (body as { resume?: unknown } | null)?.resume === true;
  if (!next) return NextResponse.json({ error: 'bad-body', code: 'bad_request' }, { status: 400 });
  const [{ data: cfg }, entries, prev] = await Promise.all([
    db.from('race_live_config').select('active, poll_from, poll_to').eq('event_id', eventId).maybeSingle(),
    entriesWithSharing<{ live_opt_out: boolean; sharing_stopped_at?: string | null }>(db, eventId, 'live_opt_out', caller.athleteId),
    readPrev(db, eventId, caller.athleteId),
  ]);
  const entry = entries[0] ?? null;
  const reject = phoneWriteAllowed({ nowMs, cfg: cfg ?? null, entry, prev, next, resume });
  if (reject) {
    const status = reject === 'too-soon' ? 429 : reject === 'out-of-window' ? 409 : 403;
    return NextResponse.json({ error: reject }, { status });
  }
  if (resume && entry?.sharing_stopped_at) {
    await db.from('race_entries').update({ sharing_stopped_at: null }).eq('event_id', eventId).eq('athlete_id', caller.athleteId);
  }
  // Monotonic clamp / resumed-session continuation only against the phone's own previous point
  // (the watch's may be further along).
  const phonePrev = prev && prev.source !== 'livetrack' ? prev : null;
  // A restarted phone's offline gap, estimated (task 215; RACE_LIVE_GAP_FILL, default off).
  const { row, extra, estimatedGapM } = await fillOfflineGap(db, { eventId, athleteId: caller.athleteId, next, row: mergePhonePosition(phonePrev, next) });
  const { error } = await writePosition(db, {
    event_id: eventId, athlete_id: caller.athleteId, lat: next.lat, lon: next.lon,
    distance_m: row.distance_m, elapsed_sec: row.elapsed_sec, at: next.at, ...extra,
    source: 'phone',
  });
  if (error) {
    console.error('race-live position save', errorCode(error));
    return NextResponse.json({ error: 'save failed', code: 'internal' }, { status: 500 });
  }
  // On a resumed session the phone adds these to its own counters from now on.
  return NextResponse.json(row.baseDistanceM
    ? { ok: true, resumed: true, distanceM: row.distance_m, baseDistanceM: row.baseDistanceM, baseElapsedSec: row.baseElapsedSec, ...(estimatedGapM ? { estimatedGapM } : {}) }
    : { ok: true, distanceM: row.distance_m });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.athleteId) return NextResponse.json({ error: 'no athlete', code: 'forbidden' }, { status: 403 });
  const db = createServerClient();
  // The stop first, so a poll racing this request cannot re-create the row after the delete.
  const stop = await db.from('race_entries').update({ sharing_stopped_at: new Date().toISOString() })
    .eq('event_id', eventId).eq('athlete_id', caller.athleteId);
  if (stop.error && !isMissingColumn(stop.error, 'sharing_stopped_at')) {
    console.error('race-live stop sharing', errorCode(stop.error));
    return NextResponse.json({ error: 'delete failed', code: 'internal' }, { status: 500 });
  }
  const { error } = await db.from('race_positions').delete().eq('event_id', eventId).eq('athlete_id', caller.athleteId);
  if (error) {
    console.error('race-live position delete', errorCode(error));
    return NextResponse.json({ error: 'delete failed', code: 'internal' }, { status: 500 });
  }
  // durable: false = 225 not pasted yet, so the next LiveTrack poll may write the row back.
  return NextResponse.json({ ok: true, durable: !stop.error });
}

/** The caller's current row, with its writer (225); pre-migration without `source`. */
type PrevRow = { distance_m: number; elapsed_sec?: number | null; at: string; source?: string | null };
async function readPrev(db: ReturnType<typeof createServerClient>, eventId: string, athleteId: string): Promise<PrevRow | null> {
  const q = (cols: string) => db.from('race_positions').select(cols).eq('event_id', eventId).eq('athlete_id', athleteId).maybeSingle();
  const first = await q('distance_m, elapsed_sec, at, source');
  if (!first.error) return (first.data as unknown as PrevRow | null) ?? null;
  if (!isMissingColumn(first.error, 'source')) return null;
  return ((await q('distance_m, elapsed_sec, at')).data as unknown as PrevRow | null) ?? null;
}
