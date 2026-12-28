import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { cronPaused } from '@/lib/cron-pause';
import { evaluateHealth } from '@/lib/health/evaluate';
import { preflightReport } from '@/lib/race-live/preflight';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/race-live/{eventId}/preflight — staff: "are we ready?" for race day (task 216).
 * config, poll window, runners sharing, newest position age, cron state and health in one answer;
 * the rules are in lib/race-live/preflight.ts. Read-only, no-store.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser && !caller.isStaff) return NextResponse.json({ error: 'Staff only', code: 'staff_required' }, { status: 403 });
  const db = createServerClient();
  try {
    const [ev, cfg, entries, pos, paused, tick, garmin, strava] = await Promise.all([
      db.from('events').select('date').eq('id', eventId).maybeSingle(),
      db.from('race_live_config')
        .select('active, source, feed_url, push_enabled, poll_from, poll_to, poll_every_sec, last_polled_at, last_error, fail_count')
        .eq('event_id', eventId).maybeSingle(),
      db.from('race_entries').select('live_opt_out, bib, livetrack_url').eq('event_id', eventId),
      db.from('race_positions').select('at').eq('event_id', eventId).order('at', { ascending: false }).limit(1),
      cronPaused(),
      db.from('cron_tick_locks').select('tick_at').order('tick_at', { ascending: false }).limit(1),
      db.from('athletes').select('garmin_last_sync_at').not('garmin_last_sync_at', 'is', null).order('garmin_last_sync_at', { ascending: false }).limit(1),
      db.from('athletes').select('strava_last_sync_at').not('strava_last_sync_at', 'is', null).order('strava_last_sync_at', { ascending: false }).limit(1),
    ]);
    if (ev.error || cfg.error || entries.error) throw ev.error || cfg.error || entries.error;
    const first = <T,>(r: { data: T[] | null }) => (r.data || [])[0];
    const health = evaluateHealth({
      now: new Date(),
      dbReachable: !tick.error || !garmin.error || !strava.error,
      lastTickAt: (first(tick as { data: Array<{ tick_at: string | null }> | null }))?.tick_at ?? null,
      lastGarminSyncAt: (first(garmin as { data: Array<{ garmin_last_sync_at: string | null }> | null }))?.garmin_last_sync_at ?? null,
      lastStravaSyncAt: (first(strava as { data: Array<{ strava_last_sync_at: string | null }> | null }))?.strava_last_sync_at ?? null,
    });
    const report = preflightReport({
      nowMs: Date.now(),
      eventDate: ev.data?.date ? String(ev.data.date).slice(0, 10) : null,
      cfg: cfg.data ?? null,
      entries: (entries.data || []) as Array<{ live_opt_out: boolean | null; bib: string | null; livetrack_url: string | null }>,
      newestPositionAt: (first(pos as { data: Array<{ at: string }> | null }))?.at ?? null,
      cronPaused: paused,
      health,
    });
    return NextResponse.json({ eventId, checkedAt: new Date().toISOString(), ...report, health }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[race-live/preflight] failed', errorCode(err));
    return NextResponse.json({ error: 'Failed to check', code: 'internal' }, { status: 500 });
  }
}
