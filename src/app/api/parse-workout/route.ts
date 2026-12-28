import { NextRequest, NextResponse } from 'next/server';
import { EmptyParseError, ParseTimeoutError, parseWorkoutPlan } from '@/lib/ai/parser';
import { LIVE_READER } from '@/lib/academy/line-reader';
import { lineReader } from '@/lib/academy/one-line-reader';
import { authError, requireSession } from '@/lib/auth-session';
import { createServerClient } from '@/lib/supabase/server';
import { unreadableFile } from '@/lib/ai/media-type';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { isCalendarDate } from '@/lib/calendar-date';
import { readWeekFreed } from '@/lib/plan-builder/server';
import { planWeekStartOf } from '@/lib/utils';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { errorCode } from '@/lib/errors/swallowed';

// Image/PDF plans go through Opus 4.8 vision + adaptive thinking, which can take
// 60–180s on a dense Hebrew table (and up to 2x if the one-shot JSON retry fires).
// Without a raised limit the function hits Vercel's short default timeout and is
// killed mid-call, so the client fetch never resolves and the "Parsing your plan…"
// spinner hangs forever. Pinned to the Pro-plan ceiling of 300s.
export const maxDuration = 300;

// Staff-only. Its one caller is the coach's "new plan" screen, and every call
// spends real Anthropic credits on a long Opus vision run — unauthenticated, it
// was a way for anyone to burn the club's API budget (and the route helpfully
// reports when that budget runs out).
// `week_start_date` (optional): the club's week it is read for. A workout then takes no part number that the week already used
// for another one (lib/plan-builder/copied-parts). Without it the numbers are as they were read.
// `for_trainee: true` (optional): it is read for one trainee's own week. With `entry_same_result` on, nothing nobody wrote is added,
// and the answer has `notWritten` (lib/ai/as-written.ts) and `restsNotWritten` (lib/ai/unwritten-rests.ts). Off, or without it: the reading it always was.
export async function POST(req: NextRequest) {
  try {
    const auth = await requireSession(req);
    if (!auth.ok) return authError(auth);
    if (!auth.user.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    // A body that was cut on its way. The built-in message quotes it, so it is neither logged nor sent back.
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      reportRouteError('parse-workout', new Error('The request body is not JSON'), undefined, 400);
      return NextResponse.json({ error: 'The request was not complete', code: 'bad_body' }, { status: 400 });
    }
    const { text, image, imageMediaType, week_start_date: week, for_trainee: forTrainee } = body;

    if (!text && !image) {
      return NextResponse.json(
        { error: 'Either text or image must be provided' },
        { status: 400 }
      );
    }

    const asWritten = forTrainee === true && (await clubSwitchOn('entry_same_result', createServerClient()));
    const input = {
      text,
      imageBase64: image || undefined,
      imageMediaType: image ? (imageMediaType || 'image/png') : undefined,
      ...(asWritten ? { asWritten } : {}),
    };
    // A picture is read by the model alone.
    const reader = image ? LIVE_READER : await lineReader(createServerClient);
    const result = await (reader === LIVE_READER ? parseWorkoutPlan(input) : parseWorkoutPlan(input, undefined, reader));

    // A trainee's week does not share the club's part numbers.
    const known = !asWritten && typeof week === 'string' && isCalendarDate(week) && planWeekStartOf(week) === week;
    return NextResponse.json(known ? (await readWeekFreed(createServerClient(), week, result)).plan : result);
  } catch (error: any) {
    console.error('Parse workout error:', errorCode(error));

    const status: number | undefined = error?.status;
    const rawMessage: string = error?.message || '';

    // A type nobody can read, or too big: the coach picks another file.
    const file = unreadableFile(error);
    if (file) return NextResponse.json({ error: file.message, code: file.code, why: file.why }, { status: file.status });

    if (!(error instanceof EmptyParseError)) reportRouteError('parse-workout', error, { upstream: status ?? null, code: error?.code ?? null }, status ?? 500);

    // Read succeeded mechanically but found no workouts — not a server fault,
    // and the one failure the coach can actually act on.
    if (error instanceof ParseTimeoutError) {
      return NextResponse.json({ error: 'Internal error', code: error.code }, { status: 504 });
    }

    if (error instanceof EmptyParseError) {
      return NextResponse.json(
        {
          error:
            'No workouts could be read from this plan. Check that the file is the training plan itself (not a cover page or a blank scan), or paste the plan as text instead.',
          code: 'empty_parse',
        },
        { status: 422 }
      );
    }

    // Out of Anthropic API credits — surfaces as a 400 invalid_request_error
    // whose message mentions the credit balance. Give the operator a clear,
    // actionable message instead of the raw JSON blob from the SDK.
    if (/credit balance is too low/i.test(rawMessage)) {
      return NextResponse.json(
        {
          error:
            'AI parsing is temporarily unavailable — the Anthropic API account is out of credits. Add credits in the Anthropic console (Plans & Billing), then try again. In the meantime you can paste the plan as text.',
          code: 'insufficient_credits',
        },
        { status: 402 } // Payment Required
      );
    }

    // Bad/misconfigured API key.
    if (status === 401 || /authentication|invalid x-api-key|api key/i.test(rawMessage)) {
      return NextResponse.json(
        { error: 'AI parsing is unavailable — the API key is missing or invalid. Please check the server configuration.', code: 'auth_error' },
        { status: 502 }
      );
    }

    // Anthropic rate limit / overloaded.
    if (status === 429 || status === 529) {
      return NextResponse.json(
        { error: 'The AI service is busy right now. Please wait a moment and try again.', code: 'rate_limited' },
        { status: 503 }
      );
    }

    return NextResponse.json(
      { error: rawMessage || 'Failed to parse workout', code: 'parse_failed' },
      { status: 500 }
    );
  }
}
