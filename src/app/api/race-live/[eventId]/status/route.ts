import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { cleanSplits, isPointKey, type Split } from '@/lib/race-live/core';
import { raceWindowOpen } from '@/lib/race-live/phone';
import { raceDayStatus, type StatusRunnerInput } from '@/lib/race-live/status';
import { readOfficialState } from '@/lib/race-live/official-results-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/race-live/{eventId}/status — staff: the race-day screen's live half (task 241).
 * Sharing runners with the viewer's line, stale / finished counts and the race errors of the
 * last 10 min (rules in lib/race-live/status.ts). Positions are read only while the race window
 * is open, and only distance + age leave the server. Read-only, no-store.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser && !caller.isStaff) return NextResponse.json({ error: 'Staff only', code: 'staff_required' }, { status: 403 });
  const db = createServerClient();
  try {
    const nowMs = Date.now();
    const [cfg, entries, splits] = await Promise.all([
      db.from('race_live_config').select('active, poll_from, poll_to, last_polled_at, last_error, fail_count').eq('event_id', eventId).maybeSingle(),
      db.from('race_entries').select('athlete_id, bib, live_opt_out, livetrack_state, livetrack_polled_at').eq('event_id', eventId),
      db.from('race_splits').select('athlete_id, point, elapsed_sec').eq('event_id', eventId),
    ]);
    if (cfg.error || entries.error || splits.error) throw cfg.error || entries.error || splits.error;
    const rows = (entries.data || []) as Array<{ athlete_id: string; bib: string | null; live_opt_out: boolean | null; livetrack_state: string | null; livetrack_polled_at: string | null }>;
    const sharingIds = rows.filter((e) => !e.live_opt_out).map((e) => String(e.athlete_id));
    const windowOpen = raceWindowOpen(cfg.data ? { active: !!cfg.data.active, poll_from: cfg.data.poll_from ?? null, poll_to: cfg.data.poll_to ?? null } : null, nowMs);
    const [people, positions] = await Promise.all([
      sharingIds.length ? db.from('athletes').select('id, name').in('id', sharingIds) : Promise.resolve({ data: [], error: null }),
      windowOpen && sharingIds.length
        ? db.from('race_positions').select('athlete_id, distance_m, elapsed_sec, at').eq('event_id', eventId).in('athlete_id', sharingIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (people.error || positions.error) throw people.error || positions.error;
    const nameOf = new Map(((people.data || []) as Array<{ id: string; name: string | null }>).map((p) => [String(p.id), p.name ?? '']));
    const posOf = new Map(((positions.data || []) as Array<{ athlete_id: string; distance_m: number; elapsed_sec: number | null; at: string }>)
      .map((p) => [String(p.athlete_id), { distanceM: p.distance_m, elapsedSec: p.elapsed_sec ?? null, at: p.at }]));
    const splitsOf = new Map<string, Split[]>();
    for (const s of (splits.data || []) as Array<{ athlete_id: string; point: string; elapsed_sec: number }>) {
      if (!isPointKey(s.point)) continue;
      const list = splitsOf.get(String(s.athlete_id)) ?? [];
      list.push({ point: s.point, elapsedSec: s.elapsed_sec });
      splitsOf.set(String(s.athlete_id), list);
    }
    const runners: StatusRunnerInput[] = rows.map((e) => {
      const id = String(e.athlete_id);
      const optOut = e.live_opt_out === true;
      return {
        athleteId: id, optOut,
        // An opted-out runner is a count on this screen, nothing more.
        name: optOut ? '' : nameOf.get(id) ?? '',
        bib: optOut ? null : e.bib,
        splits: optOut ? [] : cleanSplits(splitsOf.get(id) ?? []),
        position: optOut ? null : posOf.get(id) ?? null,
        livetrackState: optOut ? null : e.livetrack_state,
        livetrackPolledAt: optOut ? null : e.livetrack_polled_at,
      };
    });
    const status = raceDayStatus({ nowMs, runners, poller: cfg.data ?? null, official: (await readOfficialState(db))[eventId] ?? null });
    return NextResponse.json({ eventId, checkedAt: new Date(nowMs).toISOString(), windowOpen, ...status }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[race-live/status] failed', errorCode(err));
    return NextResponse.json({ error: 'Failed to load', code: 'internal' }, { status: 500 });
  }
}
