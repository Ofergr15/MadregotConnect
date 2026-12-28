import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The session review (Ori, 2026-12-17): after Tuesday's and Friday's quality session, only the
 * runners who took part are asked to review it (RPE 1-10, stars, a comment); on Saturday everyone who
 * ran that week reviews the week (RPE 1-10, a comment); admins can add their own questions. Behind
 * `session_review` (default off). Pins: which mornings count, who took part, the windows, the POST
 * gates, anonymity on the staff side, and the admin question gate.
 */

import {
  candidateDates, garminRpe, isReviewSession, ledgerTag, parseAnswers, parseQuestion, parseReview, participantIds, questionsFor,
  reviewOpen, reviewUrl, summarize, type RpeRun, type StoredQuestion, type StoredReview,
} from '@/lib/session-review/model';
import { FEATURES } from '@/lib/features/flags';
import { KIND_CATEGORY } from '@/lib/notifications/prefs';

const SUN = '2026-12-13';
const TUE = '2026-12-15';
const THU = '2026-12-17';
const FRI = '2026-12-18';
const SAT = '2026-12-19';
const NEXT_SUN = '2026-12-20';
const MON = '2026-12-21';

const question = (over: Partial<StoredQuestion> = {}): StoredQuestion => ({
  id: 'q1', kind: 'session', review_date: null, question: 'Was the warm-up long enough?', options: ['Yes', 'No'],
  active: true, created_at: '2026-12-10T08:00:00Z', ...over,
});

describe('model', () => {
  it('a review session is a Tuesday or Friday quality morning or long run, not an easy one', () => {
    expect(isReviewSession(TUE, { name: 'Intervals', type: 'intervals' } as never)).toBe(true);
    expect(isReviewSession(FRI, { name: 'Tempo', type: 'tempo' } as never)).toBe(true);
    expect(isReviewSession(FRI, { name: 'Long', type: 'long', long: true } as never)).toBe(true);
    expect(isReviewSession(THU, { name: 'Intervals', type: 'intervals' } as never)).toBe(false);
    expect(isReviewSession(TUE, null)).toBe(false);
  });

  it('a session review is open on the day and the next; a week review from its Saturday to Monday', () => {
    expect(reviewOpen('session', TUE, '2026-12-14')).toBe(false);
    expect(reviewOpen('session', TUE, TUE)).toBe(true);
    expect(reviewOpen('session', TUE, '2026-12-16')).toBe(true);
    expect(reviewOpen('session', TUE, THU)).toBe(false);
    expect(candidateDates('session', THU)).toEqual([THU, '2026-12-16']);

    expect(reviewOpen('week', SUN, FRI)).toBe(false);
    expect(reviewOpen('week', SUN, SAT)).toBe(true);
    expect(reviewOpen('week', SUN, MON)).toBe(true);
    expect(reviewOpen('week', SUN, '2026-12-22')).toBe(false);
    expect(candidateDates('week', NEXT_SUN)).toEqual([SUN]);
    expect(candidateDates('week', THU)).toEqual([]);
  });

  it('the coach mark wins both ways; otherwise the GPS or a check-in is enough', () => {
    const ids = participantIds({
      coach: new Map([['marked-in', true], ['marked-out', false]]),
      together: new Set(['marked-out', 'gps']),
      checkedIn: new Set(['tapped']),
    });
    expect([...ids].sort()).toEqual(['gps', 'marked-in', 'tapped']);
  });

  it('parses a session review: RPE 1-10 required, no stars', () => {
    const ok = parseReview({ date: TUE, rpe: 7, comment: '  good  ', anonymous: true });
    expect(ok).toEqual({ ok: true, kind: 'session', date: TUE, value: { rpe: 7, comment: 'good', anonymous: true, answers: undefined } });
    expect(parseReview({ date: TUE, rpe: 10 }).ok).toBe(true);
    expect(parseReview({ date: TUE, rpe: 0 }).ok).toBe(false);
    expect(parseReview({ date: TUE, rpe: 11 }).ok).toBe(false);
    expect(parseReview({ date: TUE, rpe: 6.5 }).ok).toBe(false);
    expect(parseReview({ date: TUE }).ok).toBe(false);
    expect(parseReview({ date: TUE, rpe: 6, rating: 4 })).toEqual({ ok: false, error: 'unknown field: rating' });
    expect(parseReview({ date: '15/12', rpe: 6 }).ok).toBe(false);
    expect(parseReview({ date: TUE, rpe: 6, comment: 'x'.repeat(501) }).ok).toBe(false);
    expect(parseReview({ date: TUE, rpe: 6, athleteId: 'someone' })).toEqual({ ok: false, error: 'unknown field: athleteId' });
    expect(parseReview([]).ok).toBe(false);
  });

  it('parses a week review: keyed by its Sunday, RPE only', () => {
    expect(parseReview({ kind: 'week', date: SUN, rpe: 5 })).toMatchObject({ ok: true, kind: 'week', value: { rpe: 5 } });
    expect(parseReview({ kind: 'week', date: SAT, rpe: 5 }).ok).toBe(false);
    expect(parseReview({ kind: 'month', date: SUN, rpe: 5 }).ok).toBe(false);
  });

  it('staff see answers without a name only once there are 4, with no name, id or time, after the named ones', () => {
    const row = (id: string, anonymous: boolean, rpe: number, comment: string | null, answers = {}, at = '10:00'): StoredReview => ({
      athlete_id: id, kind: 'session', review_date: TUE, rpe, comment, answers, anonymous,
      created_at: `${TUE}T${at}:00Z`, updated_at: null,
    });
    const qs = [{ id: 'q1', kind: 'session' as const, reviewDate: null, question: 'Q?', options: ['Yes', 'No'] },
      { id: 'q2', kind: 'session' as const, reviewDate: null, question: 'Why?', options: null }];
    const names = new Map([['a', 'Dana'], ['b', 'Secret'], ['c', 'Secret'], ['d', 'Secret'], ['e', 'Secret']]);
    const named = row('a', false, 8, null, { q1: 0 });

    // Three without a name: none of them reaches staff, in any figure.
    const few = summarize('session', TUE, 'Intervals', 12, [named,
      row('b', true, 5, 'too long', { q1: 1, q2: 'legs' }), row('c', true, 3, null), row('d', true, 9, null)], names, qs);
    expect(few).toMatchObject({ answered: 1, averageRpe: 8 });
    expect(few.rpeCounts.reduce((x, y) => x + y, 0)).toBe(1);
    expect(few.questions[0].counts).toEqual([1, 0]);
    expect(few.questions[1].texts).toEqual([]);
    expect(few.reviews).toHaveLength(1);
    expect(JSON.stringify(few)).not.toContain('too long');

    // Four: they show, after the named answer, by what they say and never by when they came.
    const enough = summarize('session', TUE, 'Intervals', 12, [named,
      row('b', true, 5, 'too long', { q1: 1, q2: 'legs' }, '11:00'), row('c', true, 3, null, {}, '09:00'),
      row('d', true, 9, null, {}, '12:00'), row('e', true, 4, 'fine', {}, '08:00')], names, qs);
    expect(enough).toMatchObject({ answered: 5, averageRpe: 5.8 });
    expect(enough.questions[0].counts).toEqual([1, 1]);
    expect(enough.questions[1].texts).toEqual(['legs']);
    expect(enough.reviews[0]).toMatchObject({ name: 'Dana', athleteId: 'a' });
    expect(enough.reviews.slice(1).map((r) => [r.rpe, r.comment])).toEqual([[4, 'fine'], [5, 'too long'], [3, null], [9, null]]);
    expect(enough.reviews.slice(1).every((r) => r.name === null && r.athleteId === null && r.at === null)).toBe(true);
    for (const s of [few, enough]) {
      expect(JSON.stringify(s)).not.toContain('Secret');
      expect(JSON.stringify(s)).not.toMatch(/"[bcde]"/);
    }
  });

  it('admin questions: a review carries those for its kind and date, written before it closed, at most 3', () => {
    const all = [
      question(),
      question({ id: 'q2', review_date: TUE }),
      question({ id: 'q3', review_date: FRI }),
      question({ id: 'q4', kind: 'week' }),
      question({ id: 'q5', active: false }),
      question({ id: 'q6', created_at: '2026-12-30T08:00:00Z' }),
      question({ id: 'q7', created_at: '2026-12-11T08:00:00Z' }),
      question({ id: 'q8', created_at: '2026-12-12T08:00:00Z' }),
    ];
    expect(questionsFor('session', TUE, all).map((q) => q.id)).toEqual(['q1', 'q2', 'q7']);
    expect(questionsFor('session', FRI, all).map((q) => q.id)).toEqual(['q1', 'q3', 'q7']);
    expect(questionsFor('week', SUN, all).map((q) => q.id)).toEqual(['q4']);
    // A question taken down since stays on a summary where someone answered it.
    expect(questionsFor('session', TUE, [question({ active: false })], new Set(['q1'])).map((q) => q.id)).toEqual(['q1']);
  });

  it('checks an admin question and the answers to it', () => {
    expect(parseQuestion({ kind: 'session', question: 'How was the warm-up?', options: ['Good', 'Too short'] })).toMatchObject({ ok: true });
    expect(parseQuestion({ kind: 'week', question: 'Anything else?' })).toMatchObject({ ok: true, value: { options: null } });
    expect(parseQuestion({ kind: 'week', reviewDate: SAT, question: 'x' }).ok).toBe(false);
    expect(parseQuestion({ kind: 'session', question: '' }).ok).toBe(false);
    expect(parseQuestion({ kind: 'session', question: 'x', options: ['one'] }).ok).toBe(false);
    expect(parseQuestion({ kind: 'session', question: 'x', options: ['a', 'a'] }).ok).toBe(false);
    expect(parseQuestion({ kind: 'session', question: 'x', audience: 'all' }).ok).toBe(false);

    const qs = [{ id: 'q1', kind: 'session' as const, reviewDate: null, question: 'Q', options: ['a', 'b'] },
      { id: 'q2', kind: 'session' as const, reviewDate: null, question: 'T', options: null }];
    expect(parseAnswers({ q1: 1, q2: ' fine ' }, qs)).toEqual({ ok: true, value: { q1: 1, q2: 'fine' } });
    expect(parseAnswers({ q1: 2 }, qs).ok).toBe(false);
    expect(parseAnswers({ q9: 0 }, qs).ok).toBe(false);
    expect(parseAnswers({ q2: 3 }, qs).ok).toBe(false);
    expect(parseAnswers(undefined, qs)).toEqual({ ok: true, value: {} });
  });

  it('starts the RPE from the watch: the morning’s longest rated run, or the week’s rated runs by time', () => {
    const run = (start: string, rpe: number | null, distance = 10000, duration = 3000, type = 'running'): RpeRun =>
      ({ start_time: start, activity_type: type, distance, duration, perceived_rpe: rpe });
    const isRun = (t: string | null) => t === 'running';
    const day = [
      run(`${TUE}T06:00:00`, 3, 3000),          // warm-up
      run(`${TUE}T06:30:00`, 8, 12000),         // the session
      run(`${TUE}T18:00:00`, 2, 20000),         // the evening jog is not the session
      run(`${TUE}T07:30:00`, 9, 30000, 1, 'cycling'),
    ];
    expect(garminRpe('session', TUE, day, isRun)).toBe(8);
    expect(garminRpe('session', TUE, [run(`${TUE}T06:30:00`, null)], isRun)).toBeNull();
    expect(garminRpe('session', TUE, [run(`${TUE}T06:30:00`, 0)], isRun)).toBeNull();
    expect(garminRpe('session', FRI, day, isRun)).toBeNull();
    const week = [
      run(`${SUN}T06:00:00`, 4, 10000, 3600),
      run(`${TUE}T06:00:00`, 8, 12000, 3600),
      run(`${SAT}T06:00:00`, 6, 25000, 7200),
      run(`${NEXT_SUN}T06:00:00`, 10, 10000, 3600), // next week
    ];
    expect(garminRpe('week', SUN, week, isRun)).toBe(6); // (4×1 + 8×1 + 6×2) / 4
    expect(garminRpe('week', SUN, [], isRun)).toBeNull();
  });

  it('is off by default and its pushes sit in the workouts category', () => {
    expect(FEATURES.session_review.defaultEnabled).toBe(false);
    expect(KIND_CATEGORY.session_review_prompt).toBe('workouts');
    expect(KIND_CATEGORY.week_review_prompt).toBe('workouts');
    expect(ledgerTag('week', SUN, 'a')).toBe('weekReview:2026-12-13:a');
    expect(ledgerTag('session', TUE, 'a')).toBe('sessionReview:2026-12-15:a');
    expect(reviewUrl('week', SUN)).toBe('/dashboard/session-review?kind=week&date=2026-12-13');
  });
});

// ── Routes ───────────────────────────────────────────────────────────────

type Caller = { athleteId: string; isStaff: boolean; isSuperUser: boolean; canApprove?: boolean; role?: string; viewingAsBy: string | null };
const member: Caller = { athleteId: 'me', isStaff: false, isSuperUser: false, viewingAsBy: null };
const caller = vi.fn((): Caller => member);
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: caller() }),
  requireStaffCaller: async () => {
    const c = caller();
    return c.isStaff || c.isSuperUser
      ? { denied: null, caller: c }
      : { denied: new Response(JSON.stringify({ error: 'Staff access required' }), { status: 403 }), caller: c };
  },
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
const flagOn = vi.fn(() => true);
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async () => flagOn(),
  enablementRows: async () => (flagOn() ? [{ feature: 'session_review', scope_type: 'club', scope_id: '*', enabled: true }] : []),
}));

const reviewable = vi.fn((_d: string) => true);
const participants = vi.fn(() => new Set(['me']));
const unread = vi.fn(() => false);
const strictCalls: boolean[] = [];
const existing = vi.fn((): StoredReview | null => null);
const saved: unknown[] = [];
const summaries = vi.fn();
const added: unknown[] = [];
const activeQs = vi.fn((): StoredQuestion[] => []);
/** All questions of the kind (null = the same as activeQs). */
const allQs = vi.fn((): StoredQuestion[] | null => null);
const watchRpe = vi.fn((): number | null => 7);
vi.mock('@/lib/session-review/server', () => ({
  targetOn: async (_db: unknown, kind: string, date: string) => ({ kind, date, workout: kind === 'session' ? { name: 'Intervals' } : null, reviewable: reviewable(date) }),
  whoCanReview: async (_db: unknown, _k: string, _d: string, _t: string, strict?: boolean) => {
    strictCalls.push(!!strict);
    if (unread()) throw new Error('unread');
    return { ids: participants(), facts: new Map(), names: new Map() };
  },
  myReview: async () => existing(),
  myGarminRpe: async () => watchRpe(),
  activeQuestionsFor: async () => activeQs().map((q) => ({ id: q.id, kind: q.kind, reviewDate: q.review_date, question: q.question, options: q.options })),
  saveReview: async (_db: unknown, id: string, kind: string, date: string, v: Record<string, unknown>) => {
    saved.push({ id, kind, date, ...v });
    return { athlete_id: id, kind, review_date: date, ...v, created_at: 'now', updated_at: 'now' };
  },
  summariesBetween: async () => summaries(),
  allQuestions: async () => allQs() ?? activeQs(),
  addQuestion: async (_db: unknown, by: string, v: Record<string, unknown>) => {
    added.push({ by, ...v });
    return { id: 'new', kind: v.kind, review_date: v.reviewDate, question: v.question, options: v.options, active: true, created_at: 'now' };
  },
  retireQuestion: async () => true,
}));

const { israelToday, addDaysToDateStr } = await import('@/lib/utils');
const today = israelToday();

function req(path: string, method = 'GET', body?: unknown) {
  return new Request(`http://x${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) });
}

describe('POST /api/session-review', () => {
  beforeEach(() => {
    saved.length = 0;
    flagOn.mockReturnValue(true);
    reviewable.mockReturnValue(true);
    participants.mockReturnValue(new Set(['me']));
    existing.mockReturnValue(null);
    activeQs.mockReturnValue([]);
    caller.mockReturnValue(member);
  });
  const body = () => ({ date: today, rpe: 7, anonymous: true });

  it('saves the caller’s own review, anonymous flag included', async () => {
    const { POST } = await import('@/app/api/session-review/route');
    const res = await POST(req('/api/session-review', 'POST', body()));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(saved).toEqual([{ id: 'me', kind: 'session', date: today, rpe: 7, comment: null, anonymous: true, answers: {} }]);
  });

  it('saves answers to the review’s admin questions and refuses answers to others', async () => {
    activeQs.mockReturnValue([question()]);
    const { POST } = await import('@/app/api/session-review/route');
    expect((await POST(req('/api/session-review', 'POST', { ...body(), answers: { q1: 1 } }))).status).toBe(200);
    expect(saved[0]).toMatchObject({ answers: { q1: 1 } });
    expect((await POST(req('/api/session-review', 'POST', { ...body(), answers: { other: 0 } }))).status).toBe(400);
  });

  it('refuses someone who did not take part', async () => {
    participants.mockReturnValue(new Set(['someone-else']));
    const { POST } = await import('@/app/api/session-review/route');
    const res = await POST(req('/api/session-review', 'POST', body()));
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe('not_participant');
    expect(saved).toEqual([]);
  });

  it('lets someone change an answer they already gave', async () => {
    participants.mockReturnValue(new Set());
    existing.mockReturnValue({ athlete_id: 'me', kind: 'session', review_date: today, rpe: 4, comment: null, answers: {}, anonymous: true, created_at: 'x', updated_at: null });
    const { POST } = await import('@/app/api/session-review/route');
    expect((await POST(req('/api/session-review', 'POST', body()))).status).toBe(200);
  });

  it('keeps an answer saved with a name named: sending it again without one is 409, adding the name is fine', async () => {
    existing.mockReturnValue({ athlete_id: 'me', kind: 'session', review_date: today, rpe: 4, comment: null, answers: {}, anonymous: false, created_at: 'x', updated_at: null });
    const { POST } = await import('@/app/api/session-review/route');
    const res = await POST(req('/api/session-review', 'POST', body()));
    expect(res.status).toBe(409);
    expect((await res.json()).reason).toBe('named_already');
    expect(saved).toEqual([]);
    expect((await POST(req('/api/session-review', 'POST', { ...body(), anonymous: false }))).status).toBe(200);
    expect((await POST(req('/api/session-review', 'POST', { date: today, rpe: 5 }))).status).toBe(200);
    expect(saved.map((s) => (s as { anonymous: boolean }).anonymous)).toEqual([false, false]);

    existing.mockReturnValue({ athlete_id: 'me', kind: 'session', review_date: today, rpe: 4, comment: null, answers: {}, anonymous: true, created_at: 'x', updated_at: null });
    expect((await POST(req('/api/session-review', 'POST', { ...body(), anonymous: false }))).status).toBe(200);
  });

  it('is 404 with the switch off, 409 once closed, 404 on a day with no session, 403 in view-as', async () => {
    const { POST } = await import('@/app/api/session-review/route');
    flagOn.mockReturnValue(false);
    expect((await POST(req('/api/session-review', 'POST', body()))).status).toBe(404);
    flagOn.mockReturnValue(true);

    const closed = await POST(req('/api/session-review', 'POST', { ...body(), date: addDaysToDateStr(today, -5) }));
    expect(closed.status).toBe(409);
    expect((await closed.json()).reason).toBe('closed');

    reviewable.mockReturnValue(false);
    const none = await POST(req('/api/session-review', 'POST', body()));
    expect(none.status).toBe(404);
    expect((await none.json()).reason).toBe('no_session');
    reviewable.mockReturnValue(true);

    caller.mockReturnValue({ ...member, isStaff: true, viewingAsBy: 'coach' });
    expect((await POST(req('/api/session-review', 'POST', body()))).status).toBe(403);
    expect(saved).toEqual([]);
  });

  it('saves an update that still carries the answer to a question taken down, and keeps that answer', async () => {
    existing.mockReturnValue({ athlete_id: 'me', kind: 'session', review_date: today, rpe: 4, comment: null, answers: { gone: 0 }, anonymous: true, created_at: 'x', updated_at: null });
    activeQs.mockReturnValue([question()]);
    const { POST } = await import('@/app/api/session-review/route');
    expect((await POST(req('/api/session-review', 'POST', { ...body(), answers: { gone: 0, q1: 1 } }))).status).toBe(200);
    expect(saved[0]).toMatchObject({ answers: { gone: 0, q1: 1 } });
  });

  it('an update that leaves out the note and the no-name choice keeps both', async () => {
    existing.mockReturnValue({ athlete_id: 'me', kind: 'session', review_date: today, rpe: 4, comment: 'kept', answers: {}, anonymous: true, created_at: 'x', updated_at: null });
    const { POST } = await import('@/app/api/session-review/route');
    expect((await POST(req('/api/session-review', 'POST', { date: today, rpe: 6 }))).status).toBe(200);
    expect(saved[0]).toMatchObject({ rpe: 6, comment: 'kept', anonymous: true });
    saved.length = 0;
    expect((await POST(req('/api/session-review', 'POST', { date: today, rpe: 6, comment: '', anonymous: false }))).status).toBe(200);
    expect(saved[0]).toMatchObject({ comment: null, anonymous: false });
  });

  it('a first answer from a form opened before a question was taken down is saved without it', async () => {
    const gone = question({ id: 'gone', active: false });
    activeQs.mockReturnValue([question()]);
    allQs.mockReturnValue([question(), gone]);
    const { POST } = await import('@/app/api/session-review/route');
    expect((await POST(req('/api/session-review', 'POST', { ...body(), answers: { gone: 1, q1: 0 } }))).status).toBe(200);
    expect(saved[0]).toMatchObject({ answers: { q1: 0 } });
    allQs.mockReturnValue(null);
  });

  it('keeps stored answers to live questions the body leaves out, and clears a text one sent empty', async () => {
    activeQs.mockReturnValue([question(), question({ id: 'free', options: null })]);
    existing.mockReturnValue({ athlete_id: 'me', kind: 'session', review_date: today, rpe: 4, comment: null, answers: { q1: 1, free: 'long' }, anonymous: false, created_at: 'x', updated_at: null });
    const { POST } = await import('@/app/api/session-review/route');
    expect((await POST(req('/api/session-review', 'POST', { date: today, rpe: 6 }))).status).toBe(200);
    expect(saved[0]).toMatchObject({ answers: { q1: 1, free: 'long' } });
    saved.length = 0;
    expect((await POST(req('/api/session-review', 'POST', { date: today, rpe: 6, answers: { free: '' } }))).status).toBe(200);
    expect(saved[0]).toMatchObject({ answers: { q1: 1 } });
  });

  it('answers 500, not "did not take part", when who took part cannot be read', async () => {
    unread.mockReturnValue(true);
    strictCalls.length = 0;
    const { GET, POST } = await import('@/app/api/session-review/route');
    expect((await GET(req('/api/session-review'))).status).toBe(500);
    expect((await POST(req('/api/session-review', 'POST', body()))).status).toBe(500);
    expect(saved).toEqual([]);
    expect(strictCalls).toEqual([true, true]);
    unread.mockReturnValue(false);
  });

  it('refuses a body that names another athlete', async () => {
    const { POST } = await import('@/app/api/session-review/route');
    expect((await POST(req('/api/session-review', 'POST', { ...body(), athleteId: 'other' }))).status).toBe(400);
  });

  it('a week review is refused outside its Saturday-to-Monday window', async () => {
    const { POST } = await import('@/app/api/session-review/route');
    const sunday = addDaysToDateStr(today, -new Date(`${today}T12:00:00Z`).getUTCDay());
    const res = await POST(req('/api/session-review', 'POST', { kind: 'week', date: addDaysToDateStr(sunday, -14), rpe: 5 }));
    expect(res.status).toBe(409);
  });
});

describe('GET /api/session-review', () => {
  beforeEach(() => {
    flagOn.mockReturnValue(true);
    reviewable.mockReturnValue(true);
    participants.mockReturnValue(new Set(['me']));
    existing.mockReturnValue(null);
    activeQs.mockReturnValue([question()]);
    caller.mockReturnValue(member);
  });

  it('answers today’s session, its questions and whether the caller took part', async () => {
    const { GET } = await import('@/app/api/session-review/route');
    const res = await GET(req('/api/session-review'));
    expect(await res.json()).toEqual({
      kind: 'session', target: { date: today, endDate: null, workout: 'Intervals' }, eligible: true, open: true,
      questions: [{ id: 'q1', kind: 'session', reviewDate: null, question: 'Was the warm-up long enough?', options: ['Yes', 'No'] }],
      garminRpe: 7,
      review: null,
    });
    participants.mockReturnValue(new Set());
    expect((await (await GET(req('/api/session-review'))).json()).eligible).toBe(false);
  });

  it('never shows the stored review while viewing as the runner', async () => {
    existing.mockReturnValue({ athlete_id: 'me', kind: 'session', review_date: today, rpe: 4, comment: 'private', answers: {}, anonymous: true, created_at: 'x', updated_at: null });
    caller.mockReturnValue({ ...member, viewingAsBy: 'owner' });
    const { GET } = await import('@/app/api/session-review/route');
    expect((await (await GET(req('/api/session-review'))).json()).review).toBeNull();
  });

  it('answers no target when nothing is open', async () => {
    reviewable.mockReturnValue(false);
    const { GET } = await import('@/app/api/session-review/route');
    expect((await (await GET(req('/api/session-review'))).json()).target).toBeNull();
    expect((await GET(req('/api/session-review?kind=year'))).status).toBe(400);
  });
});

describe('GET /api/session-review/summary', () => {
  beforeEach(() => {
    flagOn.mockReturnValue(true);
    summaries.mockResolvedValue({ sessions: [], weeks: [] });
  });

  it('is staff only', async () => {
    caller.mockReturnValue(member);
    const { GET } = await import('@/app/api/session-review/summary/route');
    expect((await GET(req('/api/session-review/summary'))).status).toBe(403);
    caller.mockReturnValue({ ...member, athleteId: 'coach', isStaff: true });
    const res = await GET(req('/api/session-review/summary'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sessions: [], weeks: [] });
  });

  it('refuses a range longer than eight weeks', async () => {
    caller.mockReturnValue({ ...member, athleteId: 'coach', isStaff: true });
    const { GET } = await import('@/app/api/session-review/summary/route');
    expect((await GET(req('/api/session-review/summary?from=2026-01-01&to=2026-12-01'))).status).toBe(400);
  });
});

describe('/api/session-review/questions', () => {
  const coach: Caller = { ...member, athleteId: 'coach', isStaff: true, role: 'coach' };
  const admin: Caller = { ...member, athleteId: 'admin', isStaff: true, role: 'admin' };
  beforeEach(() => {
    added.length = 0;
    flagOn.mockReturnValue(true);
    activeQs.mockReturnValue([]);
  });
  const q = { kind: 'session', question: 'Warm-up long enough?', options: ['Yes', 'No'] };

  it('staff read the questions; only admins write them', async () => {
    const { GET, POST, DELETE } = await import('@/app/api/session-review/questions/route');
    caller.mockReturnValue(member);
    expect((await GET(req('/api/session-review/questions'))).status).toBe(403);
    caller.mockReturnValue(coach);
    expect(await (await GET(req('/api/session-review/questions'))).json()).toEqual({ questions: [], mayWrite: false });
    expect((await POST(req('/api/session-review/questions', 'POST', q))).status).toBe(403);
    expect((await DELETE(req('/api/session-review/questions?id=00000000-0000-0000-0000-000000000000', 'DELETE'))).status).toBe(403);
    expect(added).toEqual([]);

    caller.mockReturnValue(admin);
    expect((await POST(req('/api/session-review/questions', 'POST', q))).status).toBe(200);
    expect(added).toEqual([{ by: 'admin', kind: 'session', reviewDate: null, question: 'Warm-up long enough?', options: ['Yes', 'No'] }]);
    expect((await DELETE(req('/api/session-review/questions?id=00000000-0000-0000-0000-000000000000', 'DELETE'))).status).toBe(200);

    caller.mockReturnValue({ ...coach, canApprove: true });
    expect((await POST(req('/api/session-review/questions', 'POST', q))).status).toBe(200);
  });

  it('refuses a question for a review that has closed or a day with no team session', async () => {
    const { POST } = await import('@/app/api/session-review/questions/route');
    caller.mockReturnValue(admin);
    const lastTuesday = addDaysToDateStr(today, -(((new Date(`${today}T12:00:00Z`).getUTCDay() - 2) + 7) % 7 || 7));
    expect((await POST(req('/api/session-review/questions', 'POST', { ...q, reviewDate: addDaysToDateStr(lastTuesday, -7) }))).status).toBe(400);
    expect((await POST(req('/api/session-review/questions', 'POST', { ...q, reviewDate: addDaysToDateStr(lastTuesday, 8) }))).status).toBe(400); // a Wednesday
    expect((await POST(req('/api/session-review/questions', 'POST', { ...q, reviewDate: addDaysToDateStr(lastTuesday, 7) }))).status).toBe(200);
    expect(added).toHaveLength(1);
  });

  it('refuses a fourth question, view-as and the switch off', async () => {
    const { POST } = await import('@/app/api/session-review/questions/route');
    caller.mockReturnValue(admin);
    activeQs.mockReturnValue([question(), question({ id: 'q2' }), question({ id: 'q3' })]);
    const res = await POST(req('/api/session-review/questions', 'POST', q));
    expect(res.status).toBe(409);
    expect((await res.json()).reason).toBe('too_many');
    // One for every review would also join a dated review that is already full.
    const dated = (id: string) => question({ id, review_date: addDaysToDateStr(today, 7) });
    activeQs.mockReturnValue([dated('d1'), dated('d2'), dated('d3')]);
    expect((await POST(req('/api/session-review/questions', 'POST', q))).status).toBe(409);
    activeQs.mockReturnValue([]);
    caller.mockReturnValue({ ...admin, viewingAsBy: 'owner' });
    expect((await POST(req('/api/session-review/questions', 'POST', q))).status).toBe(403);
    caller.mockReturnValue(admin);
    flagOn.mockReturnValue(false);
    expect((await POST(req('/api/session-review/questions', 'POST', q))).status).toBe(404);
    expect(added).toEqual([]);
  });
});
