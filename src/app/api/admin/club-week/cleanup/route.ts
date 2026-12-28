import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { cleanClubWeekStrays } from '@/lib/plans/club-week-cleanup';
import { apiError } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
// Each removal is a serial Garmin call, capped per run (lib/plans/club-week-cleanup).
export const maxDuration = 300;

/**
 * POST /api/admin/club-week/cleanup { dryRun: boolean, week?: 'YYYY-MM-DD' }
 *
 * Take the club week off the watches of runners NOT in pace group 1–3 (the owner's rule,
 * 2026-12-01; lib/plans/pace-group clubPaceGroupOf). `dryRun: true` lists who would be
 * cleaned and which workouts, and writes nothing. `dryRun: false` deletes those Garmin
 * workouts and their delivery rows, and appends an audit entry.
 *
 * ADMIN-ONLY (staff gate, then `isSuperUser || role admin`), like /api/admin/notifications:
 * the response names members and their scheduled sessions, and the write removes training
 * from real people's watches. A coach account can still send weeks; it can't run this.
 *
 * `dryRun` must be sent explicitly — a missing or non-boolean value is a 400, so a bare
 * POST can never delete anything.
 */
export async function POST(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser && !hasRole(caller, 'admin')) {
    return apiError(403, 'Admin access required');
  }

  const body = (await request.json().catch(() => null)) as { dryRun?: unknown; week?: unknown } | null;
  if (typeof body?.dryRun !== 'boolean') {
    return apiError(400, 'dryRun (boolean) is required');
  }
  const week = body.week == null ? null : String(body.week);
  if (week !== null && !isCalendarDate(week)) {
    return apiError(400, 'week must be YYYY-MM-DD');
  }

  try {
    const supabase = createServerClient();
    let name = '';
    if (!body.dryRun && caller.athleteId) {
      const { data } = await supabase.from('athletes').select('name').eq('id', caller.athleteId).maybeSingle();
      name = (data as { name?: string | null } | null)?.name || '';
    }
    const outcome = await cleanClubWeekStrays(supabase, {
      dryRun: body.dryRun,
      week,
      source: 'admin',
      actor: { athleteId: caller.athleteId, name },
    });
    return NextResponse.json(outcome);
  } catch (error) {
    console.error('[admin/club-week/cleanup]', errorCode(error));
    return apiError(500, 'Cleanup failed');
  }
}
