import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { FEATURES } from '@/lib/features/flags';
import { createMemoryDb } from './helpers/memory-db';

/**
 * A run that arrived from both Garmin and Strava, in the club's numbers and in the km of the club's week
 * (switch `club_runs_once`). Off: both recordings are counted, as before. On: once. Synthetic runners only.
 */
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'boss', role: 'admin', isSuperUser: true, isStaff: true } }),
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => undefined }));

const { loadClubMonthly, loadClubNumbers } = await import('@/lib/club-numbers/server');
const { loadClubSummary } = await import('@/lib/club/summary');
const { runsOnceOn } = await import('@/lib/club/runs-once');

// Thursday; the plan week is from Sunday 20.12, the activity week from Monday 21.12.
const NOW = '2026-12-24T10:00:00Z';
const RUNNERS = Array.from({ length: 10 }, (_, i) => `r${i}`);
const day = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
let n = 0;
const run = (athlete_id: string, at: string, km: number, source = 'garmin', o: Record<string, unknown> = {}) => db.tables.athlete_activities.push({
  id: `a${String(++n).padStart(6, '0')}`, athlete_id, start_time: `${at}Z`, distance: km * 1000, duration: km * 300, moving_duration: km * 300, average_pace: 300, activity_type: 'running', source, ...o,
});
const flip = (enabled: boolean) => { db.tables.feature_enablements = [{ feature: 'club_runs_once', scope_type: 'club', scope_id: '*', enabled }]; };
const numbers = async () => loadClubNumbers(db.client as never, undefined, 'monday', false, await runsOnceOn(db.client as never));
const monthly = async () => loadClubMonthly(db.client as never, '3m', undefined, await runsOnceOn(db.client as never));
const summary = async () => loadClubSummary(db.client as never, { isStaff: true }, new Date());

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  db = createMemoryDb({ schema: SCHEMA, maxRows: 1000 });
  n = 0;
  db.tables.groups.push({ id: 'g1', name: 'Group 1', coach_id: COACH_ID });
  for (const id of RUNNERS) db.tables.athletes.push({
    id, name: `Runner ${id}`, coach_id: COACH_ID, group_id: 'g1', status: 'active', role: 'runner', approved: true, is_academy: false,
    created_at: '2026-09-01T10:00:00Z', first_seen_at: '2026-09-01T10:00:00Z', last_seen_at: NOW, has_garmin: true, has_strava: true,
  });
});
afterEach(() => { vi.useRealTimers(); });

/** Twelve weeks of 3 runs of 10 km each; the first `both` runners have every run from Strava too, 40 seconds later and 1% shorter. */
const season = (both: number) => {
  for (let w = '2026-10-05'; w <= '2026-12-21'; w = day(w, 7)) for (const d of [0, 1, 3]) for (const [i, id] of RUNNERS.entries()) {
    run(id, `${day(w, d)}T06:00:00`, 10);
    if (i < both) run(id, `${day(w, d)}T06:00:40`, 9.9, 'strava');
  }
};

describe('a run from both Garmin and Strava', () => {
  it('is off by default', async () => {
    expect(FEATURES.club_runs_once.defaultEnabled).toBe(false);
    expect(await runsOnceOn(db.client as never)).toBe(false);
  });

  it('two of ten runners connected to both: how much each number goes down', async () => {
    season(2);
    const shown = async () => {
      const [a, m, s] = [await numbers(), await monthly(), await summary()];
      const nov = m.series.find((x) => x.month === '2026-11')!;
      const r0 = a.stability.runners.find((r) => r.id === 'r0')!;
      return { week: a.overview.club.lastFull, soFar: a.overview.club.soFar, own: r0.avg12, runs8: r0.runs8, novKm: nov.km, novRuns: nov.runs, sum: s.km.club, active: s.members.active };
    };
    const off = await shown();
    expect(off).toMatchObject({ week: 359, soFar: 359, own: 54.7, sum: { current: 359, previous: 359 }, active: 10 });
    flip(true);
    const on = await shown();
    expect(on).toMatchObject({ week: 300, soFar: 300, own: 27.5, sum: { current: 300, previous: 300 }, active: 10 });
    expect(off.runs8).toBe(2 * on.runs8);
    expect([off.novRuns, on.novRuns]).toEqual([on.novRuns * 1.2, 130]);
    expect(on.novKm).toBe(1300);
    flip(false);
    expect(await shown()).toEqual(off);
  });

  it('nobody has a copy: on and off are the same', async () => {
    season(0);
    const all = async () => JSON.stringify([await numbers(), await monthly(), await summary()]);
    const off = await all();
    flip(true);
    expect(await all()).toBe(off);
  });

  it('repetitions, two runners together and another sport are not one run', async () => {
    for (let i = 0; i < 6; i += 1) run('r0', `2026-12-22T06:${String(i * 9).padStart(2, '0')}:00`, 1.6); // six intervals, 9 minutes apart
    run('r1', '2026-12-22T06:00:00', 10); run('r2', '2026-12-22T06:00:00', 10);
    // The watch wrote it down as another sport: the run itself has to stay.
    run('r3', '2026-12-22T06:00:00', 10, 'garmin', { activity_type: 'other' }); run('r3', '2026-12-22T06:00:20', 10, 'strava');
    run('r4', '2026-12-22T06:00:00', 0, 'garmin', { duration: 3000 }); run('r4', '2026-12-22T06:00:20', 10, 'strava');
    const km = async () => [(await numbers()).overview.club.soFar, (await summary()).km.club.current];
    const off = await km();
    expect(off).toEqual([50, 50]);
    flip(true);
    expect(await km()).toEqual(off);
  });

  it('a run around midnight between two months, and between two weeks, is taken off where its copy was counted', async () => {
    run('r0', '2026-11-30T23:59:50', 10); run('r0', '2026-12-01T00:00:10', 10, 'strava');
    run('r1', '2026-12-20T23:59:50', 10); run('r1', '2026-12-21T00:00:10', 10, 'strava');
    const read = async () => { const [m, s] = [await monthly(), await summary()]; return [m.series.slice(-2).map((x) => x.km), s.km.club]; };
    expect(await read()).toEqual([[10, 30], { current: 10, previous: 10 }]);
    flip(true);
    expect(await read()).toEqual([[10, 10], { current: 0, previous: 10 }]);
  });
});

describe('the kept copy of the numbers', () => {
  it('a flip never answers with the other rule\'s numbers', async () => {
    season(2);
    const { GET } = await import('@/app/api/admin/club-numbers/route');
    const ask = async (qs = '') => (await GET(new Request(`http://x/api/admin/club-numbers${qs}`))).json();
    const both = async () => [(await ask()).overview.club.lastFull, (await ask('?window=3m')).series.find((x: { month: string }) => x.month === '2026-11').km];
    const off = await both();
    flip(true);
    const on = await both();
    expect(on[0]).toBeLessThan(off[0]);
    expect(on[1]).toBeLessThan(off[1]);
    flip(false);
    expect(await both()).toEqual(off);
    expect(db.tables.app_settings.map((r) => r.key).sort()).toEqual(['club_numbers_snapshot', 'club_numbers_snapshot:3m', 'club_numbers_snapshot:3m:once', 'club_numbers_snapshot:once']);
  });
});
