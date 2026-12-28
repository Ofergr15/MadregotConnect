import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { lineReader } from '@/lib/academy/one-line-reader';
import { requireTraineeAccess } from '@/lib/academy/pairing-server';
import { apiError } from '@/lib/api-error';
import { authError, requireSession } from '@/lib/auth-session';
import { isCalendarDate } from '@/lib/calendar-date';
import { mayEditDaySession, readInput, resolveWorkout } from '@/lib/day-session/model';
import { readDaySession } from '@/lib/day-session/server';
import { badWeek, staff } from '@/lib/plan-builder/route-helpers';
import { PacksNotRead } from '@/lib/plans/pack-key';
import { createServerClient } from '@/lib/supabase/server';
import { clubWeekPreview, dayPreview, readPreviewWorkouts, type PreviewCopy } from '@/lib/watch/send-preview';
import { ownWeekPreview, packProfiles, previewOn, type NoWeek } from '@/lib/watch/send-preview-server';

export const dynamic = 'force-dynamic';

// "כך זה ייראה בשעון" (drawing madregot-watch-preview, P-33). Reads and answers; it sends nothing and writes nothing.
// Off (`watch_send_preview`) it is a 404 { code: 'off' }, and the app asks as it did before.
//
// POST { kind: 'club-week', weekStart, workouts }   the plan builder's week as it is on the screen, saved or not
//      { kind: 'day', date, draft? }                a one-day session: `draft` is the body of PUT day-session; without it the saved one
//      { kind: 'own-week', weekStart, athleteIds }  trainees' own saved weeks, as dispatch/resend sends them
//      { kind: 'own-week', weekStart, athleteIds: [one], workouts }  one trainee's week as it is in the plan builder
//   -> { copies: [{ packs | athleteId+name, sessions: [{ dayOfWeek, date, name, note?, items, hints }] }], missing? }
//
// With `resend_published_only` on for whoever asks, a saved own week is shown as that send takes it: as it was published. `missing` then also says
// `week-not-given`, `week-not-read` or `week-published-unknown`.
// Only days that are still ahead are in it, because only they are sent. `missing`: trainees with nothing to send, and why.
// One day of the academy is previewed by the send itself: POST academy/day-plan with dryRun and watchPreview.
// Each kind has the gate of its own send.
export async function POST(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  const db = createServerClient();
  if (!(await previewOn(auth.user.athleteId, db))) return NextResponse.json({ error: 'Not on', code: 'off' }, { status: 404 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  try {
    switch (body?.kind) {
      case 'club-week': return await clubWeek(request, body, db);
      case 'day': return await day(auth.user, body, db);
      case 'own-week': return await ownWeek(request, body, db);
      default: return apiError(400, 'kind must be club-week, day or own-week');
    }
  } catch (err) {
    console.error('[watch/preview] failed:', errorCode(err));
    if (err instanceof PacksNotRead) return apiError(503, 'לא הצלחנו לקרוא את הדבוקות. אפשר לנסות שוב.');
    return apiError(500, 'Failed to read');
  }
}

// "לשלוח שוב לכולם" names everybody; each one is a few reads.
const MOST_TRAINEES = 30;

type Db = ReturnType<typeof createServerClient>;
const answer = (copies: PreviewCopy[], missing?: Array<{ athleteId: string; name: string; reason: NoWeek }>) =>
  NextResponse.json({ copies, ...(missing?.length ? { missing } : {}) });

async function clubWeek(request: Request, body: Record<string, unknown>, db: Db) {
  const { denied } = await staff(request);
  if (denied) return denied;
  const weekStart = typeof body.weekStart === 'string' ? body.weekStart : '';
  const bad = badWeek(weekStart);
  if (bad) return bad;
  const workouts = readPreviewWorkouts(body.workouts);
  if (typeof workouts === 'string') return apiError(400, workouts);
  return answer(clubWeekPreview({ workouts }, weekStart, await packProfiles(db)));
}

async function day(user: Parameters<typeof mayEditDaySession>[0], body: Record<string, unknown>, db: Db) {
  if (!mayEditDaySession(user)) return apiError(403, 'Forbidden');
  if (body.draft !== undefined) {
    const input = readInput(body.draft);
    if (typeof input === 'string') return apiError(400, input);
    const { steps, title } = resolveWorkout(input, input.steps ? undefined : await lineReader(() => db));
    if (!steps.length) return apiError(400, 'workout not understood');
    return answer(dayPreview({ date: input.date, title, steps, description: input.description }, await packProfiles(db)));
  }
  const date = typeof body.date === 'string' ? body.date : '';
  if (!isCalendarDate(date)) return apiError(400, 'date must be YYYY-MM-DD');
  const { session } = await readDaySession(date);
  if (!session?.steps.length) return apiError(404, 'no session for that date');
  return answer(dayPreview(session, await packProfiles(db)));
}

async function ownWeek(request: Request, body: Record<string, unknown>, db: Db) {
  const weekStart = typeof body.weekStart === 'string' ? body.weekStart : '';
  const bad = badWeek(weekStart);
  if (bad) return bad;
  const ids = Array.isArray(body.athleteIds) ? [...new Set(body.athleteIds.filter((x): x is string => typeof x === 'string' && !!x.trim()))] : [];
  if (!ids.length || ids.length > MOST_TRAINEES) return apiError(400, `athleteIds must name 1 to ${MOST_TRAINEES} trainees`);
  const draft = body.workouts === undefined ? undefined : readPreviewWorkouts(body.workouts);
  if (typeof draft === 'string') return apiError(400, draft);
  if (draft && ids.length !== 1) return apiError(400, 'workouts are for one trainee');
  // Everybody is checked before anything is read of anybody.
  const access = await Promise.all(ids.map((id) => requireTraineeAccess(request, id)));
  const denied = access.find((a) => a.denied)?.denied;
  if (denied) return denied;
  const pairs = access.map((a) => a.pair!);
  const weeks = await Promise.all(pairs.map((p) => (p.isAcademy ? ownWeekPreview(db, p, weekStart, draft, access[0].caller?.athleteId) : Promise.resolve('not-active' as const))));
  const missing = weeks.flatMap((w, i) => (typeof w === 'string' ? [{ athleteId: pairs[i].athleteId, name: pairs[i].name ?? '', reason: w }] : []));
  return answer(weeks.flatMap((w) => (typeof w === 'string' ? [] : [w])), missing);
}
