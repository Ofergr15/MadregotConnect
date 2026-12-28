import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { errorBody, internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { israelToday } from '@/lib/utils';
import {
  FEATURE_KEY, candidateDates, isReviewKind, parseAnswers, parseReview, reviewOpen, weekEnd,
  type ReviewKind, type StoredReview,
} from '@/lib/session-review/model';
import { activeQuestionsFor, allQuestions, myGarminRpe, myReview, saveReview, targetOn, whoCanReview } from '@/lib/session-review/server';

export const dynamic = 'force-dynamic';

const PRIVATE = { 'Cache-Control': 'private, no-store' };

const own = (r: StoredReview | null) => r && ({
  rpe: r.rpe, comment: r.comment, answers: r.answers ?? {}, anonymous: r.anonymous, at: r.updated_at ?? r.created_at,
});

/**
 * GET /api/session-review[?kind=session|week][&date=YYYY-MM-DD]  (flag session_review, per caller)
 *
 * The CALLER's review: the Tuesday / Friday quality session or long run (kind session, the default) or the plan
 * week (kind week, `date` = its Sunday) they can review, its admin questions and their own answer.
 * Without `date`: the newest review still open today. Self only — no athlete id is read.
 *
 * 200 → { kind, target: { date, endDate, workout } | null, eligible, open, questions, garminRpe, review }
 *   target null = nothing to review. eligible = took part (session) / ran that week (week), or
 *   already answered. garminRpe: the RPE the caller gave on their watch (1-10, the form's starting
 *   answer, the runner can change it) | null. review: { rpe, comment, answers, anonymous, at } | null.
 * 404 when the flag is off for the caller.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.athleteId) return NextResponse.json(errorBody(403, 'no athlete', 'forbidden'), { status: 403, headers: PRIVATE });
  const db = createServerClient();
  if (!(await isFeatureEnabled(FEATURE_KEY, caller.athleteId, db))) {
    return NextResponse.json(errorBody(404, 'not enabled', 'not_found'), { status: 404, headers: PRIVATE });
  }
  const q = new URL(request.url).searchParams;
  const kindParam = q.get('kind') || 'session';
  if (!isReviewKind(kindParam)) return NextResponse.json(errorBody(400, 'kind must be session or week'), { status: 400, headers: PRIVATE });
  const kind: ReviewKind = kindParam;
  const asked = q.get('date');
  if (asked && !isCalendarDate(asked)) return NextResponse.json(errorBody(400, 'date must be YYYY-MM-DD'), { status: 400, headers: PRIVATE });
  try {
    const today = israelToday();
    let target = null;
    for (const d of asked ? [asked] : candidateDates(kind, today)) {
      if (d > today) break;
      const t = await targetOn(db, kind, d);
      if (t.reviewable) { target = t; break; }
    }
    if (!target) {
      return NextResponse.json({ kind, target: null, eligible: false, open: false, questions: [], garminRpe: null, review: null }, { headers: PRIVATE });
    }
    // No stored review while viewing as someone: it may be one the runner sent without a name.
    const [people, review, questions, watchRpe] = await Promise.all([
      whoCanReview(db, kind, target.date, today, true),
      caller.viewingAsBy ? null : myReview(db, caller.athleteId, kind, target.date),
      activeQuestionsFor(db, kind, target.date).catch(() => []),
      myGarminRpe(db, caller.athleteId, kind, target.date).catch(() => null),
    ]);
    return NextResponse.json({
      kind,
      target: { date: target.date, endDate: kind === 'week' ? weekEnd(target.date) : null, workout: target.workout?.name || null },
      // An answer already given stays theirs to see even if the marks change afterwards.
      eligible: people.ids.has(caller.athleteId) || !!review,
      open: reviewOpen(kind, target.date, today),
      questions,
      garminRpe: watchRpe,
      review: own(review),
    }, { headers: PRIVATE });
  } catch (err) {
    console.error('[session-review] read failed:', err);
    return NextResponse.json(internalErrorBody('Failed to read the review'), { status: 500, headers: PRIVATE });
  }
}

/**
 * POST /api/session-review  { kind?, date, rpe 1-10, comment?, anonymous?, answers? }
 *
 * Writes or changes the caller's own review. 403 `not_participant` when they could not review it
 * (and have no answer to change), 409 `closed` outside its window, 404 `no_session` when the date
 * is no quality session or long run, 403 `view_as_read_only` while viewing as someone, 409
 * `named_already` when an answer saved with a name is sent again without one (staff have read it
 * with the name).
 */
export async function POST(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.athleteId) return NextResponse.json(errorBody(403, 'no athlete', 'forbidden'), { status: 403, headers: PRIVATE });
  if (caller.viewingAsBy) {
    return NextResponse.json(errorBody(403, 'Read-only while viewing as someone else', 'view_as_read_only'), { status: 403, headers: PRIVATE });
  }
  const db = createServerClient();
  if (!(await isFeatureEnabled(FEATURE_KEY, caller.athleteId, db))) {
    return NextResponse.json(errorBody(404, 'not enabled', 'not_found'), { status: 404, headers: PRIVATE });
  }
  const parsed = parseReview(await request.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json(errorBody(400, parsed.error), { status: 400, headers: PRIVATE });
  const { kind, date, value } = parsed;
  try {
    const today = israelToday();
    if (!reviewOpen(kind, date, today)) {
      return NextResponse.json(errorBody(409, 'This review is not open', 'conflict', { reason: 'closed' }), { status: 409, headers: PRIVATE });
    }
    const target = await targetOn(db, kind, date);
    if (!target.reviewable) {
      return NextResponse.json(errorBody(404, 'No session to review on that date', 'not_found', { reason: 'no_session' }), { status: 404, headers: PRIVATE });
    }
    // The questions are read without a fallback here: "no questions" would refuse or drop real answers.
    const [people, existing, questions, every] = await Promise.all([
      whoCanReview(db, kind, date, today, true),
      myReview(db, caller.athleteId, kind, date),
      activeQuestionsFor(db, kind, date),
      allQuestions(db, kind),
    ]);
    if (!people.ids.has(caller.athleteId) && !existing) {
      return NextResponse.json(errorBody(403, 'Only those who took part can review it', 'forbidden', { reason: 'not_participant' }), { status: 403, headers: PRIVATE });
    }
    // A form opened before a question was taken down still sends an answer to it: that one is dropped
    // (a stored answer to it is kept below). An id that is no question at all is still refused.
    const offReview = new Set([...every.map((q) => q.id), ...Object.keys(existing?.answers ?? {})].filter((id) => !questions.some((q) => q.id === id)));
    const sent = value.answers && typeof value.answers === 'object' && !Array.isArray(value.answers)
      ? Object.fromEntries(Object.entries(value.answers).filter(([id]) => !offReview.has(id)))
      : value.answers;
    // Once saved with a name, staff have read it as theirs: making it anonymous now would only hide it
    // and bring the same words back without a name later. The other way (adding the name) is the runner's to give.
    if (existing && !existing.anonymous && value.anonymous === true) {
      return NextResponse.json(errorBody(409, 'An answer sent with your name stays with your name', 'conflict', { reason: 'named_already' }), { status: 409, headers: PRIVATE });
    }
    const named = new Set(sent && typeof sent === 'object' && !Array.isArray(sent) ? Object.keys(sent) : []);
    const answers = parseAnswers(sent, questions);
    if (!answers.ok) return NextResponse.json(errorBody(400, answers.error), { status: 400, headers: PRIVATE });
    const saved = await saveReview(db, caller.athleteId, kind, date, {
      rpe: value.rpe,
      // Left out of the body = unchanged: an update that sends only the RPE keeps the note and stays without a name.
      comment: value.comment === undefined ? (existing?.comment ?? null) : value.comment,
      anonymous: value.anonymous ?? existing?.anonymous ?? false,
      // A stored answer stays unless the body names that question: one taken down since always stays, and
      // a live one is changed or cleared ("" for a text answer) only when it is sent.
      answers: { ...Object.fromEntries(Object.entries(existing?.answers ?? {}).filter(([id]) => offReview.has(id) || !named.has(id))), ...answers.value },
    });
    return NextResponse.json({ review: own(saved) }, { headers: PRIVATE });
  } catch (err) {
    console.error('[session-review] save failed:', err);
    return NextResponse.json(internalErrorBody('Failed to save the review'), { status: 500, headers: PRIVATE });
  }
}
