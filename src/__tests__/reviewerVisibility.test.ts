import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * The App Review account (supabase/ops/reviewer-account.sql) is a test account (migration 201):
 * a real member must never see "Apple Reviewer" or its demo group. These are the surfaces the
 * account reached that the first isolation pass (docs/contracts/test-account-isolation.md) left
 * open: the km boards + champions (readRoster), the group list, the group pickers, meetups,
 * event participants, the practice lineup, birthdays, photo tags/faces, the race board/results.
 */

const h = vi.hoisted(() => ({
  testIds: new Set<string>(),
  tables: {} as Record<string, Record<string, unknown>[]>,
  user: { athleteId: 'dana' as string | null, isStaff: false },
}));

// These fixtures' athlete rows ignore the `approved = false` filter; nobody here is pending.
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/pending-athletes')>()),
  pendingAthleteIds: async () => new Set<string>(),
}));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({
  ...(await orig<typeof import('@/lib/athletes/test-accounts')>()),
  testAccountIds: async () => new Set(h.testIds),
}));

function fakeDb() {
  return {
    from(table: string) {
      let rows = [...(h.tables[table] || [])];
      const b: Record<string, unknown> = {
        then(res: (v: unknown) => unknown) { return Promise.resolve({ data: rows, error: null }).then(res); },
      };
      for (const m of ['select', 'order', 'limit', 'range', 'is', 'gte']) b[m] = () => b;
      b.eq = (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === undefined || r[k] === v); return b; };
      b.not = (k: string, op: string, v: unknown) => { if (op === 'is' && v === null) rows = rows.filter((r) => r[k] != null); return b; };
      b.in = (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return b; };
      return b;
    },
  };
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb() }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: h.user }),
  authError: () => new Response(null, { status: 401 }),
}));

import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { readRoster } from '@/lib/records/server';
import { GET as groupsGET } from '@/app/api/groups/route';

const DEMO_GROUP = 'g-demo';
const REVIEWER = 'reviewer';

beforeEach(() => {
  h.testIds = new Set([REVIEWER]);
  h.user = { athleteId: 'dana', isStaff: false };
  h.tables = {
    athletes: [
      { id: 'dana', name: 'Dana', group_id: 'g1', status: 'active' },
      { id: 'roy', name: 'Roy', group_id: 'g1', status: 'active' },
      { id: REVIEWER, name: 'Apple Reviewer', group_id: DEMO_GROUP, status: 'active', is_test_account: true },
    ],
    groups: [
      { id: 'g1', name: 'Group A', pace_profile: {}, created_at: '2026-01-01', athletes: [
        { id: 'dana', name: 'Dana', email: 'd@x', status: 'active' }, { id: 'roy', name: 'Roy', email: 'r@x', status: 'active' },
      ] },
      { id: DEMO_GROUP, name: 'Review Demo', pace_profile: {}, created_at: '2026-12-01', athletes: [
        { id: REVIEWER, name: 'Apple Reviewer', email: 'rev@x', status: 'active' },
      ] },
    ],
  };
});

describe('the reviewer account stays out of what members see', () => {
  it('a group only test accounts are in is a test-only group; a real group with one test member is not', async () => {
    expect([...(await testOnlyGroupIds(fakeDb() as never))]).toEqual([DEMO_GROUP]);
    h.tables.athletes.push({ id: 'noa', name: 'Noa', group_id: DEMO_GROUP, status: 'active' });
    expect([...(await testOnlyGroupIds(fakeDb() as never))]).toEqual([]);
    h.tables.athletes = h.tables.athletes.filter((a) => a.id !== 'noa').map((a) => ({ ...a, is_test_account: false }));
    expect([...(await testOnlyGroupIds(fakeDb() as never))]).toEqual([]);
  });

  it('the km boards, champions and podium roster drop test accounts, except the caller themselves', async () => {
    const ids = async (keepId?: string) => (await readRoster(fakeDb() as never, '2026-12-01', { keepId })).map((p) => p.id);
    expect(await ids()).toEqual(['dana', 'roy']);
    expect(await ids('dana')).toEqual(['dana', 'roy']);
    expect(await ids(REVIEWER)).toEqual(['dana', 'roy', REVIEWER]);
  });

  it('GET /api/groups: a member sees neither the reviewer nor its demo group; the reviewer sees only that; staff see all', async () => {
    const names = async () => {
      const body = await (await groupsGET(new Request(`http://x/api/groups?coach_id=${Math.random()}`))).json();
      return (body.groups as Array<{ name: string; athletes: Array<{ name: string }> }>).map((g) => `${g.name}:${g.athletes.map((a) => a.name).join(',')}`);
    };
    expect(await names()).toEqual(['Group 1:Dana,Roy']);
    // …and the reviewer sees only its demo group (App Review, 01.12: reviewerCallerScope.test.ts).
    h.user = { athleteId: REVIEWER, isStaff: false };
    expect(await names()).toEqual(['Review Demo:Apple Reviewer']);
    h.user = { athleteId: null, isStaff: true };
    expect(await names()).toEqual(['Group 1:Dana,Roy', 'Review Demo:Apple Reviewer']);
  });

  it('GET /api/groups marks the demo group for staff, so the planner can leave it out of packs 1–3', async () => {
    h.user = { athleteId: null, isStaff: true };
    const url = `http://x/api/groups?coach_id=${Math.random()}`;
    // The second read is the memoised one.
    for (let i = 0; i < 2; i++) {
      const { groups } = await (await groupsGET(new Request(url))).json() as { groups: Array<{ id: string; testOnly?: boolean }> };
      expect(groups.map((g) => [g.id, g.testOnly ?? false])).toEqual([['g1', false], [DEMO_GROUP, true]]);
    }
  });

  it('every member-facing surface the account can reach applies the test-account filter', () => {
    const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
    const surfaces: Array<[string, RegExp]> = [
      ['app/api/records/weekly/route.ts', /readRoster\(db, today, \{ keepId: caller\.athleteId, viewer: caller \}\)/],
      ['app/api/records/champions/route.ts', /readRoster\(db, today, \{ keepId: caller\.athleteId, viewer: caller \}\)/],
      ['app/api/public/groups/route.ts', /filter\(\(g: \{ id: string \}\) => !testOnly\.has\(g\.id\)\)/],
      ['app/api/join/groups/route.ts', /filter\(\(g: \{ id: string \}\) => !testOnly\.has\(g\.id\)\)/],
      ['app/api/onboarding/group-change/route.ts', /testOnlyGroupIds\(supabase\)\)\.has\(group\.id\)/],
      ['app/api/public/signup/route.ts', /!testOnly\.has\(group\.id\)/],
      ['app/api/runs/meetups/route.ts', /if \(hiddenTest\.has\(m\.host_athlete_id\)\) return \[\];/],
      ['app/api/runs/meetups/[id]/route.ts', /if \(hidden\.has\(m\.host_athlete_id\)\) return null;/],
      ['app/api/runs/meetups/group-runs/route.ts', /if \(hidden\.has\(m\.host_athlete_id\)\) return \[\];/],
      ['app/api/events/[id]/registrations/route.ts', /filter\(\(r\) => !hidden\.has\(r\.athlete_id\)\)/],
      ['app/api/attendance/lineup/route.ts', /!hidden\.has\(r\.athlete_id\)/],
      ['lib/feed/birthday-publish.ts', /!testIds\.has\(a\.id\)/],
      ['app/api/club/upcoming/route.ts', /!testIds\.has\(a\.id\)/],
      ['app/api/photos/tags/route.ts', /!hidden\.has\(r\.athlete_id\) && !\(r\.tagged_by && hidden\.has\(r\.tagged_by\)\)/],
      ['app/api/photos/route.ts', /hidden\.has\(f\.athlete_id\) \? \{ \.\.\.f, athlete_id: null, athletes: null \}/],
      ['app/api/race-live/[eventId]/route.ts', /withoutOptedOut\(g\.board, sees \? \[\] : testHidden, caller\.athleteId\)/],
      ['app/api/race-live/[eventId]/results/route.ts', /!testIds\.has\(r\.athleteId\) \|\| r\.athleteId === caller\.athleteId/],
    ];
    for (const [file, pin] of surfaces) expect(read(file), file).toMatch(pin);
  });
});
