import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { CLUB_SCOPE_ID } from '@/lib/features/flags';

/**
 * F-13: an alert routed to a role reaches everybody who holds it, "academy manager" can be chosen, and an academy send
 * that failed raises the delivery alert. All of it behind `routed_alerts_all_roles`: off = exactly as before.
 */
let db: ReturnType<typeof createMemoryDb>;
let failing = '';
let person: (id: string, role: string, extra_roles?: string[], o?: object) => void;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'admin', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false } }),
}));
const notifyStaff = vi.hoisted(() => vi.fn(async (_o: Record<string, unknown>) => ({ recipients: 1, sent: 1 })));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff }));

const { recipientsForKind, rolesForKind } = await import('@/lib/notifications/routing');
const { alertAcademyWatchFailed } = await import('@/lib/academy/watch-failed-alert');
const { GET, PUT } = await import('@/app/api/admin/notifications/route');

const SWITCH = 'routed_alerts_all_roles';
const turn = (enabled: boolean, scope: object = {}) =>
  db.tables.feature_enablements.push({ feature: SWITCH, scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled, ...scope });
const route = (role: string, enabled = true) => db.tables.notification_routing.push({ kind: 'feedback_alert', role, enabled });
const put = (role: string) => PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ kind: 'feedback_alert', role, enabled: true }) }));
const screen = async () => {
  const body = await (await GET(new Request('http://x'))).json();
  return { roles: body.roles, sends: body.kinds.find((k: { kind: string }) => k.kind === 'feedback_alert').recipients.map((r: { id: string }) => r.id) };
};

beforeEach(() => {
  notifyStaff.mockClear();
  failing = '';
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'email', 'role', 'extra_roles', 'notification_prefs', 'approved', 'status', 'is_super_user', 'is_youth'],
      notification_routing: ['kind', 'role', 'enabled', 'updated_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      push_subscriptions: ['id', 'athlete_id'],
    },
    fail: (q) => (failing && (q.columns?.includes(failing) || q.filters.some((f) => f.startsWith(failing))) ? { code: '57014', message: 'timeout' } : null),
    unique: { notification_routing: [['kind', 'role']] },
  });
  person = (id: string, role: string, extra_roles: string[] = [], o: object = {}) => db.tables.athletes.push({ id, name: id, email: `${id}@x`, role, extra_roles, notification_prefs: null, approved: true, status: 'active', is_youth: false, ...o });
  person('admin', 'admin');
  person('both', 'coach', ['academy_coach']);
  person('academy', 'academy_coach', ['academy_manager']);
  person('manager', 'runner', ['academy_manager']);
  person('runner', 'runner');
});

describe('with the switch off, which is how it ships', () => {
  it.each([['no row', () => {}], ['a row for one person', () => turn(true, { scope_type: 'athlete', scope_id: 'admin' })], ['the table cannot be read', () => { delete (db.tables as Record<string, unknown>).feature_enablements; }]])(
    'the main role decides, and nobody new is told (%s)', async (_w, set) => {
      set();
      route('academy_coach'); route('academy_manager');
      expect(await recipientsForKind('feedback_alert')).toEqual(['academy']);
      expect(await rolesForKind('feedback_alert')).toEqual(['academy_coach']);
      const s = await screen();
      expect(s.roles.map((r: { role: string }) => r.role)).toEqual(['admin', 'coach', 'academy_coach']);
      expect(s.sends).toEqual(['academy']);
      expect((await put('academy_manager')).status).toBe(400);
      await alertAcademyWatchFailed({ about: 'w', failed: 2, total: 3 });
      expect(notifyStaff).not.toHaveBeenCalled();
    });
});

describe('with the switch on', () => {
  beforeEach(() => turn(true));

  it('a coach whose main role is club coach gets the academy coaches\' alert', async () => {
    route('academy_coach');
    expect((await recipientsForKind('feedback_alert'))!.sort()).toEqual(['academy', 'both']);
  });

  it('the academy manager can be chosen, and is found; nobody is told twice', async () => {
    expect((await put('academy_manager')).status).toBe(200);
    expect((await put('academy_coach')).status).toBe(200);
    expect((await recipientsForKind('feedback_alert'))!.sort()).toEqual(['academy', 'both', 'manager']);
  });

  it('the screen lists the people a send reaches', async () => {
    route('academy_manager'); route('academy_coach');
    const s = await screen();
    expect([...s.sends].sort()).toEqual((await recipientsForKind('feedback_alert'))!.sort());
    expect(s.roles).toContainEqual({ role: 'academy_manager', people: 2 });
  });

  it('nobody under 21 and nobody whose access was closed is added, on the send and on the screen', async () => {
    person('young', 'runner', ['academy_manager'], { is_youth: true });
    person('u21', 'runner', ['academy_manager', 'u21']);
    person('gone', 'runner', ['academy_manager'], { status: 'removed' });
    route('academy_manager');
    expect((await recipientsForKind('feedback_alert'))!.sort()).toEqual(['academy', 'manager']);
    expect((await screen()).sends.sort()).toEqual(['academy', 'manager']);
  });

  it('who may be added could not be read: the main roles alone, as with the switch off', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    route('academy_coach');
    failing = 'is_youth';
    expect(await recipientsForKind('feedback_alert')).toEqual(['academy']);
  });

  it('the extra roles could not be read: said, and the main roles are told', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    route('academy_coach');
    failing = 'extra_roles=ov';
    const missed = vi.fn();
    expect(await recipientsForKind('feedback_alert', undefined, missed)).toEqual(['academy']);
    expect(missed).toHaveBeenCalledTimes(1);
    expect(said.mock.calls.at(-1)![0]).toContain('extra roles not read');
    said.mockRestore();
  });

  it('a role that is off stays off, and a runner row is still nobody', async () => {
    route('academy_manager', false); route('runner');
    expect(await recipientsForKind('feedback_alert')).toEqual([]);
  });

  it('an academy send that failed raises the delivery alert, one per send; none that failed, no alert', async () => {
    await alertAcademyWatchFailed({ about: 't1', failed: 0, total: 3 });
    expect(notifyStaff).not.toHaveBeenCalled();
    await alertAcademyWatchFailed({ about: 't1', failed: 1, total: 3 });
    expect(notifyStaff).toHaveBeenCalledTimes(1);
    expect(notifyStaff.mock.calls[0][0]).toMatchObject({ kind: 'workout_delivery_failed', tag: 'academy-delivery-failed-t1', pushOnly: true });
  });

  it('an alert that cannot be sent never fails the save', async () => {
    notifyStaff.mockRejectedValueOnce(new Error('down'));
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
    await expect(alertAcademyWatchFailed({ about: 't1', failed: 1, total: 1 })).resolves.toBeUndefined();
  });
});
