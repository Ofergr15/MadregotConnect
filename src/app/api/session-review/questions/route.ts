import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { isFeatureEnabled } from '@/lib/features/server';
import { errorBody, internalErrorBody } from '@/lib/api-error';
import { israelToday } from '@/lib/utils';
import { FEATURE_KEY, MAX_QUESTIONS, lastOpenDay, parseQuestion, questionsSharing, toQuestion } from '@/lib/session-review/model';
import { isTeamDay } from '@/lib/attendance/together';
import { addQuestion, allQuestions, retireQuestion } from '@/lib/session-review/server';

export const dynamic = 'force-dynamic';

const PRIVATE = { 'Cache-Control': 'private, no-store' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Admins write the extra questions: the owner, an admin, or whoever may broadcast to the club (surveys). */
const mayWrite = (c: VerifiedCaller) => c.isSuperUser || c.canApprove || hasRole(c, 'admin');

async function gate(request: Request, write: boolean) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { denied };
  if (write && caller.viewingAsBy) {
    return { denied: NextResponse.json(errorBody(403, 'Read-only while viewing as someone else', 'view_as_read_only'), { status: 403, headers: PRIVATE }) };
  }
  if (write && !mayWrite(caller)) {
    return { denied: NextResponse.json(errorBody(403, 'Admins only', 'forbidden'), { status: 403, headers: PRIVATE }) };
  }
  const db = createServerClient();
  if (!(await isFeatureEnabled(FEATURE_KEY, caller.athleteId, db))) {
    return { denied: NextResponse.json(errorBody(404, 'not enabled', 'not_found'), { status: 404, headers: PRIVATE }) };
  }
  return { denied: null, caller, db };
}

/**
 * GET /api/session-review/questions — STAFF. The admin questions now on the reviews (active only),
 * oldest first: [{ id, kind, reviewDate, question, options }], plus `mayWrite` for the caller.
 */
export async function GET(request: Request) {
  const g = await gate(request, false);
  if (g.denied) return g.denied;
  try {
    const all = await allQuestions(g.db);
    return NextResponse.json({ questions: all.filter((q) => q.active).map(toQuestion), mayWrite: mayWrite(g.caller) }, { headers: PRIVATE });
  } catch (err) {
    console.error('[session-review/questions] read failed:', err);
    return NextResponse.json(internalErrorBody('Failed to read the questions'), { status: 500, headers: PRIVATE });
  }
}

/**
 * POST /api/session-review/questions — ADMINS. { kind: session|week, reviewDate?: YYYY-MM-DD | null,
 * question, options?: string[] (2-6; none = free text) }. reviewDate null = every review of that kind
 * until taken down. 409 `too_many` when that review already carries MAX_QUESTIONS.
 */
export async function POST(request: Request) {
  const g = await gate(request, true);
  if (g.denied) return g.denied;
  const parsed = parseQuestion(await request.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json(errorBody(400, parsed.error), { status: 400, headers: PRIVATE });
  const v = parsed.value;
  const today = israelToday();
  if (v.reviewDate != null && (lastOpenDay(v.kind, v.reviewDate) < today || (v.kind === 'session' && !isTeamDay(v.reviewDate)))) {
    return NextResponse.json(errorBody(400, 'That review is closed, or the date has no team session'), { status: 400, headers: PRIVATE });
  }
  try {
    const active = (await allQuestions(g.db, v.kind)).filter((q) => q.active);
    if (questionsSharing(v.kind, v.reviewDate, active, today) >= MAX_QUESTIONS) {
      return NextResponse.json(errorBody(409, `A review carries at most ${MAX_QUESTIONS} extra questions`, 'conflict', { reason: 'too_many' }), { status: 409, headers: PRIVATE });
    }
    const saved = await addQuestion(g.db, g.caller.athleteId, v);
    return NextResponse.json({ question: toQuestion(saved) }, { headers: PRIVATE });
  } catch (err) {
    console.error('[session-review/questions] save failed:', err);
    return NextResponse.json(internalErrorBody('Failed to save the question'), { status: 500, headers: PRIVATE });
  }
}

/** DELETE /api/session-review/questions?id=… — ADMINS. Takes the question down; answers already given stay. */
export async function DELETE(request: Request) {
  const g = await gate(request, true);
  if (g.denied) return g.denied;
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!UUID.test(id)) return NextResponse.json(errorBody(400, 'id must be a uuid'), { status: 400, headers: PRIVATE });
  try {
    if (!(await retireQuestion(g.db, id))) return NextResponse.json(errorBody(404, 'No such question', 'not_found'), { status: 404, headers: PRIVATE });
    return NextResponse.json({ ok: true }, { headers: PRIVATE });
  } catch (err) {
    console.error('[session-review/questions] delete failed:', err);
    return NextResponse.json(internalErrorBody('Failed to take the question down'), { status: 500, headers: PRIVATE });
  }
}
