import { beforeEach, expect, it, vi } from 'vitest';
import { ID, ME, ROLES, state, type RoleName } from './helpers/roleGateMatrix';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * Who may have a week read from a text or a photo, and whose week they may then save. The academy manager reads for an academy trainee; the
 * route takes no trainee, answers with what was read and writes nothing. The real gates; the model and the database are fakes. Made-up people.
 */
const db = createMemoryDb({ schema: { athletes: ['id', 'name', 'email', 'role', 'extra_roles', 'status', 'is_academy', 'coach_id', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec'], academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'] } });
const read = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth-session', async (orig) => (await import('./helpers/roleGateMatrix')).authSessionMock(orig as () => Promise<Record<string, unknown>>));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/academy/one-line-reader', async () => ({ lineReader: async () => (await import('@/lib/academy/line-reader')).LIVE_READER }));
vi.mock('@/lib/ai/parser', () => ({ EmptyParseError: class extends Error {}, ParseTimeoutError: class extends Error {}, parseWorkoutPlan: read }));

const { POST } = await import('@/app/api/parse-workout/route');
const { gate } = await import('@/lib/plan-builder/route-helpers');

/** As a manager's session is: the primary role stays the member's. */
const PEOPLE = { ...ROLES, managerOnly: { ...ROLES.runner, roles: ['runner', 'academy_manager'], isStaff: true } };
type Who = RoleName | 'managerOnly';
const as = (who: Who) => { state.user = PEOPLE[who]; };
const parse = async (body: object) => (await POST(new Request('http://x/api/parse-workout', { method: 'POST', body: JSON.stringify(body) }) as never)).status;
const saves = async () => (await gate(new Request(`http://x/api/plan-builder/weeks/2026-12-27?athleteId=${ID}`, { method: 'PUT' }))).denied?.status ?? 200;

beforeEach(() => {
  read.mockReset().mockResolvedValue({ workouts: [] });
  db.tables.athletes = [{ id: ID, name: 'a trainee', email: 't@x.test', role: 'runner', extra_roles: null, status: 'active', is_academy: true, coach_id: COACH_ID, academy_coach_id: null }];
  db.tables.academy_trainee_coaches = [];
});

it.each<[Who, number, number]>([
  ['runner', 403, 403], ['core', 403, 403], ['approver', 403, 403],
  ['coach', 200, 403], ['academyCoach', 200, 403], // not this trainee's coach
  ['academyManager', 200, 200], ['managerOnly', 200, 200], ['admin', 200, 200], ['super', 200, 200],
])('%s: reading a text or a photo %i, saving this trainee’s week %i', async (who, reads, week) => {
  as(who);
  const before = JSON.stringify(db.tables);
  expect([await parse({ text: 'run' }), await parse({ image: 'AAAA' }), await saves()]).toEqual([reads, reads, week]);
  expect([read.mock.calls.length, JSON.stringify(db.tables)]).toEqual([reads === 200 ? 2 : 0, before]);
});

it('this trainee’s own academy coach: both', async () => {
  db.tables.athletes[0].academy_coach_id = ME; as('academyCoach');
  expect([await parse({ text: 'run' }), await saves()]).toEqual([200, 200]);
});

it('a club runner’s own week: not for the manager either', async () => {
  db.tables.athletes[0].is_academy = false; as('managerOnly');
  expect(await saves()).toBe(403);
});
