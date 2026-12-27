// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ageCountsOf, withAgeGroups, withoutAgeCounts } from '@/lib/club-numbers/ages';
import { computeClubNumbers, type NAthlete } from '@/lib/club-numbers/compute';
import { FEATURES } from '@/lib/features/flags';

/** `club_numbers_age_groups`: four groups, by the age on 1 January; off, nothing changes. Synthetic numbers only. */
const LIST = [17, 22, 25, 29, 30, 31, 33, 34, 35, 36, 37, 39, 40, 44, 52, 61, 68];
const body = (ages: number[]) => ({ today: '2026-12-20', overview: { club: { members: 20 } }, insights: { runs: 5, ages, gender: { female: 2, known: 9 } } });
/** As it is kept while the switch is on. */
const counted = (ageCounts = [4, 4, 4, 5], ages = LIST) => { const b = body(ages); return { ...b, insights: { ...b.insights, ageCounts } }; };
const counts = (b: unknown) => (b as { insights: { ageGroups?: { count: number | null }[] } }).insights.ageGroups?.map((g) => g.count);

const world = vi.hoisted(() => ({ on: false, failed: false, snap: null as unknown, wrote: [] as unknown[], after: [] as (() => unknown)[], fetched: [] as string[] }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => unknown) => { world.after.push(f); } }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: null, role: 'admin', roles: ['admin'], isSuperUser: true } }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async () => false,
  readClubEnablementRows: async () => ({ failed: world.failed, rows: world.on ? [{ feature: 'club_numbers_age_groups', scope_type: 'club', scope_id: '*', enabled: true }] : [] }),
}));
vi.mock('@/lib/club-numbers/server', () => ({ loadClubNumbers: async (_d: unknown, _t: unknown, _w: unknown, groups?: boolean) => (groups ? counted() : body(LIST)), loadClubMonthly: async () => ({ months: ['2026-12'], to: '2026-12-20' }) }));
vi.mock('@/lib/club-numbers/access', async (orig) => ({
  ...(await orig<object>()), clubManagers: async () => [],
  readSnapshot: async () => world.snap, writeSnapshot: async (_d: unknown, b: unknown) => { world.wrote.push(structuredClone(b)); },
}));
vi.mock('@/lib/features/use-feature', () => ({ useFeatureState: () => world.on }));
vi.mock('@/lib/api', async () => {
  const { default: useSWR } = await import('swr');
  return { useApi: (key: string) => useSWR(key, async (k: string) => { world.fetched.push(k); return { from: k }; }) };
});
const { GET } = await import('@/app/api/admin/club-numbers/route');
const get = async (qs = '') => (await GET(new Request(`http://x/api/admin/club-numbers${qs}`))).json();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00Z') });
  Object.assign(world, { on: false, failed: false, snap: null, wrote: [], after: [], fetched: [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the groups', () => {
  it('gives four counts and nobody\'s own age, and the kept counts are not in the answer', () => {
    const b = withAgeGroups(counted());
    expect(b.insights).not.toHaveProperty('ageCounts');
    expect(b.insights).toMatchObject({ runs: 5, gender: { female: 2, known: 9 }, ageGroups: [{ group: 'under30', count: 4 }, { group: '30-34', count: 4 }, { group: '35-39', count: 4 }, { group: '40plus', count: 5 }] });
    // An app from before counts this list by itself: the same bars, and no age of a person.
    expect(b.insights.ages).toEqual([0, 29, 29, 29, 30, 30, 30, 30, 35, 35, 35, 35, 40, 40, 40, 40, 99]);
  });
  it.each([['three in one group', counted([3, 4, 4, 5])], ['an empty group', counted([4, 4, 4, 0])], ['a copy from before, with no counts', body(LIST)]])('%s: none of the four, and an empty list', (_w, kept) => {
    const b = withAgeGroups(kept);
    expect(counts(b)).toEqual([null, null, null, null]);
    expect(b.insights.ages).toEqual([]);
  });
  it('the kept copy is not changed, and an answer with no insights is as it was', () => {
    const kept = counted();
    withAgeGroups(kept); withoutAgeCounts(kept);
    expect(kept).toEqual(counted());
    expect(withAgeGroups({ months: [] })).toEqual({ months: [] });
  });
});

describe('the age on 1 January', () => {
  const person = (id: string, birthDate: string | null): NAthlete => ({
    id, name: id, status: 'active', role: 'runner', isAcademy: false, bandNumber: null, academyJoinedOn: null, groupName: null, createdAt: '2026-07-01T10:00:00Z',
    firstSeenAt: '2026-07-02T10:00:00Z', lastSeenAt: '2026-12-19T10:00:00Z', approved: true, watch: true, birthDate, gender: null });
  const people = [person('turns 30 tomorrow', '1996-12-21'), person('b', '1996-01-02'), person('c', '1996-01-01'), person('d', '1990-05-05'), person('e', null)];
  // Only somebody who ran lately is counted.
  const runs = people.map((p) => ({ athleteId: p.id, start: '2026-12-10T06:00:00+00:00', meters: 8000, seconds: 2400, type: 'running' }));
  const on = (today: string, ageGroups?: boolean) => computeClubNumbers({ today, athletes: people, runs, candidates: [], tested: new Set(), formed: new Set(), planned: new Set(), ageGroups }).insights;

  it('a birthday tomorrow moves nobody tomorrow; the list of ages does change, as before', () => {
    expect(on('2026-12-20', true).ageCounts).toEqual([2, 1, 1, 0]);
    expect(on('2026-12-21', true).ageCounts).toEqual([2, 1, 1, 0]);
    expect(on('2026-12-20').ages).toEqual([29, 30, 30, 36]);
    // The list divides by 365.25, so here it is a day late.
    expect(on('2026-12-22').ages).toEqual([30, 30, 30, 36]);
  });
  it('everyone moves on 1 January, whoever was born on that day too', () => {
    expect(on('2026-12-31', true).ageCounts).toEqual([2, 1, 1, 0]);
    expect(on('2027-01-01', true).ageCounts).toEqual([0, 3, 1, 0]);
    // Exact for every year: whole years, not days divided by 365.25.
    for (let y = 1970; y < 2006; y++) expect(ageCountsOf([`${y}-01-01`], `${y + 30}-06-01`), String(y)).toEqual([0, 1, 0, 0]);
  });
  it('with the switch off nothing is counted, and what is kept has four numbers and no birth date', () => {
    expect(on('2026-12-20')).not.toHaveProperty('ageCounts');
    expect(JSON.stringify(on('2026-12-20', true))).not.toMatch(/19\d\d-\d\d-\d\d/);
  });
});

describe('GET /api/admin/club-numbers', () => {
  const kept = (minutes = 1, b: object = body(LIST)) => ({ at: Date.now() - minutes * 60_000, body: b });
  it('off, which is the default: the list, as before', async () => {
    expect(FEATURES.club_numbers_age_groups.defaultEnabled).toBe(false);
    world.snap = kept();
    for (const qs of ['', '?fresh=1', '?ages=groups']) expect(JSON.stringify((await get(qs)).insights), qs).toBe(JSON.stringify(body(LIST).insights));
    expect(world.wrote).toEqual([body(LIST)]);
    // Kept while it was on, and switched off since.
    world.snap = kept(1, counted());
    expect(JSON.stringify((await get()).insights)).toBe(JSON.stringify(body(LIST).insights));
  });
  it('on: groups from the kept copy and from a new one, and the counts are kept', async () => {
    world.on = true; world.snap = kept(30, counted());
    for (const qs of ['', '?fresh=1']) {
      const b = await get(qs);
      expect(counts(b), qs).toEqual([4, 4, 4, 5]);
      expect(JSON.stringify(b.insights), qs).not.toContain('61');
    }
    for (const f of world.after) await f();
    expect(world.wrote).toEqual([counted(), counted()]);
  });
  it('on, and the copy is from before the switch: worked out again and kept, not answered from', async () => {
    world.on = true; world.snap = kept();
    expect(counts(await get())).toEqual([4, 4, 4, 5]);
    expect(world.wrote).toEqual([counted()]);
  });
  it('the switch could not be read: groups, not the list', async () => {
    world.failed = true; world.snap = kept(1, counted());
    expect(counts(await get())).toEqual([4, 4, 4, 5]);
    world.snap = kept();
    const b = await get();
    expect(counts(b)).toEqual([null, null, null, null]);
    expect(b.insights.ages).toEqual([]);
    expect(world.wrote).toEqual([]);
  });
  it('the monthly series is the same either way', async () => {
    const off = await get('?window=3m');
    world.on = true;
    expect({ ...(await get('?window=3m')), asOf: 0 }).toEqual({ ...off, asOf: 0 });
  });
});

describe('the browser\'s saved answers', () => {
  it.each([[false, '/api/admin/club-numbers'], [true, '/api/admin/club-numbers?ages=groups']])('switch %s: asks %s, and a saved list of ages stays only when it is off', async (on, key) => {
    world.on = on;
    const { useClubNumbers } = await import('@/lib/club-numbers/use-club-numbers');
    const cache = new Map([['/api/admin/club-numbers', { data: body(LIST) }]]);
    const wrapper = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => cache as never }}>{children}</SWRConfig>;
    const { result } = renderHook(() => useClubNumbers<{ from: string }>(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ from: key }));
    expect(world.fetched).toEqual([key]);
    if (on) expect(cache.get('/api/admin/club-numbers')?.data).toBeUndefined();
  });
});
