// The session review — the pure half (Ori, 2026-12-17: "a feedback review only after quality
// sessions, after Tuesday's and Friday's sessions, only those who participated in the team session";
// then: "needs to ask for an RPE, for comments. On Saturday also send a review for the whole
// previous week", "RPE is between 1 and 10", "and allow admins to send surveys there", "also a long
// run", "remove the stars, take the RPE default from Garmin and give them a chance to change it").
//
// Two kinds of review, one form and one table:
// - `session`: after a Tuesday / Friday quality session or long run, for those who took part in it. RPE 1-10
//   (starting from the watch's own RPE when the runner gave one) and a comment.
// - `week`: on Saturday, about the plan week (Sun–Sat) that ends that day, for everyone who ran in
//   it. RPE 1-10 for the week as a whole (starting from the week's watch RPEs) and a comment.
// Admins can add their own questions to either (multiple choice or free text), for one review or
// for every review of that kind until they take the question down.
//
// Not the post-workout prompt (lib/post-workout.ts). That one asks a runner about THEIR run and
// fires when the run syncs. This one asks about the club's session or week.
//
// A session = a team day (Tue / Fri, lib/attendance/together.ts TEAM_DAYS) whose morning the plan
// (or the owner's pick on the plan screen) calls a quality session or a long run, in the published
// week (lib/quality-session/server.ts loadQualityWorkout). Taking part = the coach's presence mark when there is one
// (it is the record), otherwise ran with the group (GPS, the feed's "רצו יחד" rule) or checked in.
//
// Server half: ./server.ts. Routes: /api/session-review (member), /api/session-review/summary
// (staff), /api/session-review/questions (admins).

import type { QualityWorkout } from '@/lib/quality-session/model';
import { isTeamDay } from '@/lib/attendance/together';
import { addDaysToDateStr } from '@/lib/utils';

export const FEATURE_KEY = 'session_review' as const;
export const PROMPT_KIND = 'session_review_prompt';
export const WEEK_PROMPT_KIND = 'week_review_prompt';
export const TABLE = 'session_reviews';
export const QUESTIONS_TABLE = 'session_review_questions';

export const KINDS = ['session', 'week'] as const;
export type ReviewKind = (typeof KINDS)[number];
export const isReviewKind = (v: unknown): v is ReviewKind => v === 'session' || v === 'week';

/** The session push goes from 10:00 Israel (most of the morning has synced) until 14:00. */
export const PUSH_FROM_MIN = 10 * 60;
export const PUSH_UNTIL_MIN = 14 * 60;
/** The week push goes on Saturday from 18:00 until 21:00 Israel. */
export const WEEK_PUSH_FROM_MIN = 18 * 60;
export const WEEK_PUSH_UNTIL_MIN = 21 * 60;
/** Days a review stays open, counted from its first day (Israel dates): a session the day and the
 *  next; a week from its Saturday through Monday. */
export const OPEN_DAYS: Record<ReviewKind, number> = { session: 2, week: 3 };

export const RPE_VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
export const COMMENT_MAX = 500;

/** Admin questions: at most this many on one review, so it stays quick to answer. */
export const MAX_QUESTIONS = 3;
/**
 * Staff see the answers sent without a name only once a review has at least this many (Ori 28.12:
 * "wait for 4"). Below it they are left out of everything staff read about that review — the list,
 * the count, the RPE average and spread, and the extra questions — so that nobody can work out by
 * elimination who sent one. From it on they show with no name, no id and no time, after the named
 * answers and in an order that says nothing about when they came.
 */
export const ANONYMOUS_MIN = 4;

/**
 * The RPE when the runner flips "without my name". A watch's RPE can be read elsewhere in the club, so
 * an anonymous answer never starts from it: switching on clears an RPE still taken from the watch (the
 * runner picks one), and switching off with nothing picked brings the watch's back. A picked RPE stays.
 */
export function rpeForAnonymous(
  anonymous: boolean, current: { rpe: number | null; fromWatch: boolean }, watchRpe: number | null,
): { rpe: number | null; fromWatch: boolean } {
  if (anonymous) return current.fromWatch ? { rpe: null, fromWatch: false } : current;
  if (current.rpe == null && watchRpe != null) return { rpe: watchRpe, fromWatch: true };
  return current;
}
export const QUESTION_MAX = 200;
export const OPTION_MAX = 60;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 6;
export const TEXT_ANSWER_MAX = 300;

/**
 * Is this date's morning a reviewable session: a team day the plan calls a quality session or a long
 * run (Ori 17.12: "also a long run"). An easy morning has no workout here and is not reviewed.
 */
export function isReviewSession(date: string, workout: QualityWorkout | null): boolean {
  return isTeamDay(date) && !!workout;
}

/** The plan week (Sun–Sat) a week review is about, keyed by its Sunday. */
export const weekEnd = (weekStart: string) => addDaysToDateStr(weekStart, 6);
/** The week a Saturday closes: Sunday six days before. */
export const weekStartingBefore = (saturday: string) => addDaysToDateStr(saturday, -6);
export const isSunday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay() === 0;
export const isSaturday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay() === 6;

/** The first day a review can be written: the session day, or the week's Saturday. */
export function opensOn(kind: ReviewKind, date: string): string {
  return kind === 'week' ? weekEnd(date) : date;
}

/** Can a review for `date` (a session day, or a week's Sunday) still be written on `today`? */
export function reviewOpen(kind: ReviewKind, date: string, today: string): boolean {
  const first = opensOn(kind, date);
  return today >= first && today <= addDaysToDateStr(first, OPEN_DAYS[kind] - 1);
}

/** The reviews a member could be writing today, newest first: session dates, or week Sundays. */
export function candidateDates(kind: ReviewKind, today: string): string[] {
  if (kind === 'session') return Array.from({ length: OPEN_DAYS.session }, (_, i) => addDaysToDateStr(today, -i));
  const out: string[] = [];
  for (let i = 0; i < OPEN_DAYS.week; i++) {
    const d = addDaysToDateStr(today, -i);
    if (isSaturday(d)) out.push(weekStartingBefore(d));
  }
  return out;
}

export interface AttendanceSignals {
  /** The coach's mark for that day: true = here, false = not here. */
  coach: Map<string, boolean>;
  /** Ran the morning with others (GPS). */
  together: Set<string>;
  /** Tapped "I'm here" (practice_checkins). */
  checkedIn: Set<string>;
}

/**
 * Who took part. The coach's mark wins both ways (a coach who marked someone absent
 * has seen them not there, whatever the GPS says); without one, a run with the group
 * or a self check-in is enough.
 */
export function participantIds(s: AttendanceSignals): Set<string> {
  const out = new Set<string>();
  for (const [id, present] of s.coach) if (present) out.add(id);
  for (const id of [...s.together, ...s.checkedIn]) if (!s.coach.has(id)) out.add(id);
  return out;
}

// ── Admin questions ─────────────────────────────────────────────────────

export interface ReviewQuestion {
  id: string;
  kind: ReviewKind;
  /** One review only (a session date or a week's Sunday); null = every review of that kind while active. */
  reviewDate: string | null;
  question: string;
  /** Null = a free-text answer. */
  options: string[] | null;
}

export interface StoredQuestion {
  id: string;
  kind: ReviewKind;
  review_date: string | null;
  question: string;
  options: string[] | null;
  active: boolean;
  created_at: string;
}

export const toQuestion = (q: StoredQuestion): ReviewQuestion => ({
  id: q.id, kind: q.kind, reviewDate: q.review_date ? String(q.review_date).slice(0, 10) : null, question: q.question, options: q.options,
});

/** The last day a review can be written. */
export const lastOpenDay = (kind: ReviewKind, date: string) => addDaysToDateStr(opensOn(kind, date), OPEN_DAYS[kind] - 1);

/**
 * The questions a review carries: for that kind, for this date or for every review, and written
 * before the review closed (a question added today does not appear on last month's review) —
 * oldest first, at most MAX_QUESTIONS. The form shows only active ones; a staff summary also keeps
 * a question taken down since, when someone answered it (`answered`).
 */
export function questionsFor(kind: ReviewKind, date: string, all: StoredQuestion[], answered?: Set<string>): ReviewQuestion[] {
  const close = lastOpenDay(kind, date);
  const mine = all
    .filter((q) => q.kind === kind && (q.review_date == null || String(q.review_date).slice(0, 10) === date))
    .filter((q) => String(q.created_at).slice(0, 10) <= close)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  // The form's questions: the oldest active ones, at most MAX_QUESTIONS. The staff summary adds the
  // ones taken down since that someone answered, without pushing a live question off the list.
  const live = new Set(mine.filter((q) => q.active).slice(0, MAX_QUESTIONS).map((q) => q.id));
  return mine.filter((q) => live.has(q.id) || (!q.active && answered?.has(q.id))).map(toQuestion);
}

/**
 * How many questions already sit on the fullest review a new one would join. One for every review
 * also joins each dated review still to close, so their own questions count against it.
 */
export function questionsSharing(kind: ReviewKind, reviewDate: string | null, active: StoredQuestion[], today: string): number {
  const day = (q: StoredQuestion) => (q.review_date == null ? null : String(q.review_date).slice(0, 10));
  const dates = reviewDate != null
    ? [reviewDate]
    : active.map(day).filter((d): d is string => d != null && lastOpenDay(kind, d) >= today);
  const every = active.filter((q) => day(q) == null).length;
  return every + Math.max(0, ...dates.map((d) => active.filter((q) => day(q) === d).length));
}

const QUESTION_KEYS = new Set(['kind', 'reviewDate', 'question', 'options']);

/** An admin's new question, checked. */
export function parseQuestion(body: unknown):
  | { ok: true; value: { kind: ReviewKind; reviewDate: string | null; question: string; options: string[] | null } }
  | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'body must be an object' };
  const b = body as Record<string, unknown>;
  const extra = Object.keys(b).find((k) => !QUESTION_KEYS.has(k));
  if (extra) return { ok: false, error: `unknown field: ${extra}` };
  if (!isReviewKind(b.kind)) return { ok: false, error: 'kind must be session or week' };
  let reviewDate: string | null = null;
  if (b.reviewDate != null) {
    if (typeof b.reviewDate !== 'string' || !isDate(b.reviewDate)) return { ok: false, error: 'reviewDate must be YYYY-MM-DD' };
    if (b.kind === 'week' && !isSunday(b.reviewDate)) return { ok: false, error: 'a week review is keyed by its Sunday' };
    reviewDate = b.reviewDate;
  }
  const question = typeof b.question === 'string' ? b.question.trim() : '';
  if (!question || question.length > QUESTION_MAX) return { ok: false, error: `question must be 1-${QUESTION_MAX} characters` };
  let options: string[] | null = null;
  if (b.options != null) {
    if (!Array.isArray(b.options) || b.options.some((o) => typeof o !== 'string')) return { ok: false, error: 'options must be a list of text' };
    options = (b.options as string[]).map((o) => o.trim()).filter(Boolean);
    if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) return { ok: false, error: `a choice needs ${MIN_OPTIONS}-${MAX_OPTIONS} options` };
    if (options.some((o) => o.length > OPTION_MAX)) return { ok: false, error: `an option is longer than ${OPTION_MAX}` };
    if (new Set(options).size !== options.length) return { ok: false, error: 'options repeat' };
  }
  return { ok: true, value: { kind: b.kind, reviewDate, question, options } };
}

/** Answers to admin questions: option index for a choice, text for a free-text one. Unanswered = absent. */
export type ExtraAnswers = Record<string, number | string>;

export function parseAnswers(raw: unknown, questions: ReviewQuestion[]): { ok: true; value: ExtraAnswers } | { ok: false; error: string } {
  if (raw == null) return { ok: true, value: {} };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'answers must be an object' };
  const byId = new Map(questions.map((q) => [q.id, q]));
  const out: ExtraAnswers = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    const q = byId.get(id);
    if (!q) return { ok: false, error: `no such question on this review: ${id}` };
    if (q.options) {
      if (!Number.isInteger(v) || (v as number) < 0 || (v as number) >= q.options.length) return { ok: false, error: `answer to ${id} must be an option` };
      out[id] = v as number;
    } else {
      if (v == null || v === '') continue;
      if (typeof v !== 'string') return { ok: false, error: `answer to ${id} must be text` };
      const text = v.trim();
      if (text.length > TEXT_ANSWER_MAX) return { ok: false, error: `answer to ${id} is longer than ${TEXT_ANSWER_MAX}` };
      if (text) out[id] = text;
    }
  }
  return { ok: true, value: out };
}

// ── The review itself ───────────────────────────────────────────────────

export interface ReviewInput {
  rpe: number;
  /** undefined = not sent: an update keeps the stored note. null = cleared. */
  comment: string | null | undefined;
  /** undefined = not sent: an update keeps the stored choice; a new review is named. */
  anonymous: boolean | undefined;
  answers: unknown;
}

const BODY_KEYS = new Set(['kind', 'date', 'rpe', 'comment', 'anonymous', 'answers']);

function isDate(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));
}

/**
 * The POST body, checked. Unknown keys are refused so a client can't think it sent something that
 * was dropped. `answers` is checked against the review's questions by parseAnswers.
 */
export function parseReview(body: unknown): { ok: true; kind: ReviewKind; date: string; value: ReviewInput } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'body must be an object' };
  const b = body as Record<string, unknown>;
  const extra = Object.keys(b).find((k) => !BODY_KEYS.has(k));
  if (extra) return { ok: false, error: `unknown field: ${extra}` };
  const kind: ReviewKind = b.kind == null ? 'session' : (b.kind as ReviewKind);
  if (!isReviewKind(kind)) return { ok: false, error: 'kind must be session or week' };
  const date = typeof b.date === 'string' ? b.date : '';
  if (!isDate(date)) return { ok: false, error: 'date must be YYYY-MM-DD' };
  if (kind === 'week' && !isSunday(date)) return { ok: false, error: 'a week review is keyed by its Sunday' };
  if (!Number.isInteger(b.rpe) || !(RPE_VALUES as readonly number[]).includes(b.rpe as number)) return { ok: false, error: 'rpe must be 1-10' };
  if (b.comment != null && typeof b.comment !== 'string') return { ok: false, error: 'comment must be text' };
  const comment = typeof b.comment === 'string' ? b.comment.trim() : '';
  if (comment.length > COMMENT_MAX) return { ok: false, error: `comment is longer than ${COMMENT_MAX}` };
  if (b.anonymous != null && typeof b.anonymous !== 'boolean') return { ok: false, error: 'anonymous must be true or false' };
  return {
    ok: true,
    kind,
    date,
    value: {
      rpe: b.rpe as number,
      comment: b.comment === undefined ? undefined : comment || null,
      anonymous: b.anonymous == null ? undefined : b.anonymous === true,
      answers: b.answers,
    },
  };
}

export interface StoredReview {
  athlete_id: string;
  kind: ReviewKind;
  review_date: string;
  rpe: number;
  comment: string | null;
  answers: ExtraAnswers | null;
  anonymous: boolean;
  created_at: string;
  updated_at: string | null;
}

/** One answer as staff see it. An anonymous one carries no id, no name and no time — not even to the owner. */
export interface StaffReview {
  name: string | null;
  athleteId: string | null;
  rpe: number;
  comment: string | null;
  answers: ExtraAnswers;
  /** When it was last saved; null for an anonymous answer. */
  at: string | null;
}

export interface QuestionResult extends ReviewQuestion {
  /** Per option, how many chose it (choice questions); null for free text. */
  counts: number[] | null;
  /** The free-text answers with no name (free text only): the named answers' first, as the list orders them. */
  texts: string[];
}

export interface ReviewSummary {
  kind: ReviewKind;
  /** The session date, or the week's Sunday. */
  date: string;
  /** The week's Saturday; null for a session. */
  endDate: string | null;
  workout: string | null;
  /** How many could answer (null when it could not be worked out). */
  participants: number | null;
  /** Answers staff can read: anonymous ones count only once there are ANONYMOUS_MIN of them. */
  answered: number;
  /** Means, one decimal; null with no answer. */
  averageRpe: number | null;
  /** How many chose each RPE, index 0 = RPE 1. */
  rpeCounts: number[];
  questions: QuestionResult[];
  reviews: StaffReview[];
}

export function toStaffReview(r: StoredReview, names: Map<string, string>): StaffReview {
  const named = !r.anonymous;
  return {
    name: named ? names.get(r.athlete_id) ?? null : null,
    athleteId: named ? r.athlete_id : null,
    rpe: r.rpe,
    comment: r.comment,
    answers: r.answers ?? {},
    at: named ? r.updated_at ?? r.created_at : null,
  };
}

const mean = (xs: number[]) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : null);

/**
 * The answers staff may read of one review: every named one, and the anonymous ones only once there
 * are ANONYMOUS_MIN of them. Everything staff see of a review (list, counts, which questions were
 * answered) is built from this and nothing else.
 */
export function staffVisible(rows: StoredReview[]): StoredReview[] {
  const anonymous = rows.filter((r) => r.anonymous);
  return [...rows.filter((r) => !r.anonymous), ...(anonymous.length >= ANONYMOUS_MIN ? anonymous : [])];
}

export function summarize(
  kind: ReviewKind, date: string, workout: string | null, participants: number | null,
  rows: StoredReview[], names: Map<string, string>, questions: ReviewQuestion[] = [],
): ReviewSummary {
  // Fewer than ANONYMOUS_MIN without a name: none of them reaches staff, in any figure.
  const shown = staffVisible(rows);
  const rpeCounts = RPE_VALUES.map(() => 0);
  for (const r of shown) if (r.rpe >= 1 && r.rpe <= 10) rpeCounts[r.rpe - 1] += 1;
  const staff = shown.map((r) => toStaffReview(r, names));
  const reviews = [
    // Named: comments first, then the newest; the words are what a coach reads.
    ...staff.filter((r) => r.athleteId != null)
      .sort((a, b) => Number(!!b.comment) - Number(!!a.comment) || (b.at ?? '').localeCompare(a.at ?? '')),
    // Without a name: after them, ordered by what they say, never by when they came.
    ...staff.filter((r) => r.athleteId == null)
      .sort((a, b) => Number(!!b.comment) - Number(!!a.comment) || a.rpe - b.rpe
        || (a.comment ?? '').localeCompare(b.comment ?? '') || JSON.stringify(a.answers).localeCompare(JSON.stringify(b.answers))),
  ];
  const results: QuestionResult[] = questions.map((q) => {
    const given = reviews.map((r) => r.answers[q.id]).filter((v) => v !== undefined);
    return {
      ...q,
      counts: q.options ? q.options.map((_, i) => given.filter((v) => v === i).length) : null,
      texts: q.options ? [] : given.filter((v): v is string => typeof v === 'string'),
    };
  });
  return {
    kind,
    date,
    endDate: kind === 'week' ? weekEnd(date) : null,
    workout,
    participants,
    answered: shown.length,
    averageRpe: mean(shown.map((r) => r.rpe)),
    rpeCounts,
    questions: results,
    reviews,
  };
}

// ── The watch's RPE, offered as the starting answer (Ori 17.12) ─────────────

/** A run as the prefill reads it: `perceived_rpe` is Garmin's on-watch Self Evaluation, 0-10 (migration 026). */
export interface RpeRun { start_time: string; activity_type: string | null; distance: number | null; duration: number | null; perceived_rpe: number | null }

const toRpe = (x: number): number | null => {
  // A raw Garmin value (10-100) that skipped the sync's division, as feelPrefillOf reads it.
  const n = Math.round(x > 10 ? x / 10 : x);
  return n >= 1 && n <= 10 ? n : null;
};

/**
 * What the watch says the effort was, to start the answer from; the runner can change it. A session:
 * the longest run that morning (before 14:00 on the date) the athlete rated on the watch. A week: the
 * runs of that plan week the athlete rated, weighted by their duration. Null when the watch has nothing.
 * `isRun` is the club's own run test (academy/load isRunType).
 */
export function garminRpe(kind: ReviewKind, date: string, runs: RpeRun[], isRun: (t: string | null) => boolean): number | null {
  const rated = runs.filter((r) => isRun(r.activity_type) && r.perceived_rpe != null && r.perceived_rpe > 0);
  if (kind === 'session') {
    const morning = rated.filter((r) => r.start_time.slice(0, 10) === date && r.start_time.slice(11, 16) < '14:00');
    if (!morning.length) return null;
    const longest = morning.reduce((a, b) => ((b.distance ?? 0) > (a.distance ?? 0) ? b : a));
    return toRpe(longest.perceived_rpe as number);
  }
  const end = addDaysToDateStr(date, 7);
  const week = rated.filter((r) => r.start_time.slice(0, 10) >= date && r.start_time.slice(0, 10) < end);
  if (!week.length) return null;
  const weight = (r: RpeRun) => Math.max(1, r.duration ?? 0);
  // Each run on the 1-10 scale first: a raw watch value beside a converted one must not be averaged as is.
  const scaled = (r: RpeRun) => { const x = r.perceived_rpe as number; return x > 10 ? x / 10 : x; };
  const total = week.reduce((s, r) => s + weight(r), 0);
  return toRpe(week.reduce((s, r) => s + scaled(r) * weight(r), 0) / total);
}

/** The push ledger tag: one prompt per athlete per review. */
export const ledgerTag = (kind: ReviewKind, date: string, athleteId: string) =>
  `${kind === 'week' ? 'weekReview' : 'sessionReview'}:${date}:${athleteId}`;
export const reviewUrl = (kind: ReviewKind, date: string) =>
  `/dashboard/session-review?${kind === 'week' ? 'kind=week&' : ''}date=${date}`;
