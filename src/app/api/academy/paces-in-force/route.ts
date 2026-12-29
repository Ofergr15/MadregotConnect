import { NextResponse } from 'next/server';
import { requireSession, authError } from '@/lib/auth-session';
import { notTheirTrainees } from '@/lib/academy/pairing-server';
import { loadThresholdSources } from '@/lib/academy/book-server';
import { loadPaceAdjusts } from '@/lib/academy/coach-tools-server';
import { createServerClient } from '@/lib/supabase/server';
import { isCalendarDate } from '@/lib/calendar-date';
import { planWeekStartOf } from '@/lib/utils';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// As many as one save of the web week builder takes (POST /api/plans).
const MOST_TRAINEES = 200;

/**
 * GET /api/academy/paces-in-force?athleteIds=a,b&weekStart=YYYY-MM-DD
 *   → { paces: { [athleteId]: { thresholdSec, adjust } } }, everybody who was asked for.
 *
 * What the web week builder prices a book workout by, read by the functions the day flow (day-plan) sends by: the trainee's own
 * threshold (null = none), and the pace update with the paces set by hand that count in that week ({} = none).
 *
 * For whoever may save these trainees' weeks (POST /api/plans): one that is not theirs → 403 with `notYours` (their ids) for the whole
 * request, so that it is never taken for "no update". Somebody who is not in the academy is refused too: no book workout is priced for them.
 * A read that failed is an error and never an empty answer.
 */
export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isStaff) return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  try {
    const q = new URL(request.url).searchParams;
    const weekStart = q.get('weekStart') || '';
    const ids = [...new Set((q.get('athleteIds') || '').split(',').map((s) => s.trim()).filter(Boolean))];
    if (!isCalendarDate(weekStart) || !ids.length || ids.length > MOST_TRAINEES) {
      return NextResponse.json({ error: `athleteIds (1 to ${MOST_TRAINEES}) and weekStart=YYYY-MM-DD are required`, code: 'bad_request' }, { status: 400 });
    }
    const notYours = await notTheirTrainees(auth.user, ids);
    if (notYours.length) return NextResponse.json({ error: 'Not your trainee', code: 'forbidden', notYours }, { status: 403 });

    const supabase = createServerClient();
    const [thresholds, adjusts] = await Promise.all([
      loadThresholdSources(supabase, ids, { orThrow: true }),
      loadPaceAdjusts(supabase, ids, planWeekStartOf(weekStart), { orThrow: true }),
    ]);
    return NextResponse.json({ paces: Object.fromEntries(ids.map((id) => [id, { thresholdSec: thresholds[id]?.sec ?? null, adjust: adjusts[id] ?? {} }])) });
  } catch (error) {
    console.error('paces in force:', errorCode(error));
    return NextResponse.json({ error: 'Failed to read the paces' }, { status: 500 });
  }
}
