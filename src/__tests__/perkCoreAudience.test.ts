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
const create = (tier?: string) => POST(new Request('http://x/api/admin/perks', {
  method: 'POST', body: JSON.stringify({ sponsorName: 'Sponsor', titleHe: 'x', titleEn: 'x', ...(tier ? { tier } : {}) }),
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
