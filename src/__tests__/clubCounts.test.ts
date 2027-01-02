// The numbers the monitoring screen reads from Sentry: counts alone, nothing about a person. FIXTURE rows only.
import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

let broken = '';
const db = createMemoryDb({ fail: (q) => (q.table === broken ? { message: 'timeout' } : null), schema: {
  athletes: ['id', 'coach_id', 'name', 'email', 'status', 'approved', 'first_seen_at', 'last_seen_at', 'garmin_auth', 'is_test_account'],
  athlete_devices: ['id', 'athlete_id', 'app_version', 'last_seen_at', 'revoked_at'],
  client_events: ['id', 'athlete_id', 'kind', 'app_version', 'created_at'],
  signup_requests: ['id', 'email', 'status', 'created_at'],
} });
const lines: string[] = [];
vi.mock('@sentry/nextjs', () => ({ logger: { info: (m: string) => lines.push(m) }, flush: async () => true }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/push', () => ({ pushReach: async (ids: string[]) => new Map(ids.filter((i) => i === 'ana').map((i) => [i, { devices: 1, iphone: true }])) }));

const { clubCounts, reportClubCounts } = await import('@/lib/monitor/club-counts');
const NOW = new Date('2027-01-01T09:00:00Z');
const person = (id: string, over: object = {}) => ({
  id, coach_id: COACH_ID, name: `name-${id}`, email: `${id}@x.test`, status: 'active', approved: true,
  first_seen_at: '2026-10-01T09:00:00Z', last_seen_at: '2026-12-30T09:00:00Z', garmin_auth: null, is_test_account: false, ...over,
});

beforeEach(() => {
  broken = ''; lines.length = 0;
  db.tables.athletes = [
    // 22:30 UTC is already 1.1 in Israel.
    person('ana', { first_seen_at: '2026-12-31T22:30:00Z', last_seen_at: '2027-01-01T08:00:00Z', garmin_auth: {} }),
    person('ben'), person('cal', { first_seen_at: null, last_seen_at: null }),
    person('waits', { approved: false }), person('gone', { status: 'removed' }), person('tester', { is_test_account: true, garmin_auth: {} }),
  ];
  db.tables.athlete_devices = [
    { id: '1', athlete_id: 'ana', app_version: '2.41.505', last_seen_at: '2026-12-01T00:00:00Z', revoked_at: null },
    { id: '2', athlete_id: 'ana', app_version: '2.41.506(55)', last_seen_at: '2027-01-01T00:00:00Z', revoked_at: null },
    { id: '3', athlete_id: 'ben', app_version: "Ben's phone", last_seen_at: '2027-01-01T00:00:00Z', revoked_at: null },
    { id: '5', athlete_id: 'ana', app_version: '2.41.506(x)', last_seen_at: '2026-12-30T00:00:00Z', revoked_at: null },
    { id: '4', athlete_id: 'tester', app_version: '9.9', last_seen_at: '2027-01-01T00:00:00Z', revoked_at: null },
  ];
  // No notifications on this one: known by the opening alone.
  db.tables.client_events = [{ id: 'e1', athlete_id: 'cal', kind: 'app_open', app_version: '57', created_at: '2027-01-01T08:00:00Z' }, { id: 'e2', athlete_id: 'tester', kind: 'app_open', app_version: '58', created_at: '2027-01-01T08:00:00Z' }];
  db.tables.signup_requests = [
    { id: 's1', email: 'a@x.test', status: 'pending', created_at: '2026-12-31T22:30:00Z' },
    { id: 's2', email: 'b@x.test', status: 'approved', created_at: '2027-01-01T07:00:00Z' },
    { id: 's3', email: 'c@x.test', status: 'pending', created_at: '2026-12-31T20:00:00Z' },
  ];
});

it('counts members by the Israeli day, without test accounts, removed people and whoever waits', async () => {
  expect(await clubCounts(db.client as never, NOW)).toEqual({
    members: 3, joined_today: 1, active_today: 1, active_week: 2, never_opened: 1, garmin: 1, push: 1,
    signups_today: 2, signups_waiting: 2, app_versions: '57:1,55:1',
  });
});
it('one line, numbers and versions alone', async () => {
  await reportClubCounts(db.client as never);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/^club_counts \{/);
  for (const [k, v] of Object.entries(JSON.parse(lines[0].slice('club_counts '.length)))) expect(k === 'app_versions' ? /^[\d.+:,]*$/.test(String(v)) : typeof v === 'number').toBe(true);
});
it.each(['athletes', 'athlete_devices', 'client_events', 'signup_requests'])('%s not read: no line at all, and nothing is thrown', async (t) => {
  broken = t;
  await reportClubCounts(db.client as never);
  expect(lines).toEqual([]);
});
