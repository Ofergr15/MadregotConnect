import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { authError, requireAthlete } from '@/lib/auth-session';
import { isFeatureEnabled } from '@/lib/features/server';
import { createRateLimiter } from '@/lib/academy/intake';
import { resendOwnDay } from '@/lib/watch/resend-day';
import { oldStaysAnswer } from '@/lib/watch/old-stays';
import { SEND_RUNNING, SEND_RUNNING_MESSAGE } from '@/lib/watch/send-lock';
import { CHOOSE_PACK } from '@/lib/watch/send-words';
import { refusedBody } from '@/lib/watch/refused-words';
import { runnerDay } from '@/lib/watch/local-day';
import { israelToday } from '@/lib/utils';
import { isCalendarDate } from '@/lib/calendar-date';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/**
 * POST /api/me/watch/resend  { date?: 'YYYY-MM-DD', timeZone?: IANA name }  (default: the phone's today, or Israel's with no zone)
 *
 * Re-sends the CALLER's own planned workout(s) for that date to their own Garmin watch.
 * The athlete comes from the JWT (requireAthlete) and nowhere else: any id in the body is
 * ignored. Gated by `native_resend_workout` (404 while off). 5 sends/hour per athlete.
 *
 * `timeZone` is the phone's own: a day that ended there has passed, wherever Israel is. Missing or unknown =
 * a day that may still be today somewhere is sent (lib/watch/local-day).
 *
 *   200 { ok: true, sent, date }, and { movedByCoach: true } when nothing was sent and a session of the day stays on
 *   another day, where a coach moved it (sent 0 without it: a day of rest or a note), and
 *   { oldStays: true, code, message, days } when Garmin would not delete an earlier workout (lib/watch/old-stays.ts) · 400 bad date · 404 flag off / no workout that day
 *   404 { error: 'day-passed' }: the day has a workout and is over, so it was not sent (the app has its own sentence for it)
 *   409 { error: 'garmin-not-connected' } · 429 rate limited · 502 Garmin failed, or { error: 'send-running', message }
 * The app reads every 409 here as "Garmin is not connected" and opens the connect screen, and a 502
 * with an `error` as "try again in a few minutes": so another send still running is a 502.
 * Never returns Garmin tokens.
 */
const allow = createRateLimiter(5, 60 * 60 * 1000);

export async function POST(request: Request) {
  try {
    const auth = await requireAthlete(request);
    if (!auth.ok) return authError(auth);
    const athleteId = auth.user.athleteId;
    if (!(await isFeatureEnabled('native_resend_workout', athleteId))) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    const body = await request.json().catch(() => ({})) as { date?: unknown; timeZone?: unknown };
    const today = runnerDay(body?.timeZone);
    const date = body?.date === undefined || body?.date === null ? today ?? israelToday() : body.date;
    if (typeof date !== 'string' || !isCalendarDate(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
      return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
    }

    if (!allow(`resend:${athleteId}`)) return NextResponse.json({ error: 'rate-limited' }, { status: 429 });

    const r = await resendOwnDay(athleteId, date, undefined, today);
    if (r.status === 'garmin-not-connected') return NextResponse.json({ error: r.status }, { status: 409 });
    if (r.status === SEND_RUNNING) {
      allow.giveBack(`resend:${athleteId}`); // nothing was sent, so it is not one of the five
      return NextResponse.json({ error: SEND_RUNNING, message: SEND_RUNNING_MESSAGE }, { status: 502 });
    }
    if (r.status === 'no-workout' || r.status === 'day-passed') return NextResponse.json({ error: r.status }, { status: 404 });
    if (r.status === 'failed' && r.error === CHOOSE_PACK) {
      allow.giveBack(`resend:${athleteId}`);
      return NextResponse.json(refusedBody(r.error), { status: 502 });
    }
    if (r.status === 'failed') return NextResponse.json({ error: r.error }, { status: 502 });
    // `garmin-not-connected | no-workout | day-passed` share one union member, so the checks above don't
    // narrow it away; test for 'ok' explicitly.
    if (r.status !== 'ok') return NextResponse.json({ error: 'Failed to resend workout' }, { status: 500 });
    return NextResponse.json({ ok: true, sent: r.sent, date, ...(r.movedByCoach ? { movedByCoach: true } : {}), ...oldStaysAnswer(r.left, 'runner') });
  } catch (error) {
    console.error('me/watch/resend error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to resend workout' }, { status: 500 });
  }
}
