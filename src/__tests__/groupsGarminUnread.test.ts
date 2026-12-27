// GET /api/groups: a watch lookup that failed is said (`garminUnread`), and that answer is not kept for the next reader.
import { beforeEach, expect, it, vi } from 'vitest';

let broken = false;
const people = [{ id: 'a1', name: 'Runner One', email: 'one@example.test', status: 'active', data_source: 'garmin', avatar_url: null }];
function builder(table: string) {
  let garmin = false;
  const b: Record<string, unknown> = {};
  for (const k of ['select', 'eq', 'order', 'in', 'limit', 'range', 'is', 'or', 'neq']) b[k] = () => b;
  b.not = (c: string) => { garmin = c === 'garmin_auth'; return b; };
  b.then = (res: (v: unknown) => void) => res(garmin && broken
    ? { data: null, error: { code: '57014', message: 'timeout' } }
    : { data: table === 'groups' ? [{ id: 'g1', name: 'Pack 1', pace_profile: {}, created_at: '2026-01-01', athletes: people }] : garmin ? [{ id: 'a1' }] : [], error: null });
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: builder }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 's', isStaff: true } }) }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), testAccountIds: async () => new Set() }));
const { GET } = await import('@/app/api/groups/route');
const get = async () => (await GET(new Request('http://x/api/groups'))).json();
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

it('not read: the list stays, marked; the next read asks again and has no mark', async () => {
  broken = true;
  const first = await get();
  expect(first).toMatchObject({ garminUnread: true, groups: [{ athletes: [{ id: 'a1', hasGarmin: false }] }] });
  broken = false;
  const second = await get();
  expect(second.groups[0].athletes[0].hasGarmin).toBe(true);
  expect(second).not.toHaveProperty('garminUnread');
});
