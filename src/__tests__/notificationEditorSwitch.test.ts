import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { DRAFTABLE, setContentLevel, type ContentKind, type Level } from '@/lib/access/grants';
import { SUPER_USER_EMAIL } from '@/lib/constants';

/** B27: GET notification-prefs says `editorSwitch` to whoever is sent the `management` pushes without being staff, and to nobody else. */

const ME = uid();
const OTHER = uid();
let caller: { athleteId: string | null; isStaff: boolean; isSuperUser: boolean };
vi.mock('@/lib/auth/self-or-staff', async (original) => ({   // mayActFor is the real one
  ...(await original<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
const swallowed = vi.fn();
vi.mock('@/lib/errors/swallowed', () => ({ noteSwallowed: (...a: unknown[]) => swallowed(...a) }));
let db: ReturnType<typeof createMemoryDb>;
let client: { from: (t: string) => unknown };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client }));
const { GET, PUT } = await import('@/app/api/athletes/notification-prefs/route');
const { filterByCategory } = await import('@/lib/push');

const URL_ = 'http://x/api/athletes/notification-prefs';
const read = async () => (await GET(new Request(`${URL_}?athleteId=${ME}`))).json();
const me = () => db.tables.athletes.find((a) => a.id === ME)!;
const grant = (kind: ContentKind, level: Level) => setContentLevel(db.client as never, { athleteId: ME, kind, level, by: null });

beforeEach(async () => {
  caller = { athleteId: ME, isStaff: false, isSuperUser: false };
  swallowed.mockClear();
  db = createMemoryDb({ schema: {
    athletes: ['id', 'role', 'notification_prefs', 'is_story_editor', 'is_super_user', 'email', 'extra_roles', 'name'],
    app_settings: ['key', 'value', 'updated_at'],
  } });
  client = db.client as never;
  const row = { role: 'runner', notification_prefs: null, is_story_editor: false, is_super_user: false, extra_roles: null, name: 'Test' };
  db.tables.athletes.push({ ...row, id: ME, email: 'me@example.invalid' }, { ...row, id: OTHER, email: 'other@example.invalid', is_story_editor: true });
  await grant('messages', 0);   // the grants are kept for a minute: start from none
});

describe('editorSwitch', () => {
  it('a plain runner has no such key', async () => {
    expect(await read()).not.toHaveProperty('editorSwitch');
  });

  it('the "אינסטגרם" list, a super user by mark or by address', async () => {
    me().is_story_editor = true;
    expect((await read()).editorSwitch).toBe(true);
    Object.assign(me(), { is_story_editor: false, is_super_user: true });
    expect((await read()).editorSwitch).toBe(true);
    Object.assign(me(), { is_super_user: false, email: SUPER_USER_EMAIL });
    expect((await read()).editorSwitch).toBe(true);
  });

  it.each(DRAFTABLE)('a grant that files drafts: %s; not one that only sees or publishes by itself', async (kind) => {
    await grant(kind, 2);
    expect((await read()).editorSwitch).toBe(true);
    for (const level of [1, 3] as const) {
      await grant(kind, level);
      expect(await read(), String(level)).not.toHaveProperty('editorSwitch');
    }
  });

  it.each(['coach', 'academy_coach', 'academy_manager', 'admin'])('%s as an extra role', async (role) => {
    me().extra_roles = [role];
    const body = await read();
    expect(body.isStaff).toBe(false);
    expect(body.editorSwitch).toBe(true);
  });

  it('staff by their main role have their own row', async () => {
    Object.assign(me(), { role: 'coach', is_story_editor: true });
    expect(await read()).not.toHaveProperty('editorSwitch');
  });

  it('a read that failed leaves the key out and the rest of the answer stands', async () => {
    me().is_story_editor = true;
    let n = 0;
    const q: Record<string, unknown> = { then: (_ok: unknown, no: (e: Error) => void) => no(new Error('down')) };
    for (const m of ['select', 'eq', 'maybeSingle']) q[m] = () => q;
    client = { from: (t: string) => (t === 'athletes' && ++n > 1 ? q : (db.client as never as typeof client).from(t)) };
    const body = await read();
    expect(body).not.toHaveProperty('editorSwitch');
    expect(body.prefs.management).toBe(true);
  });

  it.each([
    { athleteId: OTHER, isStaff: true, isSuperUser: false },
    { athleteId: OTHER, isStaff: false, isSuperUser: true },
    { athleteId: null, isStaff: true, isSuperUser: false },
  ])('is part of the answer to the person themselves only: %o', async (who) => {
    me().is_story_editor = true;
    caller = who;
    const body = await read();
    expect(body.prefs.management).toBe(true);
    expect(body).not.toHaveProperty('editorSwitch');
  });

  it('roles that were not read are noted; a database without the column is not an error', async () => {
    const failing = (code: string) => {
      const real = db.client as never as { from: (t: string) => { select: (c: string) => unknown } };
      const q = { eq: () => q, maybeSingle: async () => ({ data: null, error: { code, message: 'extra_roles' } }) };
      client = { from: (t: string) => { const f = real.from(t); return t === 'athletes' ? { select: (c: string) => (c === 'extra_roles' ? q : f.select(c)) } : f; } };
    };
    failing('57014');
    expect(await read()).not.toHaveProperty('editorSwitch');
    expect(swallowed).toHaveBeenCalledWith('notification-prefs.editor-switch', expect.objectContaining({ code: '57014' }));
    swallowed.mockClear();
    failing('42703');
    expect(await read()).not.toHaveProperty('editorSwitch');
    expect(swallowed).not.toHaveBeenCalled();
  });

  it('an old saved "off" is shown as off, stops the push, and can be turned on', async () => {
    Object.assign(me(), { is_story_editor: true, notification_prefs: { management: false } });
    const before = await read();
    expect([before.editorSwitch, before.prefs.management]).toEqual([true, false]);
    expect(await filterByCategory([{ athlete_id: ME }], 'management')).toEqual([]);
    const put = await PUT(new Request(URL_, { method: 'PUT', body: JSON.stringify({ athleteId: ME, category: 'management', enabled: true }) }));
    expect(put.status).toBe(200);
    const after = await read();
    expect([after.editorSwitch, after.prefs.management]).toEqual([true, true]);
    expect(await filterByCategory([{ athlete_id: ME }], 'management')).toEqual([{ athlete_id: ME }]);
  });
});
