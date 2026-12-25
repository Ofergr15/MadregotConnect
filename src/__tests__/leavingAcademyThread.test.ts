import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { failingReads } from './helpers/failing-reads';
import { createMemoryDb } from './helpers/memory-db';

/** Leaving the academy takes the coaches out of the trainee's shared conversation, as a change of coaches does. */

const h = vi.hoisted(() => ({ down: null as Error | null, removed: [] as string[][], calls: [] as string[] }));
const channel = new Proxy({}, { get: (_t, k: string) => async (ids?: string[]) => {
  h.calls.push(k);
  if (k !== 'removeMembers') return {};
  if (h.down) throw h.down;
  h.removed.push([...ids!].sort());
  return {};
} });
vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', getStreamServerClient: () => ({ channel: () => channel }), upsertStreamUsersFromAthletes: async () => {} }));

const { applyAcademyMembership } = await import('@/lib/academy/membership-server');

let db: ReturnType<typeof createMemoryDb>;
let error: ReturnType<typeof vi.spyOn>;
const me = () => db.tables.athletes.find((a) => a.id === 'a1')!;

beforeEach(() => {
  Object.assign(h, { down: null, removed: [], calls: [] });
  vi.stubEnv('STREAM_API_KEY', 'k'); vi.stubEnv('STREAM_API_SECRET', 's');
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  db = createMemoryDb({ schema: {
    athletes: ['id', 'academy_joined_on', 'academy_coach_id', 'role', 'extra_roles', 'is_super_user'],
    academy_coach_history: ['id', 'athlete_id', 'coach_id', 'started_on', 'ended_on', 'reason', 'created_at'],
    academy_slots: ['id', 'athlete_id', 'active_to'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    academy_test_invitations: ['id', 'athlete_id', 'status', 'reminder_before_id', 'reminder_after_id', 'updated_at'],
    scheduled_notifications: ['id', 'status'],
  } });
  const person = (id: string, o: object = {}) => db.tables.athletes.push({ id, academy_coach_id: null, role: 'athlete', extra_roles: [], is_super_user: false, ...o });
  person('a1', { academy_coach_id: 'lead' }); person('lead'); person('second'); person('boss', { role: 'admin' });
  for (const coach_id of ['lead', 'second', 'boss']) db.tables.academy_trainee_coaches.push({ athlete_id: 'a1', coach_id });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it('every coach leaves; one who is also an admin stays in the manager seat, nobody is added and nothing in the chat is deleted', async () => {
  await applyAcademyMembership(db.client as never, 'a1', false);
  expect(h.removed).toEqual([['lead', 'second']]);
  expect(h.calls).toEqual(['removeMembers']);
  expect(error).not.toHaveBeenCalled();
});

it('Stream is down: the trainee has left all the same, and it is logged', async () => {
  h.down = new Error('stream down');
  await expect(applyAcademyMembership(db.client as never, 'a1', false)).resolves.toBeUndefined();
  expect(me().academy_coach_id).toBeNull();
  expect(db.tables.academy_trainee_coaches).toEqual([]);
  expect(error).toHaveBeenCalledTimes(1);
});

it('they never had a conversation: none is opened, and it is no failure', async () => {
  h.down = Object.assign(new Error('does not exist'), { code: 16 });
  await applyAcademyMembership(db.client as never, 'a1', false);
  expect(h.calls).toEqual(['removeMembers']);
  expect(error).not.toHaveBeenCalled();
});

it('who sits in the manager seat was not read: nobody is taken out, and it is logged', async () => {
  await applyAcademyMembership(failingReads(db.client as never, (t, calls) => t === 'athletes' && calls.some(([m, a]) => m === 'eq' && a[0] === 'role')) as never, 'a1', false);
  expect(h.calls).toEqual([]);
  expect(error).toHaveBeenCalledTimes(1);
  expect(db.tables.academy_trainee_coaches).toEqual([]);
});

it('the coaches were not read: tried again, and then logged; the trainee has left', async () => {
  let failures = 1;
  const flaky = () => failingReads(db.client as never, (t, calls) => t === 'academy_trainee_coaches' && calls.some(([m]) => m === 'select') && failures-- > 0);
  await applyAcademyMembership(flaky() as never, 'a1', false);
  expect(h.removed).toEqual([['lead', 'second']]);
  db.tables.academy_trainee_coaches.push({ athlete_id: 'a1', coach_id: 'lead' });
  h.removed = []; failures = 2;
  await applyAcademyMembership(flaky() as never, 'a1', false);
  expect([h.removed, db.tables.academy_trainee_coaches]).toEqual([[], []]);
  expect(error.mock.calls.filter(([m]: unknown[]) => String(m).includes('thread membership'))).toHaveLength(1);
});

it('somebody with no coach, or joining: the chat is not touched', async () => {
  await applyAcademyMembership(db.client as never, 'boss', false);
  await applyAcademyMembership(db.client as never, 'a1', true);
  expect(h.calls).toEqual([]);
});
