import { errorCode } from '@/lib/errors/swallowed';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { EmptyParseError, ParseTimeoutError, parseWorkoutPlan } from '@/lib/ai/parser';
import * as fs from 'fs';
import * as path from 'path';
import { authError, requireSession } from '@/lib/auth-session';
import { readWeekFreed } from '@/lib/plan-builder/server';
import { unreadableFile } from '@/lib/ai/media-type';
import { reportRouteError } from '@/lib/sentry/report-route-error';

// Parsing the program PDF runs Opus 4.8 vision + adaptive thinking (30–180s).
// Same reasoning as /api/parse-workout — give it room so the function isn't
// killed mid-call. Pinned to the Pro-plan ceiling.
export const maxDuration = 300;

/**
 * POST /api/plans/sync-from-program
 * Body: { week_start_date: 'YYYY-MM-DD' }
 *
 * Bridges the Program page and the Planner: looks up the training PDF uploaded
 * for the given week (program_weeks.training_pdf_url), fetches it, parses it with
 * the vision model, and returns the parsed plan in the same shape the planner's
 * /api/parse-workout returns. It does NOT write to weekly_plans — the client owns
 * the save (so it can confirm before overwriting an existing plan). A workout takes no part number that the week already
 * used for another one (lib/plan-builder/copied-parts), and then the answer says `partsFree: true`, as copy-last does.
 */
export async function POST(req: NextRequest) {
  try {
    // Staff-only: another Claude-parsing entry point, so an open handler was
    // unauthenticated spend on the club's API budget.
    const auth = await requireSession(req);
    if (!auth.ok) return authError(auth);
    if (!auth.user.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    const { week_start_date } = await req.json();

    if (!week_start_date) {
      return NextResponse.json({ error: 'week_start_date is required' }, { status: 400 });
    }

    const supabase = createServerClient();

    const { data: programWeek, error: lookupError } = await supabase
      .from('program_weeks')
      .select('training_pdf_url, date_range')
      .eq('week_start_date', week_start_date)
      .maybeSingle();

    if (lookupError) {
      return NextResponse.json(
        { error: 'Could not look up the program for this week.' },
        { status: 500 }
      );
    }

    if (!programWeek?.training_pdf_url) {
      return NextResponse.json(
        {
          error: 'No training program uploaded for this week yet. Add it on the Program page first.',
          code: 'no_program',
        },
        { status: 404 }
      );
    }

    // The PDF URL can be a Supabase Storage public URL (https://…) or a legacy
    // path served from /public (starts with "/plans/…"). Load the bytes either way.
    const url = programWeek.training_pdf_url as string;
    let pdfBase64: string;

    if (/^https?:\/\//i.test(url)) {
      const resp = await fetch(url);
      if (!resp.ok) {
        return NextResponse.json(
          { error: `Could not download the program PDF (HTTP ${resp.status}).` },
          { status: 502 }
        );
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      pdfBase64 = buf.toString('base64');
    } else {
      const pdfPath = path.join(process.cwd(), 'public', url.replace(/^\//, ''));
      if (!fs.existsSync(pdfPath)) {
        return NextResponse.json(
          { error: 'The program PDF file is missing on the server.' },
          { status: 404 }
        );
      }
      pdfBase64 = fs.readFileSync(pdfPath).toString('base64');
    }

    const parsed = await parseWorkoutPlan({
      imageBase64: pdfBase64,
      imageMediaType: 'application/pdf',
    });

    const { plan, partsFree } = await readWeekFreed(supabase, week_start_date, parsed);
    return NextResponse.json({ ...plan, dateRange: programWeek.date_range ?? null, ...(partsFree ? { partsFree } : {}) });
  } catch (error: any) {
    console.error('Sync-from-program error:', errorCode(error));

    const rawMessage: string = error?.message || '';

    const file = unreadableFile(error);
    if (file) return NextResponse.json({ error: file.message, code: file.code, why: file.why }, { status: file.status });
    if (!(error instanceof EmptyParseError)) reportRouteError('plans/sync-from-program', error, { upstream: error?.status ?? null }, error?.status ?? 500);

    // Same as /api/parse-workout: a structurally valid but empty read is a
    // 422 the coach can act on, not a 500.
    if (error instanceof ParseTimeoutError) {
      return NextResponse.json({ error: 'Internal error', code: error.code }, { status: 504 });
    }

    if (error instanceof EmptyParseError) {
      return NextResponse.json(
        {
          error:
            'No workouts could be read from this week’s program PDF. Check the file on the Program page, or build the week from a pasted plan instead.',
          code: 'empty_parse',
        },
        { status: 422 }
      );
    }

    if (/credit balance is too low/i.test(rawMessage)) {
      return NextResponse.json(
        {
          error:
            'AI parsing is temporarily unavailable — the Anthropic API account is out of credits. Add credits in the Anthropic console (Plans & Billing), then try again.',
          code: 'insufficient_credits',
        },
        { status: 402 }
      );
    }

    if (error?.status === 429 || error?.status === 529) {
      return NextResponse.json({ error: 'The AI service is busy right now. Please wait a moment and try again.', code: 'rate_limited' }, { status: 503 });
    }

    return NextResponse.json(
      { error: rawMessage || 'Failed to sync from program', code: 'parse_failed' },
      { status: 500 }
    );
  }
}
