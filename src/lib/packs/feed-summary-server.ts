/**
 * The reads behind GET /api/packs/:id/feed-summary; the numbers and the privacy steps are in
 * ./feed-summary.ts, the contract in docs/contracts/feed-v5-pack.md.
 *
 * A fixed set of queries whatever the pack's size: only the id lists of the pack's runs are
 * split (200 a query). Runs are read once, without laps, for the whole trend; laps only for
 * the runs that are somebody's session.
 */
import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { assessWeek, type ActualActivity } from '@/lib/academy/adherence';
import { mainPaceOf } from '@/lib/academy/coach-tools';
import { laneWorkouts, type Lane } from '@/lib/academy/group-lane';
import { isRunType } from '@/lib/academy/load';
import { extractWorkouts, plannedForWeek } from '@/lib/academy/report';
import { withoutTwins } from '@/lib/academy/twins';
import { testAccountIds, visibilityFromIds } from '@/lib/athletes/test-accounts';
import { normalizeAvailability } from '@/lib/coach/attention';
import { idChunks, loadFeedPlanVerdicts, plannedFacts, type VerdictActivityRow } from '@/lib/feed/plan-verdicts';
import { readHiddenFields } from '@/lib/feed/project';
import { laneKeysLikeTheWatch, laneOfName } from '@/lib/groups/pack-history';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { hidesPace } from '@/lib/records/board';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { activityLocalDateStr, addDaysToDateStr, israelNow, israelToday, parseActivityInstant, planWeekStartOf, resolveGroup, shiftWeekStart } from '@/lib/utils';
import { youthAthleteIds } from '@/lib/youth/world';
import { weekDays, type DaySessionLite } from './pack-page';
import {
  PACK_SUMMARY_MIN, TREND_WEEKS, accuracyBlock, attendanceBlock, histogramBlock, mayReadPackSummary, none, some, trendBlock, volumeBlock,
  type AttendanceTally, type Contribution, type PackFeedSummary, type SummaryWorkout, type WeekScores,
} from './feed-summary';

type Db = ReturnType<typeof createServerClient>;
type Caller = Pick<VerifiedCaller, 'athleteId' | 'isStaff' | 'isSuperUser'>;

interface GroupRow { id: string; name: string | null; coach_id?: string | null; pace_profile?: { marathonGoal?: string | number | null } | null }
interface MemberRow {
  id: string; created_at: string | null; approved?: boolean | null; availability?: string | null;
  default_hidden_fields?: unknown; is_test_account?: boolean | null;
}

const OPTIONAL_COLUMNS = ['availability', 'default_hidden_fields', 'is_test_account'];

/** The pack's active rows. A column whose migration is not in yet is dropped; any other failure throws. */
async function readPackRows(db: Db, packId: string): Promise<MemberRow[]> {
  let optional = OPTIONAL_COLUMNS;
  for (;;) {
    const { data, error } = await db.from('athletes').select(['id', 'created_at', 'approved', ...optional].join(', '))
      .eq('coach_id', COACH_ID).eq('status', 'active').eq('group_id', packId);
    if (!error) return ((data || []) as unknown as MemberRow[]).filter((r) => r.approved !== false);
    const gone = optional.find((c) => isMissingColumn(error, c));
    if (!gone) throw error;
    optional = optional.filter((c) => c !== gone);
  }
}

export interface PackAccess {
  group: GroupRow;
  lane: Lane;
  /** Who is counted. */
  members: MemberRow[];
  /** The caller's own row in this pack (counted or not: a paused member still has their own accuracy). */
  self: MemberRow | null;
}

/**
 * Who is counted, and may this caller read it.
 *
 * Counted: active, approved, not paused, and of ONE world. The members' world is the pack
 * without its test accounts and youth, for staff too; a pack with nobody else in it (the App
 * Review demo group, a youth group) is that world's own, and only its people and staff reach it.
 * A failed youth read throws: a summary that may hold a minor is not served.
 */
export async function resolvePackAccess(db: Db, packId: string, caller: Caller): Promise<PackAccess | 'forbidden' | 'not_found'> {
  const [groupsRes, rows, testIds, youth] = await Promise.all([
    db.from('groups').select('id, name, coach_id, pace_profile'),
    readPackRows(db, packId),
    testAccountIds(db),
    youthAthleteIds(db),
  ]);
  if (groupsRes.error) throw groupsRes.error;
  if (youth.failed) throw new Error('youth read failed');

  const isStaff = caller.isStaff || caller.isSuperUser;
  const me = caller.athleteId;
  const self = (me && rows.find((r) => r.id === me)) || null;
  if (!mayReadPackSummary({ isStaff, inPack: !!self, isYouth: !!me && youth.ids.has(me) })) return 'forbidden';

  const isTest = (r: MemberRow) => r.is_test_account === true || testIds.has(r.id);
  const isYouth = (r: MemberRow) => youth.ids.has(r.id);
  const present = rows.filter((r) => normalizeAvailability(r.availability) !== 'paused');
  let world: MemberRow[];
  if (!isStaff && me && (testIds.has(me) || self?.is_test_account === true)) {
    const vis = await visibilityFromIds(db, { athleteId: me }, new Set([...testIds, me]));
    world = present.filter((r) => vis.sees(r.id) && !isYouth(r));
  } else {
    world = present.filter((r) => !isTest(r) && !isYouth(r));
    if (isStaff && !world.length) {
      const young = present.filter(isYouth);
      world = young.length ? young : present;
    }
  }
  const groups = (groupsRes.data || []) as GroupRow[];
  const group = groups.find((g) => g.id === packId);
  // For a member, a pack with nobody in their world is not there (nor is the demo group's existence).
  if (!group || (!isStaff && !self && !world.length)) return 'not_found';
  // The lane the graders and the watch use for this pack.
  const key = laneKeysLikeTheWatch(groups)[packId];
  return { group, lane: key ? (Number(key.slice(-1)) as Lane) : laneOfName(group.name), members: world, self };
}

interface RunRow extends VerdictActivityRow { source?: string | null }
interface Run extends ActualActivity { athleteId: string; clock: string; row: RunRow; private: boolean; paceHidden: boolean }

const RUN_COLUMNS = 'id, athlete_id, activity_type, start_time, distance, duration, moving_duration, average_pace, source';

/**
 * The runs of these people, `from` to `to`, with what each hid on the run. The flags are part
 * of the read: when they can't be read nothing made of the runs is served.
 */
async function readRuns(db: Db, ids: string[], from: string, to: string): Promise<Run[]> {
  if (!ids.length) return [];
  const rows = await fetchAllRows<RunRow>((a, b) => db.from('athlete_activities').select(RUN_COLUMNS)
    .in('athlete_id', ids).gte('start_time', `${from}T00:00:00Z`).lte('start_time', `${to}T23:59:59Z`)
    .order('id').range(a, b));
  const runs = withoutTwins(rows).filter((r) => isRunType(r.activity_type) && Number(r.distance) > 0);
  const flags = new Map<string, { private: boolean; paceHidden: boolean }>();
  const pages = await Promise.all(idChunks(runs.map((r) => r.id)).map((c) => db.from('feed_items')
    .select('activity_id, payload, visibility, deleted_at').in('activity_id', c)));
  for (const { data, error } of pages) {
    if (error) throw error;
    for (const f of (data || []) as Array<{ activity_id: string; payload: Record<string, unknown> | null; visibility?: string | null; deleted_at?: string | null }>) {
      const had = flags.get(f.activity_id);
      flags.set(f.activity_id, {
        private: !!had?.private || (f.visibility === 'private' && !f.deleted_at),
        paceHidden: !!had?.paceHidden || readHiddenFields(f.payload).has('pace'),
      });
    }
  }
  return runs.map((r) => ({
    id: r.id, athleteId: r.athlete_id, row: r,
    date: activityLocalDateStr(r.start_time), clock: parseActivityInstant(r.start_time).toISOString().slice(11, 16),
    distance: Number(r.distance) || 0, duration: Number(r.duration) || 0,
    movingDuration: r.moving_duration != null ? Number(r.moving_duration) : null,
    averagePace: r.average_pace != null ? Number(r.average_pace) : null,
    activityType: r.activity_type ?? undefined,
    private: !!flags.get(r.id)?.private, paceHidden: !!flags.get(r.id)?.paceHidden,
  }));
}

interface Plans { shared: Map<string, unknown>; own: Map<string, unknown> }

/** Published weeks only, newest row per week: the club's, and any member's own. */
async function readPlans(db: Db, ids: string[], weeks: string[]): Promise<Plans> {
  const [shared, own] = await Promise.all([
    db.from('weekly_plans').select('week_start_date, parsed_workouts, created_at').eq('coach_id', COACH_ID)
      .in('week_start_date', weeks).is('athlete_id', null).in('status', [...PLAN_STATUSES]).order('created_at', { ascending: false }),
    ids.length ? db.from('weekly_plans').select('athlete_id, week_start_date, parsed_workouts, created_at')
      .in('athlete_id', ids).in('week_start_date', weeks).in('status', [...PLAN_STATUSES]).order('created_at', { ascending: false })
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (shared.error) throw shared.error;
  if (own.error) throw own.error;
  const out: Plans = { shared: new Map(), own: new Map() };
  for (const p of (shared.data || []) as Array<{ week_start_date: string; parsed_workouts: unknown }>) {
    if (!out.shared.has(p.week_start_date)) out.shared.set(p.week_start_date, p.parsed_workouts);
  }
  for (const p of (own.data || []) as Array<{ athlete_id: string; week_start_date: string; parsed_workouts: unknown }>) {
    const k = `${p.athlete_id}|${p.week_start_date}`;
    if (!out.own.has(k)) out.own.set(k, p.parsed_workouts);
  }
  return out;
}

/** Each graded run's score, 0..100: the number on the run's own ring. */
async function readScores(db: Db, picked: Run[], all: Run[]): Promise<Map<string, number>> {
  if (!picked.length) return new Map();
  const pages = await Promise.all(idChunks(picked.map((r) => r.id)).map((c) => db.from('athlete_activities').select('id, laps').in('id', c)));
  const laps = new Map<string, unknown>();
  for (const { data, error } of pages) {
    if (error) throw error;
    for (const r of (data || []) as Array<{ id: string; laps: unknown }>) laps.set(r.id, r.laps);
  }
  const verdicts = await loadFeedPlanVerdicts(
    db, picked.map((r) => ({ ...r.row, laps: laps.get(r.id) ?? null })),
    // Graded as the server, not as the caller: only totals and the caller's own leave this file.
    { athleteId: null, isStaff: true },
    { siblings: all.map((r) => r.row as never), readOnly: true, strict: true },
  );
  const out = new Map<string, number>();
  for (const [id, v] of verdicts) if (v.score != null) out.set(id, v.score);
  return out;
}

const settled = async <T>(what: string, p: Promise<T>): Promise<T | null> => {
  try { return await p; } catch (err) {
    console.error(`[packs/feed-summary] ${what} not read:`, err);
    return null;
  }
};

const joinedOn = (m: MemberRow) => (m.created_at ? String(m.created_at).slice(0, 10) : '');

export async function loadPackFeedSummary(
  db: Db, access: PackAccess, opts: { week?: string | null; now?: Date } = {},
): Promise<PackFeedSummary> {
  const now = opts.now ?? new Date();
  const { group, lane, members, self } = access;
  const today = israelToday(now);
  const week = planWeekStartOf(opts.week || today);
  const weeks = Array.from({ length: TREND_WEEKS }, (_, i) => shiftWeekStart(week, i - (TREND_WEEKS - 1)));
  const lastWeek = weeks[TREND_WEEKS - 2];
  const daysOf = (w: string) => Array.from({ length: 7 }, (_, i) => addDaysToDateStr(w, i));
  const closed = (w: string) => daysOf(w).filter((d) => d < today);
  const people = [...members, ...(self && !members.some((m) => m.id === self.id) ? [self] : [])];
  const ids = people.map((m) => m.id);

  const [plans, runs, sessionsRes] = await Promise.all([
    settled('plans', readPlans(db, ids, weeks)),
    settled('runs', readRuns(db, ids, weeks[0], addDaysToDateStr(week, 6))),
    db.from('day_sessions').select('session_date, title, pack_paces, published_at').gte('session_date', week).lte('session_date', addDaysToDateStr(week, 6)),
  ]);
  const counted = new Set(members.map((m) => m.id));
  // A run marked "only me" is in no pack number: the pack would learn it exists.
  const packRuns = runs?.filter((r) => counted.has(r.athleteId) && !r.private) ?? null;
  const planReason = !plans ? 'not_read' as const : plans.shared.has(week) ? null : 'no_plan' as const;

  // ── The week, day by day ──
  const shared = plans?.shared.get(week);
  const ofLane = shared ? laneWorkouts(shared, lane) : [];
  const { rawByDate } = plannedForWeek(ofLane.length ? ofLane : extractWorkouts(shared, lane), week);
  type OneDay = DaySessionLite & { pack_paces?: unknown };
  // day_sessions is optional (migration 150): a read error = no one-day sessions.
  const oneDay = (sessionsRes.error ? [] : (sessionsRes.data || []) as OneDay[]).filter((s) => s.published_at);
  const titles = weekDays(week, [...rawByDate.values()], oneDay);
  const workoutOn = (date: string, i: number): SummaryWorkout | null => {
    const raw = rawByDate.get(date);
    const session = oneDay.find((s) => s.session_date === date);
    if (!raw && !session) return null;
    const paces = Array.isArray(session?.pack_paces) ? session.pack_paces : [];
    const facts = raw ? plannedFacts(raw) : { plannedKm: null, plannedType: null };
    const own = Number(paces[lane - 1]);
    return {
      title: titles[i].title, type: facts.plannedType, optional: !!raw?.optional, plannedKm: facts.plannedKm,
      paceSec: own > 0 ? Math.round(own) : raw && Array.isArray(raw.steps) ? mainPaceOf(raw) : null,
    };
  };
  const days = daysOf(week).map((date, i) => ({
    date, dayOfWeek: i,
    status: date < today ? 'past' as const : date === today ? 'today' as const : 'future' as const,
    workout: workoutOn(date, i),
    ran: date > today ? null : !packRuns ? none('not_read') : some({
      count: new Set(packRuns.filter((r) => r.date === date).map((r) => r.athleteId)).size,
      of: members.filter((m) => joinedOn(m) <= date).length,
    }),
  }));

  // ── Attendance: sessions done of sessions due, to this minute and to the same minute a week ago ──
  const { hour, minute } = israelNow(now);
  const clock = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const upTo = week === planWeekStartOf(today) ? today : addDaysToDateStr(week, 6);
  const attended = (w: string, until: string, at: string | null): AttendanceTally | null => {
    const plan = plans?.shared.get(w);
    if (!plan || !packRuns) return null;
    const { planned } = plannedForWeek(extractWorkouts(plan, lane), w);
    const t = { ran: 0, due: 0 };
    for (const m of members) {
      const due = planned.filter((p) => p.date <= until && p.date >= joinedOn(m));
      const acts = packRuns.filter((r) => r.athleteId === m.id && (r.date < until || (r.date === until && (!at || r.clock <= at))));
      const a = assessWeek(due, acts);
      t.ran += a.completedCount; t.due += a.plannedCount;
    }
    return t;
  };
  const attendance = !plans || !packRuns ? none('not_read')
    : attendanceBlock(attended(week, upTo, null), attended(lastWeek, addDaysToDateStr(upTo, -7), upTo === today ? clock : null));

  // ── Accuracy: the run that is each person's session, graded once ──
  const planFor = (id: string, w: string) => plans?.own.get(`${id}|${w}`) ?? plans?.shared.get(w);
  const paceShown = people.filter((m) => !hidesPace(m.default_hidden_fields));
  const picked: Run[] = [];
  if (plans && runs) {
    const enough = members.length >= PACK_SUMMARY_MIN;
    for (const m of paceShown) {
      if (!enough && m.id !== self?.id) continue;
      for (const w of weeks) {
        const plan = planFor(m.id, w);
        if (!plan) continue;
        const theirs = runs.filter((r) => r.athleteId === m.id && !r.paceHidden && r.date >= w && r.date <= addDaysToDateStr(w, 6));
        const { planned } = plannedForWeek(extractWorkouts(plan, lane), w);
        const done = assessWeek(planned.filter((p) => p.date >= joinedOn(m)), theirs).workouts;
        for (const d of done) if (d.actual) picked.push(theirs.find((r) => r.id === d.actual!.id)!);
      }
    }
  }
  const scores = plans && runs ? await settled('scores', readScores(db, picked, runs)) : null;
  const graded = picked.flatMap((r) => (scores?.has(r.id) ? [{ run: r, score: scores.get(r.id)! }] : []));
  const weekScores = (w: string): WeekScores & { weekStart: string } => ({
    weekStart: w, days: closed(w), hasPlan: !!plans?.shared.has(w),
    scores: graded.filter((g) => counted.has(g.run.athleteId) && !g.run.private && planWeekStartOf(g.run.date) === w)
      .map((g): Contribution<number> => ({ who: g.run.athleteId, date: g.run.date, value: g.score })),
  });
  const small = members.length < PACK_SUMMARY_MIN;
  const byWeek = weeks.map(weekScores);
  const [before, current] = byWeek.slice(-2);
  const accuracyGone = small ? none('too_few') : !scores ? none('not_read') : null;

  // ── The caller's own ──
  let mine: PackFeedSummary['mine'] = null;
  if (self) {
    const own = graded.filter((g) => g.run.athleteId === self.id && g.run.date >= week).map((g) => g.score);
    const hidOne = !!runs?.some((r) => r.athleteId === self.id && r.paceHidden && r.date >= week);
    if (hidesPace(self.default_hidden_fields)) mine = none('hidden');
    else if (!scores) mine = none('not_read');
    else if (own.length) mine = some({ pct: Math.round(own.reduce((s, x) => s + x, 0) / own.length), sessions: own.length });
    else mine = none(!planFor(self.id, week) ? 'no_plan' : hidOne ? 'hidden' : 'too_few');
  }

  const weekRuns = (w: string) => ({
    days: closed(w),
    runs: (packRuns ?? []).filter((r) => planWeekStartOf(r.date) === w).map((r) => ({ who: r.athleteId, date: r.date, value: r.distance })),
  });
  const index = resolveGroup(group.name ?? undefined).index;
  return {
    packId: group.id, name: group.name ?? '', packNumber: index >= 0 ? index + 1 : null,
    week, today, members: members.length, planReason, days, attendance,
    accuracy: accuracyGone ?? accuracyBlock(current, before),
    trend: accuracyGone ?? trendBlock(byWeek),
    volume: small ? none('too_few') : !packRuns ? none('not_read') : volumeBlock(weekRuns(week), weekRuns(lastWeek)),
    histogram: accuracyGone ?? histogramBlock(current),
    mine,
  };
}
