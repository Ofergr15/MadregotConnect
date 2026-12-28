// The session review — reads, the save and the pushes. Pure rules in ./model.ts.

import type { createServerClient } from '@/lib/supabase/server';
import { loadQualityWorkout } from '@/lib/quality-session/server';
import type { QualityWorkout } from '@/lib/quality-session/model';
import { presenceBetween, sessionsBetween } from '@/lib/attendance/real-server';
import { isTeamDay } from '@/lib/attendance/together';
import { isRunType } from '@/lib/academy/load';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { ledgerId } from '@/lib/feedback/pain-alert-ledger';
import { enablementRows, readEnablementRows } from '@/lib/features/server';
import { resolveFeature, type AthleteFacts } from '@/lib/features/flags';
import { notifyAthlete } from '@/lib/push';
import { sessionReviewPromptCopy, weekReviewPromptCopy } from '@/lib/notifications/copy';
import { addDaysToDateStr, israelNow, israelToday } from '@/lib/utils';
import {
  FEATURE_KEY, PROMPT_KIND, PUSH_FROM_MIN, PUSH_UNTIL_MIN, QUESTIONS_TABLE, TABLE, WEEK_PROMPT_KIND,
  WEEK_PUSH_FROM_MIN, WEEK_PUSH_UNTIL_MIN, isReviewSession, isSaturday, isSunday, ledgerTag, participantIds,
  garminRpe, questionsFor, reviewUrl, staffVisible, summarize, weekStartingBefore,
  type AttendanceSignals, type RpeRun, type ExtraAnswers, type ReviewKind, type ReviewQuestion, type ReviewSummary,
  type StoredQuestion, type StoredReview,
} from './model';

type Db = ReturnType<typeof createServerClient>;

const LEDGER_KIND: Record<ReviewKind, string> = { session: 'session_review_ledger', week: 'week_review_ledger' };
/** Coaches lead the session and write the week; their own rating of it is not what the review is for. */
const NOT_ASKED_ROLES = new Set(['coach', 'academy_coach']);
const COLUMNS = 'athlete_id, kind, review_date, rpe, comment, answers, anonymous, created_at, updated_at';
const QUESTION_COLUMNS = 'id, kind, review_date, question, options, active, created_at';

/** What a review is about: a session (date + workout), or a plan week (its Sunday). */
export interface ReviewTarget { kind: ReviewKind; date: string; workout: QualityWorkout | null; reviewable: boolean }

export async function sessionOn(db: Db, date: string): Promise<ReviewTarget> {
  if (!isTeamDay(date)) return { kind: 'session', date, workout: null, reviewable: false };
  // The published week only: a draft is nobody's session yet (as the 07:30 quality push reads it).
  const workout = await loadQualityWorkout(db, date, { published: true });
  return { kind: 'session', date, workout, reviewable: isReviewSession(date, workout) };
}

export async function targetOn(db: Db, kind: ReviewKind, date: string): Promise<ReviewTarget> {
  if (kind === 'session') return sessionOn(db, date);
  return { kind: 'week', date, workout: null, reviewable: isSunday(date) };
}

export interface Participants {
  ids: Set<string>;
  /** Per participant, what the feature switch needs to resolve for them. */
  facts: Map<string, AthleteFacts>;
  names: Map<string, string>;
}

/** Keeps the candidates who are active, approved members and not coaches. */
async function membersAmong(db: Db, candidates: string[]): Promise<Participants> {
  const out: Participants = { ids: new Set(), facts: new Map(), names: new Map() };
  if (!candidates.length) return out;
  const { data, error } = await db.from('athletes')
    .select('id, name, status, approved, group_id, role, extra_roles, is_academy').in('id', candidates);
  if (error) throw error;
  for (const a of (data || []) as Array<{
    id: string; name: string | null; status: string | null; approved: boolean | null; group_id: string | null;
    role: string | null; extra_roles: string[] | null; is_academy: boolean | null;
  }>) {
    if (a.status !== 'active' || a.approved === false || NOT_ASKED_ROLES.has(a.role || '')) continue;
    out.ids.add(a.id);
    out.names.set(a.id, (a.name || '').trim());
    out.facts.set(a.id, { id: a.id, groupId: a.group_id, role: a.role, extraRoles: a.extra_roles ?? [], isAcademy: !!a.is_academy });
  }
  return out;
}

/**
 * Who took part in the date's morning session (model.ts participantIds). A missing presence or
 * check-in table is read as "no marks" — the GPS still answers.
 */
/** presenceBetween answers null for a failed read and for a missing table alike; only the first is an error. */
async function presenceTableMissing(db: Db): Promise<boolean> {
  const { error } = await db.from('practice_presence').select('athlete_id').limit(1);
  return !!error && isMissingTable(error);
}

export async function participantsOn(db: Db, date: string, today = israelToday(), strict = false): Promise<Participants> {
  const [days, presence, checkins] = await Promise.all([
    sessionsBetween(db, date, date, today),
    presenceBetween(db, date, date),
    db.from('practice_checkins').select('athlete_id').eq('session_date', date),
  ]);
  // A push can't be taken back, and a missed one is asked again next tick: an unread signal must not
  // read as "nobody". Coach marks, the morning's runs, the check-ins (a missing table is none).
  if (strict && presence == null && !(await presenceTableMissing(db))) throw new Error('coach marks could not be read');
  if (strict && days.find((d) => d.date === date)?.runsMissing) throw new Error("the morning's runs could not be read");
  if (strict && checkins.error && !isMissingTable(checkins.error)) throw new Error('check-ins could not be read');
  const signals: AttendanceSignals = {
    coach: new Map(Object.entries(presence?.[date] ?? {}).map(([id, m]) => [id, m.present])),
    together: new Set(days.find((d) => d.date === date)?.came ?? []),
    checkedIn: new Set(checkins.error ? [] : ((checkins.data || []) as Array<{ athlete_id: string }>).map((r) => r.athlete_id)),
  };
  return membersAmong(db, [...participantIds(signals)]);
}

/**
 * Who ran in the plan week (Sun–Sat) starting `weekStart` — at least one run. `start_time` holds the
 * athlete's wall clock in a UTC-shaped column (CLAUDE.md), so the bounds are the bare dates.
 */
export async function weekRunners(db: Db, weekStart: string): Promise<Participants> {
  const rows = await fetchAllRows<{ athlete_id: string; activity_type: string | null }>((from, to) => db
    .from('athlete_activities')
    .select('athlete_id, activity_type')
    .gte('start_time', `${weekStart}T00:00:00`)
    .lt('start_time', `${addDaysToDateStr(weekStart, 7)}T00:00:00`)
    .order('id')
    .range(from, to));
  return membersAmong(db, [...new Set(rows.filter((r) => isRunType(r.activity_type)).map((r) => r.athlete_id))]);
}

/** `strict`: a signal that could not be read throws (the push stops, a route answers 500 to try again) instead of reading as nobody. */
export function whoCanReview(db: Db, kind: ReviewKind, date: string, today = israelToday(), strict = false): Promise<Participants> {
  return kind === 'week' ? weekRunners(db, date) : participantsOn(db, date, today, strict);
}

export async function myReview(db: Db, athleteId: string, kind: ReviewKind, date: string): Promise<StoredReview | null> {
  const { data, error } = await db.from(TABLE).select(COLUMNS)
    .eq('athlete_id', athleteId).eq('kind', kind).eq('review_date', date).maybeSingle();
  if (error) throw error;
  return (data as StoredReview | null) ?? null;
}

/**
 * The caller's own watch RPE for the review (model.ts garminRpe), to start the answer from. Fails soft:
 * a failed read (or migration 026 missing) just means no prefill.
 */
export async function myGarminRpe(db: Db, athleteId: string, kind: ReviewKind, date: string): Promise<number | null> {
  const end = addDaysToDateStr(date, kind === 'week' ? 7 : 1);
  const { data, error } = await db.from('athlete_activities')
    .select('start_time, activity_type, distance, duration, perceived_rpe')
    .eq('athlete_id', athleteId)
    .gte('start_time', `${date}T00:00:00`)
    .lt('start_time', `${end}T00:00:00`)
    .not('perceived_rpe', 'is', null)
    .limit(50);
  if (error) return null;
  return garminRpe(kind, date, (data || []) as RpeRun[], isRunType);
}

export interface SaveInput { rpe: number; comment: string | null; anonymous: boolean; answers: ExtraAnswers }

export async function saveReview(db: Db, athleteId: string, kind: ReviewKind, date: string, v: SaveInput): Promise<StoredReview> {
  const { data, error } = await db.from(TABLE).upsert({
    athlete_id: athleteId, kind, review_date: date, rpe: v.rpe,
    comment: v.comment, answers: v.answers, anonymous: v.anonymous, updated_at: new Date().toISOString(),
  }, { onConflict: 'athlete_id,kind,review_date' }).select(COLUMNS).single();
  if (error) throw error;
  return data as StoredReview;
}

// ── Admin questions ─────────────────────────────────────────────────────

/** Every question of a kind (active or not). A missing table reads as none. */
export async function allQuestions(db: Db, kind?: ReviewKind): Promise<StoredQuestion[]> {
  let q = db.from(QUESTIONS_TABLE).select(QUESTION_COLUMNS);
  if (kind) q = q.eq('kind', kind);
  const { data, error } = await q.order('created_at', { ascending: true });
  if (error && isMissingTable(error)) return [];
  if (error) throw error;
  return (data || []) as StoredQuestion[];
}

export async function activeQuestionsFor(db: Db, kind: ReviewKind, date: string): Promise<ReviewQuestion[]> {
  return questionsFor(kind, date, await allQuestions(db, kind));
}

export async function addQuestion(
  db: Db, by: string | null, v: { kind: ReviewKind; reviewDate: string | null; question: string; options: string[] | null },
): Promise<StoredQuestion> {
  const { data, error } = await db.from(QUESTIONS_TABLE).insert({
    kind: v.kind, review_date: v.reviewDate, question: v.question, options: v.options, active: true, created_by: by,
  }).select(QUESTION_COLUMNS).single();
  if (error) throw error;
  return data as StoredQuestion;
}

/** Takes a question down. Answers already given stay, and still show on the reviews that had it. */
export async function retireQuestion(db: Db, id: string): Promise<boolean> {
  const { data, error } = await db.from(QUESTIONS_TABLE).update({ active: false }).eq('id', id).select('id');
  if (error) throw error;
  return (data || []).length > 0;
}

// ── Staff summary ───────────────────────────────────────────────────────

/**
 * Staff: every review from `from` to `to` that has opened by `today`, newest first, sessions and
 * weeks, with their answers. A review with no answer is listed too (answered 0), so a silent
 * morning shows as silent rather than missing.
 */
export async function summariesBetween(db: Db, from: string, to: string, today = israelToday()): Promise<{ sessions: ReviewSummary[]; weeks: ReviewSummary[] }> {
  const last = to > today ? today : to;
  const sessionDates: string[] = [];
  const weekDates: string[] = [];
  for (let d = last; d >= from; d = addDaysToDateStr(d, -1)) {
    if (isTeamDay(d)) sessionDates.push(d);
    if (isSaturday(d)) weekDates.push(weekStartingBefore(d));
  }
  const sessions = (await Promise.all(sessionDates.map((d) => sessionOn(db, d)))).filter((s) => s.reviewable);
  if (!sessions.length && !weekDates.length) return { sessions: [], weeks: [] };

  const earliest = [...sessions.map((s) => s.date), ...weekDates].sort()[0];
  const [rows, questions, flags] = await Promise.all([
    // Paged: Supabase cuts a select at 1000 rows and reports it as success.
    fetchAllRows<StoredReview>((a, b) => db.from(TABLE).select(COLUMNS)
      .gte('review_date', earliest).lte('review_date', last).order('id').range(a, b)),
    allQuestions(db),
    readEnablementRows([FEATURE_KEY], db),
  ]);
  // A failed switch read leaves "asked" unknown rather than 0.
  const flagRows = flags.failed ? null : (flags.rows ?? []);
  const reviewers = [...new Set(rows.filter((r) => !r.anonymous).map((r) => r.athlete_id))];
  const names = new Map<string, string>();
  if (reviewers.length) {
    const { data: ath, error: nameErr } = await db.from('athletes').select('id, name').in('id', reviewers);
    // Missing names would read as answers sent without a name.
    if (nameErr) throw nameErr;
    for (const a of (ath || []) as Array<{ id: string; name: string | null }>) names.set(a.id, (a.name || '').trim());
  }
  const one = async (kind: ReviewKind, date: string, workout: string | null) => {
    const mine = rows.filter((r) => r.kind === kind && String(r.review_date).slice(0, 10) === date);
    // Only what staff may read decides which retired questions still show: a hidden answer must not.
    const answered = new Set(staffVisible(mine).flatMap((r) => Object.keys(r.answers ?? {})));
    // Those the review reaches: with the switch on for them, as the push and the form go.
    const count = await whoCanReview(db, kind, date, today, true)
      .then((p) => (flagRows ? [...p.ids].filter((id) => { const f = p.facts.get(id); return !!f && resolveFeature(FEATURE_KEY, flagRows, f).enabled; }).length : null), () => null);
    return summarize(kind, date, workout, count, mine, names, questionsFor(kind, date, questions, answered));
  };
  return {
    sessions: await Promise.all(sessions.map((s) => one('session', s.date, s.workout?.name || null))),
    weeks: await Promise.all(weekDates.map((d) => one('week', d, null))),
  };
}

// ── Pushes (cron/tick) ──────────────────────────────────────────────────

export interface PushRun { kind: ReviewKind | null; date: string | null; participants: number; sent: number; skipped?: string }

/**
 * The cron stage (api/cron/tick), every tick:
 * - 10:00–14:00 Israel on a reviewable Tuesday / Friday morning: the session review, to each runner
 *   who took part. Runs every tick so a run that syncs at 11:30 still gets asked.
 * - 18:00–21:00 Israel on Saturday: the week review, to each runner who ran that week.
 * Once per runner (ledger), only with the switch on for them, never after they answered.
 */
export async function runSessionReviewPushes(db: Db, now = new Date()): Promise<PushRun> {
  const { hour, minute } = israelNow(now);
  const mins = hour * 60 + minute;
  const today = israelToday(now);
  let kind: ReviewKind;
  if (isTeamDay(today) && mins >= PUSH_FROM_MIN && mins < PUSH_UNTIL_MIN) kind = 'session';
  else if (isSaturday(today) && mins >= WEEK_PUSH_FROM_MIN && mins < WEEK_PUSH_UNTIL_MIN) kind = 'week';
  else return { kind: null, date: null, participants: 0, sent: 0, skipped: 'not now' };

  const rows = await enablementRows(FEATURE_KEY, db);
  // No row switches it on for anyone: one cheap read and out, which is every tick while it is off.
  if (!rows || !rows.some((r) => r.feature === FEATURE_KEY && r.enabled)) return { kind, date: today, participants: 0, sent: 0, skipped: 'off' };

  const date = kind === 'week' ? weekStartingBefore(today) : today;
  const target = await targetOn(db, kind, date);
  if (!target.reviewable) return { kind, date, participants: 0, sent: 0, skipped: 'no session' };

  const people = await whoCanReview(db, kind, date, today, true);
  const prefix = `#ledger:${ledgerTag(kind, date, '')}`;
  const [{ data: ledger, error: ledgerErr }, { data: answered, error: answeredErr }] = await Promise.all([
    db.from('scheduled_notifications').select('url').eq('kind', LEDGER_KIND[kind]).like('url', `${prefix}%`),
    db.from(TABLE).select('athlete_id').eq('kind', kind).eq('review_date', date),
  ]);
  // Not read is not "nobody was asked": stop here and let the next tick try again.
  if (ledgerErr) throw ledgerErr;
  if (answeredErr) throw answeredErr;
  const asked = new Set(((ledger || []) as Array<{ url: string }>).map((r) => r.url));
  const done = new Set(((answered || []) as Array<{ athlete_id: string }>).map((r) => r.athlete_id));

  let sent = 0;
  for (const id of people.ids) {
    const tag = ledgerTag(kind, date, id);
    if (asked.has(`#ledger:${tag}`) || done.has(id)) continue;
    const facts = people.facts.get(id);
    if (!facts || !resolveFeature(FEATURE_KEY, rows, facts).enabled) continue;
    try {
      // The ledger first: a push that fails after it is lost, one that goes out twice is worse.
      // An id from the tag, so two ticks running side by side cannot both claim the same runner.
      const { error } = await db.from('scheduled_notifications').insert({
        id: ledgerId(`review:${tag}`), kind: LEDGER_KIND[kind], title_he: 'ledger', body_he: tag,
        audience_type: 'athlete', audience_id: id,
        schedule_type: 'now', status: 'sent', last_sent_at: now.toISOString(), sent_count: 1,
        url: `#ledger:${tag}`,
      });
      if (error) continue;
      const result = await notifyAthlete({
        athleteId: id,
        kind: kind === 'week' ? WEEK_PROMPT_KIND : PROMPT_KIND,
        category: 'workouts',
        copy: (locale) => kind === 'week'
          ? weekReviewPromptCopy(locale)
          : sessionReviewPromptCopy(locale, { workout: target.workout?.name ?? null }),
        url: reviewUrl(kind, date),
        tag: `${kind}-review-${date}`,
      });
      if (!result?.lost) sent += 1;
    } catch (err) {
      console.error('[session-review] push failed for one athlete:', err);
    }
  }
  return { kind, date, participants: people.ids.size, sent };
}

