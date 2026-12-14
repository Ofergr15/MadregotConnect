import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * S2: /api/athletes/notification-prefs and the `group_chat` switch (flag group_chat_notif_kind).
 * Off = the answer and the accepted categories exactly as before; on = `group_chat` is listed
 * (inheriting `teammates` while unset) and can be written.
 */

const ME = uid();

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r),
  mayActFor: (c: { athleteId: string }, id: string) => c.athleteId === id,
}));

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET, PUT } = await import('@/app/api/athletes/notification-prefs/route');
const get = async () => (await GET(new Request(`http://x/api/athletes/notification-prefs?athleteId=${ME}`))).json();
const put = (body: unknown) => PUT(new Request('http://x/api/athletes/notification-prefs', { method: 'PUT', body: JSON.stringify(body) }));
const saved = () => db.tables.athletes.find((a) => a.id === ME)!.notification_prefs;
const flagOn = () => db.tables.feature_enablements.push({ feature: 'group_chat_notif_kind', scope_type: 'club', scope_id: '*', enabled: true });

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'role', 'notification_prefs'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    },
  });
  db.tables.athletes.push({ id: ME, role: 'runner', notification_prefs: { teammates: false } });
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: ME } });
});

describe('group_chat switch, flag off', () => {
  it('GET has no group_chat key', async () => {
    expect((await get()).prefs).not.toHaveProperty('group_chat');
  });
  it('PUT group_chat is a 400 and writes nothing', async () => {
    expect((await put({ athleteId: ME, category: 'group_chat', enabled: true })).status).toBe(400);
    expect(saved()).toEqual({ teammates: false });
  });
  it('PUT of an old category answers without group_chat', async () => {
    const res = await put({ athleteId: ME, category: 'coach', enabled: false });
    expect(res.status).toBe(200);
    expect((await res.json()).prefs).not.toHaveProperty('group_chat');
  });
});

describe('group_chat switch, flag on', () => {
  beforeEach(flagOn);
  it('GET lists it, inheriting the member\'s teammates while unset', async () => {
    expect((await get()).prefs.group_chat).toBe(false);
  });
  it('PUT writes it on its own, and teammates is untouched', async () => {
    const res = await put({ athleteId: ME, category: 'group_chat', enabled: true });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.prefs.group_chat).toBe(true);
    expect(body.prefs.teammates).toBe(false);
    expect(saved()).toEqual({ teammates: false, group_chat: true });
  });
});
