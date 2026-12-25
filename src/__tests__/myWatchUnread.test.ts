// "Is it on my watch?" when what was delivered could not be read: an error, never "not sent". Synthetic runner, nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rows = vi.hoisted(() => ({ answer: { data: [] as unknown[] | null, error: null as unknown } }));
const db = vi.hoisted(() => ({
  from: () => {
    const q: Record<string, unknown> = {};
    for (const k of ['select', 'eq', 'in', 'gte', 'lte', 'is', 'or', 'order', 'limit']) q[k] = () => q;
    q.maybeSingle = async () => ({ data: null, error: null });
    q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(rows.answer).then(ok, no);
    return q;
  },
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/auth-session', () => ({ requireAthlete: async () => ({ ok: true, user: { athleteId: 'a' } }), authError: () => new Response(null, { status: 401 }) }));
const athlete = { id: 'a', name: 'A', garmin_auth: { t: 1 }, group_id: 'g' };
vi.mock('@/lib/watch/own-week', () => ({
  loadOwnWeek: async () => ({ supabase: db, weekStartDate: '2026-12-20', athlete, plan: { id: 'p' }, ownOnly: false }),
  providerFor: async () => 'garmin',
  pushOwnWeek: async () => ({ status: 'ok', provider: 'garmin', weekStartDate: '2026-12-20' }),
}));
vi.mock('@/lib/watch/missing', () => ({ missingForAthletes: async () => new Map() }));

const { GET, POST } = await import('@/app/api/my-watch/route');
const get = () => GET(new Request('http://x'));
const post = () => POST(new Request('http://x', { method: 'POST', body: '{}' }));
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); rows.answer = { data: [], error: null }; });

describe('GET and POST /api/my-watch', () => {
  it('deliveries that were not read are an error', async () => {
    rows.answer = { data: null, error: { code: '57014', message: 'timeout' } };
    expect((await get()).status).toBe(500);
    // The week went out: an error leaves the app at "not known", where an empty answer said "not sent".
    expect((await post()).status).toBe(500);
  });
  it('none, when they were read, is still "nothing confirmed"', async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ onWatch: [], days: {}, garminConnected: true, hasPlan: true });
  });
  it('a confirmed day is on the watch', async () => {
    rows.answer = { data: [{ workout_date: '2026-12-22', created_at: '2026-12-20T18:00:00Z', device_confirmed_at: null }], error: null };
    expect((await (await get()).json()).onWatch).toEqual(['2026-12-22']);
  });
});
