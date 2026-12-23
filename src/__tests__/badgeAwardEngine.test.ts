import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { israelToday } from '@/lib/utils';

/**
 * checkAndAwardBadges end to end on an in-memory database (round 6, task 169 —
 * coverage of lib/badges/award-engine.ts). Every rule type, the "already earned"
 * skip, the quiet catch-up, the concurrent-award race and the degraded paths.
 */
const pushes: Array<{ athleteId: string; tag: string }> = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: { athleteId: string; tag: string }) => { pushes.push(o); } }));
vi.mock('@/lib/prs/exclusions-store', async (orig) => ({ ...(await orig() as object), readPrExclusions: async () => undefined }));
vi.mock('@/lib/prs/attach-laps', () => ({ attachLapsForPrs: async (_db: unknown, _id: string, runs: unknown[]) => runs }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const engine = await import('@/lib/badges/award-engine');

const A = 'ath-1';
const OLD = '2025-01-01T00:00:00Z';

function fresh(opts: { withRaces?: boolean; withBadges?: boolean } = {}) {
  const schema: Record<string, string[]> = {
    athlete_badges: ['athlete_id', 'badge_id', 'context'],
    athlete_activities: ['id', 'athlete_id', 'activity_name', 'activity_type', 'start_time', 'distance', 'duration'],
    athletes: ['id', 'created_at', 'approved'],
    feed_items: ['type', 'author_athlete_id', 'occurred_at', 'payload'],
    app_settings: ['key', 'value'],
    workout_attendance: ['athlete_id', 'week_start_date', 'day_of_week', 'attending'],
  };
  if (opts.withBadges !== false) schema.badges = ['id', 'code', 'name_he', 'name_en', 'icon', 'icon_url', 'rule_type', 'rule_params', 'active'];
  if (opts.withRaces) schema.race_matches = ['athlete_id', 'activity_id', 'is_race', 'created_at'];
  db = createMemoryDb({ schema, unique: { athlete_badges: [['athlete_id', 'badge_id']] } });
  db.tables.athletes.push({ id: A, created_at: OLD, approved: true });
}

/** YYYY-MM-DD, `n` days before Israel's today. */
const daysAgo = (n: number) => {
  const d = new Date(`${israelToday()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

let n = 0;
const badge = (rule_type: string, rule_params: Record<string, unknown>, code = `b${++n}`) => {
  const row = { id: `id-${code}`, code, name_he: code, name_en: code, icon: '🏅', icon_url: null, rule_type, rule_params, active: true };
  db.tables.badges.push(row);
  return row;
};
const run = (day: string, km: number, paceSec = 300, type = 'running') => db.tables.athlete_activities.push({
  id: `act-${day}-${km}`, athlete_id: A, activity_name: 'Run', activity_type: type,
  start_time: `${day}T06:00:00+00:00`, distance: km * 1000, duration: Math.round(km * paceSec),
});

beforeEach(() => { pushes.length = 0; fresh(); });

describe('checkAndAwardBadges', () => {
  it('cumulative distance and duration: awarded at the threshold, not below', async () => {
    badge('cumulative_distance', { km: 20 }, 'km20');
    badge('cumulative_distance', { km: 100 }, 'km100');
    badge('cumulative_duration', { hours: 1 }, 'h1');
    run(daysAgo(1), 12); run(daysAgo(0), 10);
    const { awarded } = await engine.checkAndAwardBadges(A);
    expect(awarded.map((b) => b.code).sort()).toEqual(['h1', 'km20']);
    expect(db.tables.athlete_badges.find((r) => r.badge_id === 'id-km20')?.context).toEqual({ totalKm: 22 });
    // Two earned in one pass is news (≤ BURST_LIMIT): a feed post and a push each.
    expect(db.tables.feed_items).toHaveLength(2);
    expect(pushes.map((p) => p.tag).sort()).toEqual([`badge-h1-${A}`, `badge-km20-${A}`]);
  });

  it('never re-awards a badge already earned', async () => {
    const b = badge('cumulative_distance', { km: 5 }, 'km5');
    db.tables.athlete_badges.push({ athlete_id: A, badge_id: b.id, context: {} });
    run('2026-11-02', 12);
    expect((await engine.checkAndAwardBadges(A)).awarded).toEqual([]);
    expect(db.tables.athlete_badges).toHaveLength(1);
  });

  it('a pass earning more than BURST_LIMIT is a quiet catch-up: rows only, no posts or pushes', async () => {
    for (const km of [1, 2, 3]) badge('cumulative_distance', { km }, `k${km}`);
    run(daysAgo(0), 12);
    expect((await engine.checkAndAwardBadges(A)).awarded).toHaveLength(3);
    expect(db.tables.athlete_badges).toHaveLength(3);
    expect(db.tables.feed_items).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it('a new or unapproved member is quiet too', async () => {
    db.tables.athletes[0].approved = false;
    badge('cumulative_distance', { km: 1 }, 'k1');
    run('2026-11-02', 5);
    expect((await engine.checkAndAwardBadges(A)).awarded).toHaveLength(1);
    expect(pushes).toEqual([]);
  });

  it('pr_bucket: awards on a qualifying 5K, not for an unknown bucket', async () => {
    badge('pr_bucket', { bucket: '5k' }, 'first5k');
    badge('pr_bucket', { bucket: 'nope' }, 'bogus');
    run('2026-11-02', 5.02);
    const { awarded } = await engine.checkAndAwardBadges(A);
    expect(awarded.map((b) => b.code)).toEqual(['first5k']);
    expect(db.tables.athlete_badges[0].context).toMatchObject({ activityId: 'act-2026-11-02-5.02' });
  });

  it('streak_weeks counts run weeks only (strength and zero-distance rows do not extend it)', async () => {
    badge('streak_weeks', { weeks: 2 }, 'streak2');
    badge('streak_weeks', { weeks: 4 }, 'streak4');
    const now = new Date();
    for (let w = 0; w < 3; w++) {
      const d = new Date(now.getTime() - w * 7 * 86_400_000).toISOString().slice(0, 10);
      run(d, 6);
    }
    run(new Date(now.getTime() - 3 * 7 * 86_400_000).toISOString().slice(0, 10), 0, 300, 'strength_training');
    const { awarded } = await engine.checkAndAwardBadges(A);
    expect(awarded.map((b) => b.code)).toEqual(['streak2']);
  });

  it('race_count: awarded at the count; a missing race_matches table degrades to not earned', async () => {
    badge('race_count', { count: 2 }, 'races2');
    expect((await engine.checkAndAwardBadges(A)).awarded).toEqual([]);
    fresh({ withRaces: true });
    badge('race_count', { count: 2 }, 'races2');
    db.tables.race_matches.push(
      { athlete_id: A, activity_id: 'r1', is_race: true, created_at: '2026-01-01' },
      { athlete_id: A, activity_id: 'r2', is_race: true, created_at: '2026-02-01' },
      { athlete_id: A, activity_id: 'x', is_race: false, created_at: '2026-03-01' },
    );
    const { awarded } = await engine.checkAndAwardBadges(A);
    expect(awarded.map((b) => b.code)).toEqual(['races2']);
    expect(db.tables.athlete_badges[0].context).toEqual({ raceCount: 2, activityId: 'r2' });
  });

  it('attendance_perfect_month: every team day needs a yes AND a same-day run', async () => {
    badge('attendance_perfect_month', {}, 'perfect');
    const { firstDayStr, lastDayNum } = engine.previousCompletedMonthRange();
    const month = firstDayStr.slice(0, 7);
    db.tables.app_settings.push({ key: 'reminder_config', value: JSON.stringify({ teamDays: [2] }) });
    const { getPlanWeekStart } = await import('@/lib/utils');
    const tuesdays: string[] = [];
    for (let d = 1; d <= lastDayNum; d++) {
      const s = `${month}-${String(d).padStart(2, '0')}`;
      if (new Date(`${s}T12:00:00`).getDay() === 2) tuesdays.push(s);
    }
    for (const t of tuesdays) {
      db.tables.workout_attendance.push({ athlete_id: A, week_start_date: getPlanWeekStart(new Date(`${t}T12:00:00`)), day_of_week: 2, attending: true });
      run(t, 8);
    }
    // One Tuesday without the run → not perfect.
    db.tables.athlete_activities.pop();
    expect((await engine.checkAndAwardBadges(A, { ruleTypes: ['attendance_perfect_month'] })).awarded).toEqual([]);
    run(tuesdays[tuesdays.length - 1], 8);
    const { awarded } = await engine.checkAndAwardBadges(A, { ruleTypes: ['attendance_perfect_month'] });
    expect(awarded.map((b) => b.code)).toEqual(['perfect']);
    expect(db.tables.athlete_badges[0].context).toEqual({ month, teamDaysConfirmed: tuesdays.length });
  });

  it('attendance_perfect_month with no team days in config earns nothing', async () => {
    badge('attendance_perfect_month', {}, 'perfect');
    db.tables.app_settings.push({ key: 'reminder_config', value: JSON.stringify({ teamDays: [] }) });
    expect((await engine.checkAndAwardBadges(A)).awarded).toEqual([]);
  });

  it('a missing badges table, an inactive or unknown rule, and a bad threshold award nothing', async () => {
    fresh({ withBadges: false });
    expect(await engine.checkAndAwardBadges(A)).toEqual({ awarded: [] });
    fresh();
    badge('challenge_completed', {}, 'other');
    badge('cumulative_distance', { km: 'lots' }, 'bad');
    badge('cumulative_distance', { km: 1 }, 'off').active = false;
    run('2026-11-02', 10);
    expect((await engine.checkAndAwardBadges(A)).awarded).toEqual([]);
  });
});

const rowOf = (code: string) => db.tables.athlete_badges.find((r) => r.badge_id === `id-${code}`);

describe('history import: quiet', () => {
  it('writes the badge an old run earns, with no post and no push', async () => {
    badge('pr_bucket', { bucket: '10k' }, 'first10k');
    run('2025-03-01', 10.05);
    const { awarded } = await engine.checkAndAwardBadges(A, { quiet: true });
    expect(awarded.map((b) => b.code)).toEqual(['first10k']);
    expect(rowOf('first10k')).toBeTruthy();
    expect(db.tables.feed_items).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it("leaves a badge that needs today's run to the live sync, which posts it", async () => {
    badge('pr_bucket', { bucket: '10k' }, 'first10k');
    badge('cumulative_distance', { km: 100 }, 'km100');
    run('2025-03-01', 95);
    run(daysAgo(0), 10.05);
    // The history pass gets there first, reading the very same rows.
    expect((await engine.checkAndAwardBadges(A, { quiet: true })).awarded).toEqual([]);
    expect(db.tables.athlete_badges).toEqual([]);
    const { awarded } = await engine.checkAndAwardBadges(A);
    expect(awarded.map((b) => b.code).sort()).toEqual(['first10k', 'km100']);
    expect(db.tables.feed_items).toHaveLength(2);
    expect(pushes).toHaveLength(2);
  });

  it('a long streak is history; the week only a recent run completes is not', async () => {
    badge('streak_weeks', { weeks: 4 }, 'streak4');
    badge('streak_weeks', { weeks: 9 }, 'streak9');
    for (let w = 0; w < 9; w++) run(daysAgo(w * 7), 6);
    await engine.checkAndAwardBadges(A, { quiet: true });
    expect(db.tables.athlete_badges.map((r) => r.badge_id)).toEqual(['id-streak4']);
    expect(db.tables.feed_items).toEqual([]);
  });

  it('writes, quietly, a streak its own runs completed: no later pass may come before it ends', async () => {
    badge('streak_weeks', { weeks: 9 }, 'streak9');
    for (let w = 0; w < 9; w++) run(daysAgo(w * 7), 6);
    const imported = new Set([5, 6, 7, 8].map((w) => `act-${daysAgo(w * 7)}-6`));
    expect((await engine.checkAndAwardBadges(A, { quiet: true, importedIds: imported })).awarded).toHaveLength(1);
    expect(db.tables.feed_items).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it('leaves a streak that stood without the imported runs to the live sync, which posts it', async () => {
    badge('streak_weeks', { weeks: 9 }, 'streak9');
    for (let w = 0; w < 9; w++) run(daysAgo(w * 7), 6);
    run(daysAgo(400), 6);
    expect((await engine.checkAndAwardBadges(A, { quiet: true, importedIds: new Set([`act-${daysAgo(400)}-6`]) })).awarded).toEqual([]);
    await engine.checkAndAwardBadges(A);
    expect(pushes).toHaveLength(1);
  });

  it('does not write a streak the member no longer has', async () => {
    badge('streak_weeks', { weeks: 2 }, 'streak2');
    for (const w of [5, 6, 7]) run(daysAgo(w * 7), 6);
    expect((await engine.checkAndAwardBadges(A, { quiet: true })).awarded).toEqual([]);
  });
});

/**
 * One rule for every pass: a badge is news only when it needs a run from the last 3 days.
 * The case that matters: a member who joined long ago connects Garmin, and the first live
 * sync stores about 100 old runs, then asks here with no options at all.
 */
describe('news needs a recent run', () => {
  const quietly = () => { expect(db.tables.feed_items).toEqual([]); expect(pushes).toEqual([]); };
  const posted = (n: number) => { expect(db.tables.feed_items).toHaveLength(n); expect(pushes).toHaveLength(n); };

  it.each([
    ['distance', 'cumulative_distance', { km: 100 }],
    ['duration', 'cumulative_duration', { hours: 8 }],
    ['a record distance', 'pr_bucket', { bucket: '10k' }],
  ])('%s earned by old runs: the row, nothing else', async (_label, rule, params) => {
    badge(rule, params, 'b');
    for (let i = 0; i < 10; i++) run(daysAgo(20 + i), 10.05);
    run(daysAgo(0), 10.05);
    expect((await engine.checkAndAwardBadges(A)).awarded).toHaveLength(1);
    quietly();
  });

  it.each([
    ['distance', 'cumulative_distance', { km: 100 }],
    ['duration', 'cumulative_duration', { hours: 8 }],
  ])('%s that today\'s run completes is posted', async (_label, rule, params) => {
    badge(rule, params, 'b');
    run(daysAgo(30), 95);
    run(daysAgo(0), 10);
    await engine.checkAndAwardBadges(A);
    posted(1);
  });

  it('two badges in one pass are judged one by one', async () => {
    badge('cumulative_distance', { km: 50 }, 'km50');
    badge('cumulative_distance', { km: 100 }, 'km100');
    run(daysAgo(30), 95);
    run(daysAgo(0), 10);
    expect((await engine.checkAndAwardBadges(A)).awarded).toHaveLength(2);
    posted(1);
    expect(db.tables.feed_items[0].payload.badgeCode).toBe('km100');
  });

  it('old badges do not count toward the burst: the one real badge is still posted', async () => {
    for (const km of [10, 50]) badge('cumulative_distance', { km }, `km${km}`);
    badge('cumulative_distance', { km: 100 }, 'km100');
    run(daysAgo(30), 95);
    run(daysAgo(0), 10);
    expect((await engine.checkAndAwardBadges(A)).awarded).toHaveLength(3);
    posted(1);
    expect(db.tables.feed_items[0].payload.badgeCode).toBe('km100');
  });

  it('works the date cutoff out once, not once per run', async () => {
    badge('cumulative_distance', { km: 5 }, 'km5');
    const formatters = async (runs: number) => {
      for (let i = 0; i < runs; i++) run(daysAgo(30), 6);
      db.tables.athlete_badges.length = 0;
      const real = Intl.DateTimeFormat;
      let calls = 0;
      vi.stubGlobal('Intl', { ...Intl, DateTimeFormat: class extends real { constructor(...a: ConstructorParameters<typeof real>) { super(...a); calls++; } } });
      await engine.checkAndAwardBadges(A);
      vi.unstubAllGlobals();
      return calls;
    };
    const one = await formatters(1);
    expect(one).toBeGreaterThan(0);
    expect(await formatters(300)).toBe(one);
  });

  it('three days is recent, four is not', async () => {
    badge('cumulative_distance', { km: 5 }, 'km5');
    run(daysAgo(3), 6);
    await engine.checkAndAwardBadges(A);
    posted(1);
    fresh(); pushes.length = 0;
    badge('cumulative_distance', { km: 5 }, 'km5');
    run(daysAgo(4), 6);
    expect((await engine.checkAndAwardBadges(A)).awarded).toHaveLength(1);
    quietly();
  });

  it('streaks: long held is quiet, completed this week is posted', async () => {
    badge('streak_weeks', { weeks: 4 }, 'streak4');
    badge('streak_weeks', { weeks: 9 }, 'streak9');
    for (let w = 0; w < 9; w++) run(daysAgo(w * 7), 6);
    expect((await engine.checkAndAwardBadges(A)).awarded).toHaveLength(2);
    posted(1);
    expect(db.tables.feed_items[0].payload.badgeCode).toBe('streak9');
  });

  it('a new badge in the catalogue: quiet for whoever already had it', async () => {
    run(daysAgo(200), 60);
    badge('cumulative_distance', { km: 50 }, 'brandNew');
    expect((await engine.checkAndAwardBadges(A)).awarded).toHaveLength(1);
    quietly();
  });

  it('a run a routine sync brought in late is still news; without that mark it is not', async () => {
    badge('cumulative_distance', { km: 100 }, 'km100');
    run(daysAgo(30), 95);
    run(daysAgo(6), 10);
    const late = `act-${daysAgo(6)}-10`;
    await engine.checkAndAwardBadges(A, { newRunIds: new Set([late]) });
    posted(1);
  });

  it('reads the runs once', async () => {
    badge('cumulative_distance', { km: 5 }, 'km5');
    run(daysAgo(30), 6);
    await engine.checkAndAwardBadges(A);
    expect(db.log.filter((q) => q.table === 'athlete_activities')).toHaveLength(1);
  });
});

describe('races', () => {
  const race = (id: string, day: string) => {
    db.tables.athlete_activities.push({ id, athlete_id: A, activity_name: 'Race', activity_type: 'running', start_time: `${day}T06:00:00+00:00`, distance: 1000, duration: 300 });
    db.tables.race_matches.push({ athlete_id: A, activity_id: id, is_race: true, created_at: new Date().toISOString() });
  };
  beforeEach(() => fresh({ withRaces: true }));

  it('an old first race gets the badge and says nothing', async () => {
    badge('race_count', { count: 1 }, 'race1');
    race('r1', '2025-03-01');
    expect((await engine.checkAndAwardBadges(A)).awarded).toHaveLength(1);
    expect(db.tables.feed_items).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it.each([[5, 1], [14, 1], [15, 0]])('a race run %i days before it was matched: %i post', async (ago, posts) => {
    badge('race_count', { count: 1 }, 'race1');
    race('r1', daysAgo(ago));
    expect((await engine.checkAndAwardBadges(A)).awarded).toHaveLength(1);
    expect(db.tables.feed_items).toHaveLength(posts);
    expect(pushes).toHaveLength(posts);
  });

  it("yesterday's race that completes the count is posted", async () => {
    badge('race_count', { count: 2 }, 'race2');
    race('r1', '2025-03-01');
    race('r2', daysAgo(1));
    expect((await engine.checkAndAwardBadges(A)).awarded).toHaveLength(1);
    expect(db.tables.feed_items).toHaveLength(1);
    expect(pushes).toHaveLength(1);
  });
});

describe('a perfect month is news while the month has just ended', () => {
  const novemberDone = async () => {
    badge('attendance_perfect_month', {}, 'perfect');
    const { getPlanWeekStart } = await import('@/lib/utils');
    db.tables.app_settings.push({ key: 'reminder_config', value: JSON.stringify({ teamDays: [2] }) });
    for (const d of ['03', '10', '17', '24']) {
      const day = `2026-11-${d}`;
      db.tables.workout_attendance.push({ athlete_id: A, week_start_date: getPlanWeekStart(new Date(`${day}T12:00:00`)), day_of_week: 2, attending: true });
      run(day, 8);
    }
  };
  afterEach(() => { vi.useRealTimers(); });
  const at = (iso: string) => vi.useFakeTimers({ now: new Date(iso), toFake: ['Date'] });

  it('the cron on the 1st posts it, though its last run is a week old; an import before it leaves it alone', async () => {
    at('2026-12-01T06:00:00Z');
    await novemberDone();
    expect((await engine.checkAndAwardBadges(A, { quiet: true })).awarded).toEqual([]);
    expect((await engine.checkAndAwardBadges(A, { ruleTypes: ['attendance_perfect_month'] })).awarded).toHaveLength(1);
    expect(pushes).toHaveLength(1);
  });

  it('completed on the 20th by runs that only now arrived: quiet', async () => {
    at('2026-12-20T06:00:00Z');
    await novemberDone();
    expect((await engine.checkAndAwardBadges(A)).awarded).toHaveLength(1);
    expect(db.tables.feed_items).toEqual([]);
    expect(pushes).toEqual([]);
  });
});

describe('awardBadge', () => {
  it('a concurrent award (unique violation) returns false and posts nothing', async () => {
    const b = badge('cumulative_distance', { km: 1 }, 'k1') as unknown as Parameters<typeof engine.awardBadge>[2];
    expect(await engine.awardBadge(db.client, A, b, {})).toBe(true);
    expect(await engine.awardBadge(db.client, A, b, {})).toBe(false);
    expect(db.tables.feed_items).toHaveLength(1);
    expect(pushes).toHaveLength(1);
  });

  it('quiet writes the row only', async () => {
    const b = badge('cumulative_distance', { km: 1 }, 'k1') as unknown as Parameters<typeof engine.awardBadge>[2];
    expect(await engine.awardBadge(db.client, A, b, {}, { quiet: true })).toBe(true);
    expect(db.tables.feed_items).toEqual([]);
    expect(pushes).toEqual([]);
  });
});

describe('helpers', () => {
  it('previousCompletedMonthRange rolls over the year in Israel time', () => {
    expect(engine.previousCompletedMonthRange(new Date('2026-01-15T10:00:00Z'))).toEqual({
      firstDayStr: '2025-12-01', lastDayStr: '2025-12-31', nextMonthFirstStr: '2026-01-01', lastDayNum: 31,
    });
    // 22:30 UTC on 31 Mar is already 1 Apr in Israel → March is the completed month.
    expect(engine.previousCompletedMonthRange(new Date('2026-03-31T22:30:00Z')).firstDayStr).toBe('2026-03-01');
    expect(engine.previousCompletedMonthRange(new Date('2028-03-10T12:00:00Z')).lastDayNum).toBe(29);
  });

  it('joinedRecently / isCatchUp', () => {
    const now = new Date('2026-11-28T00:00:00Z');
    expect(engine.joinedRecently('2026-11-25T00:00:00Z', now)).toBe(true);
    expect(engine.joinedRecently('2026-11-01T00:00:00Z', now)).toBe(false);
    expect(engine.joinedRecently(null, now)).toBe(false);
    expect(engine.joinedRecently('garbage', now)).toBe(false);
    expect(engine.isCatchUp(engine.BURST_LIMIT, false)).toBe(false);
    expect(engine.isCatchUp(engine.BURST_LIMIT + 1, false)).toBe(true);
    expect(engine.isCatchUp(0, true)).toBe(true);
  });
});
