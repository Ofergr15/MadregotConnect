// Who the club managers are could not be read. The roles screen gets an error and nothing is saved: one name written over
// a list that was not read takes the page away from all the others. Synthetic people; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

const K = '11111111-1111-4111-8111-111111111111';
let db: ReturnType<typeof createMemoryDb>;
let failRead = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { email: 'boss@x', isSuperUser: true, canApprove: true, isStaff: true, athleteId: 'boss', role: 'admin', roles: ['admin'] } }),
}));
const push = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: push }));

const row = () => db.tables.app_settings.find((r) => r.key === 'club_managers');
const ids = () => JSON.parse(String(row()!.value));
const save = async (body: object) => {
  const { PUT } = await import('@/app/api/admin/roles/route');
  return PUT(new Request('http://x/api/admin/roles', { method: 'PUT', body: JSON.stringify({ athleteId: K, roles: [], ...body }) }));
};
const list = async () => (await import('@/app/api/admin/roles/route')).GET(new Request('http://x/api/admin/roles'));

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  push.mockClear(); failRead = false;
  db = createMemoryDb({
    fail: (q) => (failRead && q.table === 'app_settings' && q.op === 'select' && JSON.stringify(q.filters).includes('club_managers') ? { message: 'timeout', code: '57014' } : null),
    schema: {
      app_settings: ['key', 'value', 'updated_at'], notification_deliveries: ['athlete_id', 'kind', 'created_at', 'tag', 'status'],
      athletes: ['id', 'coach_id', 'name', 'email', 'avatar_url', 'status', 'role', 'extra_roles', 'is_academy', 'is_core_runner', 'is_story_editor', 'academy_coach_id'],
    },
  });
  db.tables.athletes.push({ id: K, coach_id: COACH_ID, name: 'Dana', status: 'active', role: 'runner', extra_roles: [], is_academy: false, is_core_runner: false, is_story_editor: false });
  db.tables.app_settings.push({ key: 'club_managers', value: JSON.stringify(['m1', 'm2']), updated_at: null });
});

describe('the roles screen', () => {
  it('not read: saving is an error; no manager and no role changes, and nobody is told', async () => {
    failRead = true;
    expect((await save({ roles: ['coach'], clubManager: true })).status).toBe(500);
    expect(ids()).toEqual(['m1', 'm2']);
    expect(db.tables.athletes[0]).toMatchObject({ role: 'runner', extra_roles: [] });
    expect(db.log.filter((q) => q.op !== 'select')).toEqual([]);
    expect(push).not.toHaveBeenCalled();
  });
  it('a save that does not touch the managers does not need the list', async () => {
    failRead = true;
    expect((await save({ coreRunner: true })).status).toBe(200);
    expect(ids()).toEqual(['m1', 'm2']);
  });
  it('a list that is stored but unreadable is not written over', async () => {
    row()!.value = '{"m1":true}';
    expect((await save({ clubManager: true })).status).toBe(500);
    expect(row()!.value).toBe('{"m1":true}');
  });
  it('a save reads the list fresh, not the one remembered for a minute', async () => {
    const { clubManagers } = await import('@/lib/club-numbers/access');
    expect(await clubManagers(db.client as never)).toEqual(['m1', 'm2']);
    row()!.value = JSON.stringify(['m1', 'm3']); // another admin, on another server
    expect((await save({ clubManager: true })).status).toBe(200);
    expect(ids()).toEqual(['m1', 'm3', K]);
    expect((await save({ clubManager: false })).status).toBe(200);
    expect(ids()).toEqual(['m1', 'm3']);
  });
  it('nothing stored yet: the first manager is saved', async () => {
    db.tables.app_settings.length = 0;
    expect((await save({ clubManager: true })).status).toBe(200);
    expect(ids()).toEqual([K]);
  });
  it('the list is an error too: shown without the switch, the next save of the app takes it away', async () => {
    row()!.value = JSON.stringify([K]);
    failRead = true;
    expect((await list()).status).toBe(500);
    failRead = false;
    expect((await (await list()).json()).people[0]).toMatchObject({ id: K, clubManager: true });
  });
});

describe('who sees the numbers', () => {
  it('not read: nobody is let in, and the failure is not remembered', async () => {
    const { mayViewNumbers } = await import('@/lib/club-numbers/access');
    const m1 = { isSuperUser: false, role: 'runner', roles: ['runner'], athleteId: 'm1' };
    failRead = true;
    expect(await mayViewNumbers(db.client as never, m1)).toBe(false);
    failRead = false;
    expect(await mayViewNumbers(db.client as never, m1)).toBe(true);
    expect(await mayViewNumbers(db.client as never, { ...m1, athleteId: K })).toBe(false);
  });
});
