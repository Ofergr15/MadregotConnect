import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { err, GOAL_COLS, mayManageGoals, mayTouchGoals, onlineGate, readGoal, trackLayerOn } from '@/lib/academy/online-server';
import { ACADEMY_ONLINE_GOALS_TABLE, goalOut, isUuid, validGoalTitle, type GoalRow } from '@/lib/academy/online';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

export const dynamic = 'force-dynamic';

// PATCH  /api/academy/online/goals/:id { done?, title? } → { goal }
// DELETE /api/academy/online/goals/:id → 204
//
// Flag academy_online_track OFF (411 as shipped): PATCH { done } — the member ticks THEIR OWN goal only;
// DELETE — the trainee's coaches / the academy manager.
// Flag ON (item 14): the trainee AND their coaches / the academy manager may edit (`title`, `done`) and
// delete. Anyone else: a goal that isn't theirs to touch is the same 404 as one that doesn't exist (PATCH),
// 403 on DELETE as before. Flag native_academy_online (off → 404); before migration 411 → 503 `unavailable`.
// Contract: docs/native-contracts/academy-online.md (+ academy-online-track.md).

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, ctx: Ctx) {
  const g = await onlineGate(request);
  if (g.denied) return g.denied;
  if (g.caller.viewingAsBy) return err(403, 'view_as', 'Read-only while viewing as someone else');
  const { id } = await ctx.params;
  if (!isUuid(id)) return err(404, 'not_found', 'Not found');
  const trackOn = await trackLayerOn(g.db, g.caller.athleteId);
  const body = (await request.json().catch(() => null)) as { done?: unknown; title?: unknown } | null;
  const hasDone = typeof body?.done === 'boolean';
  const hasTitle = trackOn && body?.title !== undefined;
  const title = hasTitle ? validGoalTitle(body?.title) : null;
  if (hasTitle && !title) return err(400, 'bad_request', 'title must be 1–120 characters');
  if (body?.done !== undefined && !hasDone) return err(400, 'bad_request', 'done must be true or false');
  if (!hasDone && !hasTitle) return err(400, 'bad_request', trackOn ? 'Send done and/or title' : 'done must be true or false');
  try {
    const goal = await readGoal(g.db, id);
    if (goal === 'unavailable') return err(503, 'unavailable', 'Online goals are not available yet');
    if (!goal) return err(404, 'not_found', 'Not found');
    if (trackOn) {
      const may = await mayTouchGoals(g.db, g.caller, goal.athlete_id, true);
      if (!may.ok) return err(404, 'not_found', 'Not found');
    } else if (goal.athlete_id !== g.caller.athleteId) {
      return err(404, 'not_found', 'Not found');
    }
    const patch: Record<string, unknown> = {};
    if (hasDone) {
      const done = body!.done as boolean;
      patch.done = done;
      patch.done_at = done ? (goal.done && goal.done_at ? goal.done_at : new Date().toISOString()) : null;
    }
    if (title) patch.text = title;
    const stamp = trackOn ? { updated_at: new Date().toISOString(), updated_by: g.caller.athleteId } : {};
    const write = (p: Record<string, unknown>) => g.db.from(ACADEMY_ONLINE_GOALS_TABLE).update(p)
      .eq('id', id).eq('athlete_id', goal.athlete_id).select(GOAL_COLS).single<GoalRow>();
    let { data, error } = await write({ ...patch, ...stamp });
    // Before migration 420 there are no updated_at / updated_by columns: write the change without them.
    if (error && trackOn && isMissingColumn(error)) ({ data, error } = await write(patch));
    if (error) throw error;
    return NextResponse.json({ goal: goalOut(data as GoalRow) });
  } catch (error) {
    console.error('[academy/online/goals/:id] PATCH failed:', error);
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
    const trackOn = await trackLayerOn(g.db, g.caller.athleteId);
    const may = trackOn ? await mayTouchGoals(g.db, g.caller, goal.athlete_id, true) : await mayManageGoals(g.caller, goal.athlete_id);
    if (!may.ok) return may.res;
    const { error } = await g.db.from(ACADEMY_ONLINE_GOALS_TABLE).delete().eq('id', id);
    if (error) throw error;
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error('[academy/online/goals/:id] DELETE failed:', error);
    return NextResponse.json(internalErrorBody('Failed to delete the goal'), { status: 500 });
  }
}
