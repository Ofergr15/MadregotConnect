import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ denied: null as Response | null }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireMember: async () => h.denied }));
import { GET } from '@/app/api/shelters/route';
import { currentShelters, forgetShelters } from '@/lib/shelters/server';
import snapshot from '@/lib/shelters/snapshot.json';

const feature = (i: number) => ({ attributes: { UniqueId: `c${i}`, t_sug: 'מקלט', shem: `${i}`, pail: 'כשיר לשימוש', is_open: 'כן', opening_times: 'נפתח אוטומטית' }, geometry: { x: 34.78, y: 32.08 } });
const city = (n: number) => vi.fn(async () => Response.json({ features: Array.from({ length: n }, (_, i) => feature(i)) }));
const ask = async () => (await GET(new Request('https://x.test/api/shelters'))).json();

beforeEach(() => { h.denied = null; forgetShelters(); vi.restoreAllMocks(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('GET /api/shelters', () => {
  it('needs a session', async () => {
    h.denied = new Response(null, { status: 401 });
    expect((await GET(new Request('https://x.test/api/shelters'))).status).toBe(401);
  });
  it("gives the city's list and asks the city once for everybody", async () => {
    const f = city(200); vi.stubGlobal('fetch', f);
    const [a] = await Promise.all([ask(), ask()]);
    expect([a.source, a.shelters.length, f.mock.calls.length]).toEqual(['city', 200, 1]);
  });
  it.each([['empty', city(0)], ['down', vi.fn(async () => { throw new Error('x'); })], ['refusing', vi.fn(async () => new Response('', { status: 503 }))]])(
    'the city is %s: the saved copy, not an error', async (_n, f) => {
      vi.stubGlobal('fetch', f);
      const a = await ask();
      expect([a.source, a.at, a.shelters.length]).toEqual(['saved', snapshot.at, snapshot.shelters.length]);
    });
  it('after a good answer, a bad one keeps the good one and its time', async () => {
    vi.stubGlobal('fetch', city(200));
    const good = await currentShelters(1_000_000);
    vi.stubGlobal('fetch', city(0));
    expect(await currentShelters(1_000_000 + 11 * 60_000)).toEqual(good);
  });
});
