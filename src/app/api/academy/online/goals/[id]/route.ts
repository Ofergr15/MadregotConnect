import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { err, GOAL_COLS, mayManageGoals, onlineGate, readGoal } from '@/lib/academy/online-server';
import { ACADEMY_ONLINE_GOALS_TABLE, goalOut, isUuid, type GoalRow } from '@/lib/academy/online';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// PATCH  /api/academy/online/goals/:id { done } → { goal }   the member ticks THEIR OWN goal
// DELETE /api/academy/online/goals/:id → 204                  the trainee's coaches / the academy manager
//
// A goal that isn't the caller's (PATCH) is the same 404 as one that doesn't exist. Flag
// native_academy_online (off → 404); before migration 411 → 503 `unavailable`.
// Contract: docs/native-contracts/academy-online.md.

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, ctx: Ctx) {
  const g = await onlineGate(request);
  if (g.denied) return g.denied;
  if (g.caller.viewingAsBy) return err(403, 'view_as', 'Read-only while viewing as someone else');
  const { id } = await ctx.params;
  if (!isUuid(id)) return err(404, 'not_found', 'Not found');
  const body = (await request.json().catch(() => null)) as { done?: unknown } | null;
  if (typeof body?.done !== 'boolean') return err(400, 'bad_request', 'done must be true or false');
  try {
    const goal = await readGoal(g.db, id);
    if (goal === 'unavailable') return err(503, 'unavailable', 'Online goals are not available yet');
    if (!goal || goal.athlete_id !== g.caller.athleteId) return err(404, 'not_found', 'Not found');
    const patch = { done: body.done, done_at: body.done ? (goal.done && goal.done_at ? goal.done_at : new Date().toISOString()) : null };
    const { data, error } = await g.db.from(ACADEMY_ONLINE_GOALS_TABLE).update(patch)
      .eq('id', id).eq('athlete_id', g.caller.athleteId as string).select(GOAL_COLS).single<GoalRow>();
    if (error) throw error;
    return NextResponse.json({ goal: goalOut(data) });
  } catch (error) {
    console.error('[academy/online/goals/:id] PATCH failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to update the goal'), { status: 500 });
  }
}

export async function DELETE(request: Request, ctx: Ctx) {
  const g = await onlineGate(request);
  if (g.denied) return g.denied;
  if (g.caller.viewingAsBy) return err(403, 'view_as', 'Read-only while viewing as someone else');
  const { id } = await ctx.params;
  if (!isUuid(id)) return err(404, 'not_found', 'Not found');
  try {
    const goal = await readGoal(g.db, id);
    if (goal === 'unavailable') return err(503, 'unavailable', 'Online goals are not available yet');
    if (!goal) return err(404, 'not_found', 'Not found');
    const may = await mayManageGoals(g.caller, goal.athlete_id);
    if (!may.ok) return may.res;
    const { error } = await g.db.from(ACADEMY_ONLINE_GOALS_TABLE).delete().eq('id', id);
    if (error) throw error;
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error('[academy/online/goals/:id] DELETE failed:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to delete the goal'), { status: 500 });
  }
}
