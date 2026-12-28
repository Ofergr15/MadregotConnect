import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { requireContentStaff } from '@/lib/auth/require-content-staff';
import { dayWatchChanges, planWatchChanges } from '@/lib/watch/changes';
import { isCalendarDate } from '@/lib/calendar-date';
import { messageApproval } from '@/lib/plan-builder/message-approval';
import { isFeatureEnabled } from '@/lib/features/server';
import { createServerClient } from '@/lib/supabase/server';
import { readPreviewWorkouts } from '@/lib/watch/send-preview';
import { previewOn } from '@/lib/watch/send-preview-server';

export const dynamic = 'force-dynamic';

/** Not read = off: the answer as it was. */
const secondOn = (athleteId: string | null, db: ReturnType<typeof createServerClient>): Promise<boolean> =>
  isFeatureEnabled('watch_second_workout', athleteId, db).catch(() => false);

// ?planId= also gets `messageApproval` ('needed' | 'unread', switch `send_approval_gate`), as GET plan-builder/weeks/[week]: the planner says that the week's message waits. Not there = off.
// GET ?planId= | ?date=YYYY-MM-DD -> { days: [{ key, dayOfWeek, date, stale }], staleAthletes }
//   What on the watches is now the previous version, and whose (lib/watch/changes.ts).
// &detail=1, with `watch_send_preview` on -> each day also has `detail` { was?, now } and `without`, and a week has `removed`; `holders` = how many have any of it.
//   With `watch_second_workout` on for whoever asks, `removed` also has one of two workouts of a day, when it is sure which of them was taken out.
//   Then each of `removed` has `stays` too: docs/native-contracts/watch-changes.md.
export async function GET(request: Request) {
  const { denied, athleteId } = await requireContentStaff(request);
  if (denied) return denied;
  const q = new URL(request.url).searchParams;
  try {
    const planId = q.get('planId');
    const date = q.get('date');
    const detail = q.get('detail') === '1' && await previewOn(athleteId, createServerClient());
    if (planId) {
      const second = detail && await secondOn(athleteId, createServerClient());
      const [changes, approval] = await Promise.all([detail ? planWatchChanges(planId, undefined, undefined, { detail, second }) : planWatchChanges(planId), messageApproval(false)]);
      return NextResponse.json({ ...changes, ...approval });
    }
    if (date && isCalendarDate(date)) return NextResponse.json(detail ? await dayWatchChanges(date, undefined, { detail }) : await dayWatchChanges(date));
    return apiError(400, 'planId or date required');
  } catch (err) {
    console.error('[watch/changes] failed:', errorCode(err));
    return apiError(500, 'Failed');
  }
}

// POST { planId, workouts } -> the same, with detail, for an edit that is not published yet: what publishing it would leave old
//   on the watches. Reads only. `watch_send_preview` off = 404 { code: 'off' }.
export async function POST(request: Request) {
  const { denied, athleteId } = await requireContentStaff(request);
  if (denied) return denied;
  const db = createServerClient();
  if (!(await previewOn(athleteId, db))) return NextResponse.json({ error: 'Not on', code: 'off' }, { status: 404 });
  const body = (await request.json().catch(() => null)) as { planId?: unknown; workouts?: unknown } | null;
  const workouts = readPreviewWorkouts(body?.workouts);
  if (typeof body?.planId !== 'string' || !body.planId) return apiError(400, 'planId required');
  if (typeof workouts === 'string') return apiError(400, workouts);
  try {
    return NextResponse.json(await planWatchChanges(body.planId, db, undefined, { detail: true, workouts, second: await secondOn(athleteId, db) }));
  } catch (err) {
    console.error('[watch/changes] failed:', errorCode(err));
    return apiError(500, 'Failed');
  }
}
