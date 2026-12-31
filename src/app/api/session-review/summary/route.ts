import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { errorBody, internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { FEATURE_KEY } from '@/lib/session-review/model';
import { summariesBetween } from '@/lib/session-review/server';

export const dynamic = 'force-dynamic';

const PRIVATE = { 'Cache-Control': 'private, no-store' };
/** At most ~8 weeks: each session works out who took part from that morning's routes. */
const MAX_DAYS = 56;

/**
 * GET /api/session-review/summary[?from=YYYY-MM-DD&to=YYYY-MM-DD]  — STAFF only (flag session_review,
 * resolved for the caller). Default: the last 4 weeks to today.
 *
 * 200 → { sessions: ReviewSummary[], weeks: ReviewSummary[] }, newest first (lib/session-review/model.ts):
 *   { kind, date, endDate, workout, participants, answered, averageRpe, rpeCounts,
 *     questions: [{ id, question, options, counts, texts }], reviews: [{ name, athleteId, rpe, comment, answers, at }] }
 *   An anonymous answer has name, athleteId and at null — for every caller, the owner included — and
 *   reaches no figure (list, counts, average, questions) until the review has ANONYMOUS_MIN (4) of them.
 */
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  if (!(await isFeatureEnabled(FEATURE_KEY, caller.athleteId, db))) {
    return NextResponse.json(errorBody(404, 'not enabled', 'not_found'), { status: 404, headers: PRIVATE });
  }
  const q = new URL(request.url).searchParams;
  const today = israelToday();
  const to = q.get('to') || today;
  const from = q.get('from') || addDaysToDateStr(to, -27);
  if (!isCalendarDate(from) || !isCalendarDate(to) || from > to) {
    return NextResponse.json(errorBody(400, 'from and to must be YYYY-MM-DD, from before to'), { status: 400, headers: PRIVATE });
  }
  if (Date.parse(to) - Date.parse(from) > MAX_DAYS * 86_400_000) {
    return NextResponse.json(errorBody(400, 'range too long'), { status: 400, headers: PRIVATE });
  }
  try {
    return NextResponse.json(await summariesBetween(db, from, to, today), { headers: PRIVATE });
  } catch (err) {
    console.error('[session-review/summary] read failed:', err);
    return NextResponse.json(internalErrorBody('Failed to read the reviews'), { status: 500, headers: PRIVATE });
  }
}
