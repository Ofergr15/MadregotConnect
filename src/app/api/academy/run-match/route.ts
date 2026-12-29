import { apiError } from '@/lib/api-error';
import { MatchRefused, matchByCoach, undoByCoach, weekToMatch } from '@/lib/academy/coach-match';
import { requireTraineeAccess } from '@/lib/academy/pairing-server';
import { UUID_RE } from '@/lib/activities/activity-id';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isCalendarDate } from '@/lib/calendar-date';
import { errorCode } from '@/lib/errors/swallowed';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { createServerClient } from '@/lib/supabase/server';
import { planWeekStartOf } from '@/lib/utils';

export const dynamic = 'force-dynamic';

/**
 * Which workout of a trainee's own week a run was, said by their coach (`academy_coach_match`, off = 404 and nothing is read or written).
 *
 * GET    ?athleteId=&weekStart=                              the week's workouts and runs, and what is matched
 * PUT    { athleteId, activityId, workoutKey, replace? }     match by hand
 * DELETE { athleteId, activityId }                           undo: as it was before the coach
 *
 * WHO: `requireTraineeAccess` — the manager or an admin, or one of the trainee's own coaches. Nobody is told.
 * The contract: docs/contracts/academy-run-match.md.
 */
const NO_STORE = { 'Cache-Control': 'private, no-store' };
type Work = (db: ReturnType<typeof createServerClient>, athleteId: string, caller: VerifiedCaller) => Promise<object>;

async function answer(request: Request, athleteId: unknown, write: boolean, work: Work): Promise<Response> {
  try {
    const db = createServerClient();
    if (!(await clubSwitchOn('academy_coach_match', db))) return apiError(404, 'Not available');
    if (typeof athleteId !== 'string' || !UUID_RE.test(athleteId)) return apiError(400, 'athleteId is required');
    const { denied, caller, pair } = await requireTraineeAccess(request, athleteId);
    if (denied) return denied;
    if (!pair?.isAcademy) return apiError(404, 'No such academy trainee');
    if (write && caller.viewingAsBy) return apiError(403, 'Read-only while viewing as', 'view_as_read_only');
    return Response.json(await work(db, athleteId, caller), { headers: NO_STORE });
  } catch (err) {
    if (err instanceof MatchRefused) return Response.json({ ...err.extra, error: err.message, code: err.code }, { status: err.status, headers: NO_STORE });
    console.error('[academy/run-match] failed:', errorCode(err));
    return apiError(500, 'Failed to read or save the match');
  }
}

type Body = { athleteId?: unknown; activityId?: unknown; workoutKey?: unknown; replace?: unknown };
const bodyOf = async (request: Request): Promise<Body> => ((await request.json().catch(() => null)) ?? {}) as Body;
const runIdOf = (body: Body): string => {
  if (typeof body.activityId !== 'string' || !UUID_RE.test(body.activityId)) throw new MatchRefused(400, 'bad_request', 'activityId is required');
  return body.activityId.toLowerCase();
};

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams, week = q.get('weekStart');
  return answer(request, q.get('athleteId'), false, async (db, athleteId) => {
    if (!week || !isCalendarDate(week)) throw new MatchRefused(400, 'bad_request', 'weekStart must be YYYY-MM-DD');
    return weekToMatch(db, athleteId, planWeekStartOf(week));
  });
}

export async function PUT(request: Request) {
  const body = await bodyOf(request);
  return answer(request, body.athleteId, true, async (db, athleteId, caller) => {
    const activityId = runIdOf(body);
    if (typeof body.workoutKey !== 'string' || !body.workoutKey) throw new MatchRefused(400, 'bad_request', 'workoutKey is required');
    return { match: await matchByCoach(db, { athleteId, activityId, workoutKey: body.workoutKey, replace: body.replace === true, by: caller }) };
  });
}

export async function DELETE(request: Request) {
  const body = await bodyOf(request);
  return answer(request, body.athleteId, true, async (db, athleteId) => ({ match: await undoByCoach(db, { athleteId, activityId: runIdOf(body) }) }));
}
