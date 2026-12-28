import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requirePackLeader } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled, enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { PackLaneUnknownError } from '@/lib/groups/pack-lane';
import { israelToday } from '@/lib/utils';
import { loadPack, packMembers } from '@/lib/packs/server';
import { forLeader } from '@/lib/packs/leader-safe';
import { loadUnhandled } from '@/lib/academy/ask-coach-unhandled-server';
import {
  LEADER_STATUS_FEATURE, buildMemberStatus, ownWeekIds, packWeekWorkouts, planDays, traineeIds, weekRuns,
} from '@/lib/packs/leader-status';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/packs/:id/leader-status — T123 (Roi 12.12 item 8). This plan week (Sunday) of the
 * pack's plan, day by day, and per member a coarse day status + whether they wrote to the
 * coach and wait. Leader of THIS pack or staff (`requirePackLeader`); response through
 * `forLeader`. Flag `pack_leader_status` (default off → 404). Contract:
 * docs/native-contracts/packs-leader-status.md.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { denied, caller } = await requirePackLeader(request, id);
    if (denied) return denied;
    const db = createServerClient();
    const on = caller.athleteId
      ? await isFeatureEnabled(LEADER_STATUS_FEATURE, caller.athleteId, db)
      : resolveClubScope(LEADER_STATUS_FEATURE, (await enablementRows(LEADER_STATUS_FEATURE, db)) ?? []);
    if (!on) return NextResponse.json({ error: 'not found', code: 'feature_off' }, { status: 404 });

    const pack = await loadPack(db, id);
    if (!pack) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
    const today = israelToday();
    const [members, { weekStart, workouts }] = await Promise.all([
      packMembers(db, id, { athleteId: caller.athleteId, isStaff: caller.isStaff || caller.isSuperUser }),
      packWeekWorkouts(db, today, id),
    ]);
    const ids = members.map((m) => m.athleteId);
    const [runs, unhandled, trainees, ownWeek] = await Promise.all([
      weekRuns(db, ids, weekStart),
      loadUnhandled(db, { onlyIds: ids }),
      traineeIds(db, ids),
      ownWeekIds(db, ids, weekStart),
    ]);
    // Name and wait time only — never the message text (lastText is staff-only).
    const waiting = new Map(unhandled.rows.map((u) => [u.athleteId, { since: u.askedAt, waitingHours: u.waitingHours }]));
    const days = planDays(weekStart, workouts);
    const rows = buildMemberStatus(members, days, runs, waiting, today, trainees, ownWeek);
    return NextResponse.json(forLeader({
      pack: { id: pack.id, name: pack.name, groupIndex: pack.groupIndex },
      weekStart, today,
      hasPlan: workouts.length > 0,
      days: days.map(({ asked: _a, ...d }) => d),
      members: rows,
      waitingDegraded: unhandled.degraded,
    }));
  } catch (err: any) {
    if (err instanceof PackLaneUnknownError) {
      return NextResponse.json({ error: 'לא ידוע איזו תוכנית שייכת לדבוקה הזאת', code: 'pack_unclear' }, { status: 409 });
    }
    console.error('GET /api/packs/[id]/leader-status error:', errorCode(err));
    return NextResponse.json({ error: 'failed', code: 'internal' }, { status: 500 });
  }
}
