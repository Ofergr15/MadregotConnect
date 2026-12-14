import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { err, GOAL_COLS, mayTouchGoals, onlineGate, readGoals, trackLayerOn } from '@/lib/academy/online-server';
import { ACADEMY_ONLINE_GOALS_TABLE, GOALS_PER_ATHLETE_MAX, goalOut, isUuid, validGoalTitle, type GoalRow } from '@/lib/academy/online';
import { isMissingTable } from '@/lib/supabase/schema-drift';

export const dynamic = 'force-dynamic';

// GET  /api/academy/online/goals[?athleteId=…] → { goals }
// POST /api/academy/online/goals { athleteId?, title } → 201 { goal }
//
// One trainee's personal goals, for that trainee's coaches (any of them) and the academy manager —
// `mayManageGoals`, the requireTraineeAccess line. `athleteId` names the TRAINEE, never the caller.
// With academy_online_track on (item 14) the trainee also lists and adds their OWN goals: `athleteId` absent
// (= the JWT's athlete) or equal to it. Another trainee's id is always 403.
// Flag native_academy_online (off → 404). Before migration 411: GET 503 / POST 503 `unavailable`.
// Contract: docs/native-contracts/academy-online.md (+ academy-online-track.md).

export async function GET(request: Request) {
  const g = await onlineGate(request);
  if (g.denied) return g.denied;
  const trackOn = await trackLayerOn(g.db, g.caller.athleteId);
  const asked = new URL(request.url).searchParams.get('athleteId');
  const athleteId = asked ?? (trackOn ? g.caller.athleteId : null);
  if (!isUuid(athleteId)) return err(400, 'bad_request', 'athleteId is required');
  try {
    const may = await mayTouchGoals(g.db, g.caller, athleteId, trackOn);
    if (!may.ok) return may.res;
    const goals = await readGoals(g.db, athleteId);
    if (!goals) return err(503, 'unavailable', 'Online goals are not available yet');
    return NextResponse.json({ goals });
  } catch (error) {
    console.error('[academy/online/goals] GET failed:', error);
    return NextResponse.json(internalErrorBody('Failed to load goals'), { status: 500 });
  }
}

export async function POST(request: Request) {
  const g = await onlineGate(request);
  if (g.denied) return g.denied;
  if (g.caller.viewingAsBy) return err(403, 'view_as', 'Read-only while viewing as someone else');
  const trackOn = await trackLayerOn(g.db, g.caller.athleteId);
  const body = (await request.json().catch(() => null)) as { athleteId?: unknown; title?: unknown } | null;
  const athleteId = body?.athleteId ?? (trackOn ? g.caller.athleteId : undefined);
  const title = validGoalTitle(body?.title);
  if (!isUuid(athleteId)) return err(400, 'bad_request', 'athleteId is required');
  if (!title) return err(400, 'bad_request', 'title must be 1–120 characters');
  try {
    const may = await mayTouchGoals(g.db, g.caller, athleteId, trackOn);
    if (!may.ok) return may.res;
    const existing = await readGoals(g.db, athleteId);
    if (!existing) return err(503, 'unavailable', 'Online goals are not available yet');
    if (existing.length >= GOALS_PER_ATHLETE_MAX) return err(409, 'too_many', `At most ${GOALS_PER_ATHLETE_MAX} goals`);
    const { data, error } = await g.db.from(ACADEMY_ONLINE_GOALS_TABLE)
      .insert({ athlete_id: athleteId, set_by: g.caller.athleteId, text: title, done: false })
      .select(GOAL_COLS).single<GoalRow>();
    if (error) {
      if (isMissingTable(error)) return err(503, 'unavailable', 'Online goals are not available yet');
      throw error;
    }
    return NextResponse.json({ goal: goalOut(data) }, { status: 201 });
  } catch (error) {
    console.error('[academy/online/goals] POST failed:', error);
    return NextResponse.json(internalErrorBody('Failed to add the goal'), { status: 500 });
  }
}
