import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID, SUPER_USER_EMAIL } from '@/lib/constants';

/**
 * S66 (B13): a perk for core runners is pushed only to those GET /api/perks shows it to: core runners, staff and the
 * super user. It used to go to the whole club, whose members then found nothing. Synthetic data only.
 */
let db: ReturnType<typeof createMemoryDb>;
let inboxOn = false;
const sendNotification = vi.fn(async (..._a: unknown[]) => ({}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => ({ ok: true, user: { isStaff: true, athleteId: 'admin' } }),
}));
vi.mock('@/lib/notifications/send', () => ({
  sendNotification: (...a: unknown[]) => sendNotification(...a),
  broadcastInboxOn: async () => inboxOn,
}));

const { POST } = await import('@/app/api/admin/perks/route');
const { PATCH } = await import('@/app/api/admin/perks/[id]/route');
/** With the message asked for: these tests are about who gets it. */
const create = (tier?: string, notify = true) => POST(new Request('http://x/api/admin/perks', {
  method: 'POST', body: JSON.stringify({ sponsorName: 'Sponsor', titleHe: 'x', titleEn: 'x', ...(tier ? { tier } : {}), notify }),
}));

const PERKS = ['id', 'sponsor_name', 'title_he', 'title_en', 'description_he', 'description_en', 'discount_code', 'redeem_url', 'image_url', 'sort_order', 'created_by', 'tier'];
const ATHLETES = ['id', 'email', 'role', 'extra_roles', 'is_core_runner', 'is_super_user', 'coach_id'];
const seed = (athletes = ATHLETES, perks = PERKS) => {
  db = createMemoryDb({ schema: { club_perks: perks, athletes }, defaults: { club_perks: () => ({ id: 'p1' }) } });
  const add = (id: string, o: Record<string, unknown> = {}) =>
    db.tables.athletes.push({ id, email: `${id}@example.test`, role: 'runner', extra_roles: [], is_core_runner: false, is_super_user: false, coach_id: COACH_ID, ...o });
  add('plain');
  add('no-role', { role: null });
  add('core', { is_core_runner: true });
  add('core-old', { role: 'core_runner' });
  add('coach', { role: 'coach' });
  add('extra-coach', { extra_roles: ['academy_coach'] });
  add('owner', { email: SUPER_USER_EMAIL });
  add('super', { is_super_user: true });
  add('club-account', { role: 'admin', is_core_runner: true });
  add('other-club', { is_core_runner: true, coach_id: 'someone-else' });
};
const call = () => sendNotification.mock.calls[0] as unknown as [string, string[] | { audience: string }, { pushOnly?: boolean; url: string }];

beforeEach(() => { seed(); inboxOn = false; sendNotification.mockClear(); vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('POST /api/admin/perks: who is told', () => {
  it('a core perk: only those who may see it, and not the club account, which no club push reaches', async () => {
    expect((await create('core_runner')).status).toBe(200);
    expect(call()[0]).toBe('perk_new');
    expect([...(call()[1] as string[])].sort()).toEqual(['coach', 'core', 'core-old', 'extra-coach', 'owner', 'super']);
    expect(call()[2]).toMatchObject({ pushOnly: true, url: '/dashboard/benefits?perk=p1' });
  });

  it.each([undefined, false, 'true', 1])('tells nobody unless the person adding it asked (notify: %s)', async (notify) => {
    const res = await POST(new Request('http://x/api/admin/perks', { method: 'POST', body: JSON.stringify({ sponsorName: 'Sponsor', titleHe: 'x', titleEn: 'x', notify }) }));
    expect(res.status).toBe(200);
    expect(db.tables.club_perks).toHaveLength(1);
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('writes inbox rows only when club broadcasts do', async () => {
    inboxOn = true;
    await create('core_runner');
    expect(call()[2].pushOnly).toBe(false);
  });

  it.each([undefined, 'all'])('a perk for everybody (%s) still goes to the club', async (tier) => {
    await create(tier);
    expect(call()[1]).toEqual({ audience: 'all' });
  });

  it('members that cannot be read: the perk is saved and nobody is told', async () => {
    seed(['id']);
    expect((await create('core_runner')).status).toBe(200);
    expect(db.tables.club_perks).toHaveLength(1);
    expect(sendNotification).not.toHaveBeenCalled();
  });
});

describe('a database that cannot say "core runners only"', () => {
  const NO_TIER = [...PERKS, 'active'].filter((c) => c !== 'tier');
  const edit = (body: object) => PATCH(new Request('http://x/api/admin/perks/p1', { method: 'PATCH', body: JSON.stringify(body) }), { params: Promise.resolve({ id: 'p1' }) });
  beforeEach(() => seed(ATHLETES, NO_TIER));

  it('a core perk is refused in words and by code: nothing is saved, nobody is told', async () => {
    const res = await create('core_runner');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ code: 'migration_pending', error: expect.stringContaining('Nothing was saved') });
    expect(db.tables.club_perks).toEqual([]);
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('nor is one made core by an edit: the rest of the edit is not saved either', async () => {
    db.tables.club_perks.push({ id: 'p1', sponsor_name: 'Before', active: true });
    const res = await edit({ sponsorName: 'After', tier: 'core_runner' });
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe('migration_pending');
    expect(db.tables.club_perks[0].sponsor_name).toBe('Before');
  });

  it('a perk for everybody is saved as before, new or edited', async () => {
    expect((await create('all')).status).toBe(200);
    expect((await edit({ sponsorName: 'After', tier: 'all' })).status).toBe(200);
    expect(db.tables.club_perks[0].sponsor_name).toBe('After');
  });
});
