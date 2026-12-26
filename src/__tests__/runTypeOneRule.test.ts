import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isRunType, isRunRow, RUN_TYPES, RUNS_ONLY_OR, runsOnly } from '@/lib/activities/sport';
import { isRunActivity } from '@/lib/activities/kinds';
import { filterQualifyingRuns, isRunActivityType, PR_RUN_TYPES, measuredRuns } from '@/lib/prs/pr-buckets';
import { REPORT_RUN_TYPES, buildLast7Report } from '@/lib/reports/last-7-days';
import { isRunType as academyIsRunType } from '@/lib/academy/load';
import { periodTotalsByAthlete } from '@/lib/activities/period-totals';
import { dayKmOf } from '@/lib/records/day-km';
import { buildRangeRuns } from '@/lib/athletes/runs-range';
import { buildRecentRuns } from '@/lib/athletes/profile-stats';
import { assessWeek } from '@/lib/academy/adherence';
import { dropNonRunActivities, applyStrength } from '@/lib/activities/strength-feed';
import { fetchWeeklyVolume } from '@/lib/athletes/weekly-volume';
import type { FeedItem } from '@/lib/feed/project';
import { createMemoryDb } from './helpers/memory-db';

// One "is this a run?" rule for the whole server (lib/activities/sport.ts). Every list that
// existed before is a subset of it, so no run changes answer; a ride, a swim or a strength
// session is out of every surface that counts or shows runs.

const NON_RUNS = ['cycling', 'road_biking', 'lap_swimming', 'open_water_swimming', 'strength_training', 'walking', 'hiking', 'yoga'];
// Every run type any of the six old lists knew.
const OLD_RUN_TYPES = [
  'running', 'road_running', 'trail_running', 'track_running', 'treadmill_running', 'indoor_running',
  'virtual_run', 'street_running', 'ultra_run', 'obstacle_run', 'track_run', 'trail_run', 'virtual_running',
];

const A = 'a1';
const DAY = '2026-12-08'; // a Tuesday
const row = (activity_type: string | null, id: string, km = 10) => ({
  id, athlete_id: A, activity_type, start_time: `${DAY}T07:00:00+00:00`,
  distance: km * 1000, duration: km * 300, activity_name: id, route_preview: null,
});
const RUN = row('running', 'run');
const LEGACY = row(null, 'legacy');
const RIDE = row('cycling', 'ride', 40);
const SWIM = row('lap_swimming', 'swim', 2);
const STRENGTH = { ...row('strength_training', 'strength', 0), duration: 2400 };
const ALL = [RUN, LEGACY, RIDE, SWIM, STRENGTH];
const ids = (xs: Array<{ id: string | null }>) => xs.map((x) => x.id).sort();

describe('the rule', () => {
  it('every run type any old list knew is still a run; untyped legacy rows are runs', () => {
    for (const t of OLD_RUN_TYPES) expect(isRunType(t), t).toBe(true);
    expect(isRunType(null)).toBe(true);
    expect(isRunType(undefined)).toBe(true);
    expect(isRunType('some_new_running')).toBe(true);
    // Some sources send the type upper-case (VIRTUAL_RUN); the rule ignores case.
    expect(isRunType('VIRTUAL_RUN')).toBe(true);
    expect(isRunType('Trail_Running')).toBe(true);
    expect(isRunType('CYCLING')).toBe(false);
  });

  it('a ride, a swim, strength, a walk are not', () => {
    for (const t of NON_RUNS) expect(isRunType(t), t).toBe(false);
  });

  it('every old name answers the same rule', () => {
    for (const t of [...OLD_RUN_TYPES, ...NON_RUNS, null]) {
      const want = isRunType(t);
      expect(isRunActivityType(t), `pr-buckets ${t}`).toBe(want);
      expect(academyIsRunType(t), `academy ${t}`).toBe(want);
      expect(isRunActivity({ activity_type: t }), `kinds ${t}`).toBe(want);
    }
    for (const list of [PR_RUN_TYPES, REPORT_RUN_TYPES]) expect([...list].sort()).toEqual([...RUN_TYPES].sort());
  });

  it('the PostgREST filter keeps the same rows as the JS rule', async () => {
    const { client, tables } = createMemoryDb({ schema: { athlete_activities: ['id', 'activity_type'] } });
    tables.athlete_activities.push(
      ...[...OLD_RUN_TYPES, ...NON_RUNS, null, 'some_new_running'].map((t, i) => ({ id: `r${i}`, activity_type: t })),
    );
    const { data } = await runsOnly(client.from('athlete_activities').select('id, activity_type'));
    const kept = (data as Array<{ activity_type: string | null }>).map((r) => r.activity_type);
    expect(kept.sort()).toEqual([...OLD_RUN_TYPES, null, 'some_new_running'].sort());
    expect(RUNS_ONLY_OR).toMatch(/^activity_type\.is\.null,/);
  });

  it('no route or lib keeps a local run list of its own', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => {
      const p = join(d, f);
      return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : [];
    });
    // The Strava sync filters by Strava's own type names on the way in; both Garmin paths use isRunType (25.12).
    const allowed = /strava\/sync-activities|lib\/activities\/sport\.ts$/;
    const offenders = walk('src/app/api').concat(walk('src/lib'))
      .filter((p) => !allowed.test(p))
      .filter((p) => /const RUN_TYPES\s*=\s*\[|\/run\/i\.test\(/.test(readFileSync(p, 'utf8')));
    expect(offenders).toEqual([]);
  });
});

describe('a ride, a swim and a strength session are out of every run surface', () => {
  it('feed cards: a ride or a swim card is dropped; strength stays behind its own flag', () => {
    const card = (r: { id: string; activity_type: string | null }) =>
      ({ id: `f-${r.id}`, type: 'activity', activity: { id: r.id, activityType: r.activity_type } }) as unknown as FeedItem;
    const post = { id: 'post', type: 'post', activity: null } as unknown as FeedItem;
    const items = [...ALL.map(card), post];
    expect(dropNonRunActivities(items).map((i) => i.id).sort()).toEqual(['f-legacy', 'f-run', 'f-strength', 'post']);
    expect(applyStrength(items, false, new Map()).map((i) => i.id).sort()).toEqual(['f-legacy', 'f-run', 'post']);
    expect(applyStrength(items, true, new Map()).map((i) => i.id).sort()).toEqual(['f-legacy', 'f-run', 'f-strength', 'post']);
  });

  it('club today, records, champions and streaks: the qualifying-run filter they all read', () => {
    expect(ids(filterQualifyingRuns(ALL))).toEqual(['legacy', 'run']);
    expect(ids(measuredRuns(filterQualifyingRuns(ALL)))).toEqual(['legacy', 'run']);
  });

  it('champions: month km count runs only', () => {
    expect(periodTotalsByAthlete(ALL, { month: DAY.slice(0, 7) }).get(A)).toEqual({ meters: 20000, runs: 2 });
  });

  it('records weekly board: day columns count runs only', () => {
    const { myDayKm } = dayKmOf(ALL, '2026-12-07', A);
    expect(myDayKm.reduce((a, b) => a + b, 0)).toBeCloseTo(20);
  });

  it('streak board / weekly volume: runs only', async () => {
    const { client, tables } = createMemoryDb({
      schema: { athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'activity_type', 'elevation_gain'] },
    });
    tables.athlete_activities.push(...ALL.map(({ route_preview: _r, activity_name: _n, ...r }) => ({ ...r, elevation_gain: 0 })));
    const { byAthlete } = await fetchWeeklyVolume(client, { athleteIds: [A], weeks: 1, currentWeekStart: '2026-12-07' });
    const week = byAthlete.get(A)!.at(-1)!;
    expect(week.runs).toBe(2);
    expect(week.meters).toBe(20000);
  });

  it('athletes/[id]/runs and stats: the range list, recent runs and the seven-day card', () => {
    expect(ids(buildRangeRuns(ALL.filter(isRunRow)))).toEqual(['legacy', 'run']);
    expect(ids(buildRecentRuns(ALL.filter(isRunRow), 10) as Array<{ id: string }>)).toEqual(['legacy', 'run']);
    const days = buildLast7Report(ALL, DAY).days;
    expect(days.reduce((n, d) => n + d.runs, 0)).toBe(2);
  });

  it('academy board / report: a ride is not the session done and its km are not the week', () => {
    const planned = [{ date: DAY, name: 'Easy 10 km', distanceMeters: 10000 }] as never;
    const acts = [RIDE, SWIM, STRENGTH].map((r) => ({ id: r.id, date: DAY, distance: r.distance, duration: r.duration, activityType: r.activity_type! }));
    // Graded exactly as if the athlete had done nothing that week.
    expect(assessWeek(planned, acts as never)).toEqual(assessWeek(planned, []));
    // And a real run on the day is still found.
    const run = { id: 'run', date: DAY, distance: 10000, duration: 3000, activityType: 'running' };
    expect(assessWeek(planned, [...acts, run] as never)).not.toEqual(assessWeek(planned, []));
  });
});

describe('every surface reads the shared rule', () => {
  const src = (p: string) => readFileSync(p, 'utf8');
  it.each([
    ['src/lib/activities/strength-feed.ts', /dropNonRunActivities\(/],
    ['src/app/api/activities/details/route.ts', /if \(!isRunType\(r\.activity_type\)\) \{\s*return NextResponse\.json\(errorBody\(404, 'Activity not found'\), \{ status: 404 \}\)/],
    ['src/app/api/club/today/route.ts', /filterQualifyingRuns\(/],
    ['src/app/api/athletes/[id]/runs/route.ts', /buildRangeRuns\(\(data \?\? \[\]\)\.filter\(isRunRow\)\)/],
    ['src/app/api/athletes/[id]/stats/route.ts', /const acts = allActs\.filter\(isRunRow\)/],
    ['src/lib/academy/report.ts', /const recorded = acts\.filter\(isRunRow\);[\s\S]*const runRows = recorded\.filter\([\s\S]*for \(const r of runRows\) \{[\s\S]*const recorded = [^\n]*\.filter\(isRunRow\);[\s\S]*for \(const r of recorded\) \{/],
  ])('%s', (p, re) => expect(src(p)).toMatch(re));
});
