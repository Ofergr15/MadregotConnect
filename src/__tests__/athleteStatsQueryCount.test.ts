import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb, type Tables } from './perf-budget/fake-db';
import { COACH_ID } from '@/lib/constants';

/**
 * Sentry WEB-6: N+1 queries in GET /api/athletes/[id]/stats. Two reads grew with the request:
 *   - the hidden-stats read on feed_items went out in `.in()` chunks of 150 activity ids, so
 *     ?weeks=52 on a busy runner was 3-4 parallel copies of the same query;
 *   - the activities (and laps) walk asked for the next EIGHT 1000-row pages as soon as the
 *     first one came back full, so a 1,001-run history cost 9 reads, 7 of them empty.
 * Now the hidden stats are ONE read (the runner's feed items in the window, by the run's
 * athlete) and a walk asks for exactly the pages its first page's count says exist.
 * The routes run for real against the in-memory Supabase; only auth is faked.
 */

const ME = '11111111-1111-4111-8111-111111111111';
const MATE = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-16T10:00:00Z'); // a Wednesday

const tables: Tables = {};
const db = fakeDb(tables, { strict: true });
const reads: string[] = [];
const counted = { ...db, from: (t: string) => { reads.push(t); return db.from(t); } };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => counted, createServerClientWithAuth: async () => counted }));

let caller: Record<string, unknown> = {};
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));

const { GET } = await import('@/app/api/athletes/[id]/stats/route');

const pad = (n: number) => String(n).padStart(6, '0');
const laps = (m: number) => Array.from({ length: Math.floor(m / 1000) }, (_, k) => ({ distance: 1000, duration: 290 + (k % 4) * 5, elapsedDuration: 300 }));

/** `n` runs, one a day back from NOW, with a feed item per run (some with hidden stats; a stored 'pace' is ignored since 31.12.2026). */
function seed(n: number) {
  const acts = Array.from({ length: n }, (_, i) => {
    const d = new Date(NOW.getTime() - (i + 1) * 86_400_000 + (i % 5) * 3_600_000);
    const distance = [5000, 10000, 8000, 21100, 6000, 42195, 12000][i % 7] + (i % 13) * 37;
    return {
      id: `00000000-0000-4000-8000-${pad(i)}000000`.slice(0, 36), athlete_id: ME, activity_name: `Run ${i}`, activity_type: i % 17 === 0 ? 'trail_running' : 'running',
      start_time: d.toISOString().slice(0, 19), distance, duration: Math.round(distance * (0.28 + (i % 9) * 0.004)),
      elevation_gain: i % 40, calories: 300 + (i % 50), laps: i % 3 === 0 ? laps(distance) : null,
    };
  });
  tables.athlete_activities = acts;
  tables.feed_items = acts.map((a, i) => ({
    id: `f-${i}`, type: 'activity', author_athlete_id: ME, activity_id: a.id, occurred_at: a.start_time,
    payload: i % 6 === 0 ? { hiddenFields: ['pace'] } : i % 10 === 0 ? { hiddenFields: ['calories', 'heart_rate'] } : null,
    athlete_activities: { athlete_id: a.athlete_id, start_time: a.start_time },
  }));
  tables.athletes = [
    { id: ME, name: 'Runner', approved: true, is_academy: false, group_id: 'g3', default_hidden_fields: null, week_start_day: 1, is_test_account: false, is_youth: false },
    { id: MATE, name: 'Mate', approved: true, is_academy: false, group_id: 'g3', default_hidden_fields: null, week_start_day: 1, is_test_account: false, is_youth: false },
  ];
  tables.groups = [{ id: 'g3', name: 'קבוצה 3' }];
  tables.weekly_plans = [{
    id: 'p1', coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-13', status: 'pushed', created_at: '2026-12-12T06:00:00Z',
    parsed_workouts: { group3: { workouts: [{ dayOfWeek: 0, name: 'ריצה', type: 'easy', steps: [{ type: 'run', durationType: 'distance', durationValue: 10000 }] }] } },
  }];
  tables.athlete_pr_overrides = [];
  tables.athlete_pr_exclusions = [{ athlete_id: ME, activity_id: acts[Math.min(5, n - 1)].id, bucket_key: '10k' }];
}

const get = async (who: string, qs = '') => {
  caller = { athleteId: who, isStaff: false, isSuperUser: false, role: 'runner', roles: [] };
  reads.length = 0;
  const res = await GET(new Request(`http://localhost/api/athletes/${ME}/stats${qs}`), { params: Promise.resolve({ id: ME }) } as never);
  return { status: res.status, text: await res.text(), reads: [...reads] };
};
const count = (r: string[], t: string) => r.filter((x) => x === t).length;

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
beforeEach(async () => {
  seed(900);
  await get(MATE); // warm the per-process caches (test accounts, youth) so every call below pays the same
});

describe('GET /api/athletes/[id]/stats: reads do not grow with weeks or runs', () => {
  it('the same number of reads for weeks 1..52, runs 1..30 and 40..900 runs of history, for a teammate', async () => {
    const totals = new Set<number>();
    const feed = new Set<number>();
    for (const n of [40, 400, 900]) {
      seed(n);
      for (const qs of ['?weeks=1&runs=1', '', '?weeks=26&runs=10', '?weeks=52&runs=30']) {
        const r = await get(MATE, qs);
        expect(r.status).toBe(200);
        totals.add(r.reads.length);
        feed.add(count(r.reads, 'feed_items'));
      }
    }
    // One for the hidden stats, one for the "רק אני" runs (#1322); neither grows with the request.
    expect([...feed]).toEqual([2]);
    expect(totals.size).toBe(1);
  });

  it('the owner (nothing masked) reads no feed_items at all, at any size', async () => {
    for (const qs of ['?weeks=1', '?weeks=52&runs=30']) {
      expect(count((await get(ME, qs)).reads, 'feed_items')).toBe(0);
    }
  });

  it.each([
    [1500, 2], [2600, 3], [3870, 4],
  ])('%i runs → exactly %i activity pages, no empty look-ahead pages', async (n, pages) => {
    seed(n);
    const lapRows = tables.athlete_activities.filter((a) => a.laps && (a.distance as number) >= 5000).length;
    const r = await get(MATE, '?weeks=52&runs=30');
    expect(r.status).toBe(200);
    // The activities walk plus the laps walk (attach-laps), each sized by its own count.
    expect(count(r.reads, 'athlete_activities')).toBe(pages + Math.ceil(lapRows / 1000));
    expect(count(r.reads, 'feed_items')).toBe(2);
  });
});

describe('GET /api/athletes/[id]/stats: the response is byte-identical to before the batching', () => {
  // The files were written by the route BEFORE this change (origin/main 846d4bec5) and are
  // compared byte for byte: the masking, the weeks table, the PRs and the paging merge.
  // The teammate and owner-as-member files were regenerated on 31.12.2026 when pace stopped being hideable (a stored 'pace' on every 6th
  // run is now ignored); the owner's own file did not change.
  it.each([
    ['teammate, 52 weeks, 30 runs, 900 runs of history', MATE, '?weeks=52&runs=30', 900, 'mate-52w-900'],
    ['teammate, defaults, 2,600 runs of history (three pages)', MATE, '', 2600, 'mate-default-2600'],
    ['owner, 52 weeks', ME, '?weeks=52&runs=30', 900, 'self-52w-900'],
    ['owner as member', ME, '?weeks=10&as=member', 900, 'asmember-10w-900'],
  ])('%s', async (_name, who, qs, n, file) => {
    seed(n);
    const r = await get(who, qs);
    expect(r.status).toBe(200);
    await expect(r.text).toMatchFileSnapshot(`./__snapshots__/athleteStats/${file}.json`);
  });
});
