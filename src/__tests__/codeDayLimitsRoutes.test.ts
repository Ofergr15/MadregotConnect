import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The join routes ask the day's count (lib/auth/day-limits) before a code is mailed or compared. Synthetic addresses only. */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const day = vi.hoisted(() => ({ ok: true, asked: [] as Array<[string, string]> }));
vi.mock('@/lib/auth/day-limits', async (orig) => ({ ...(await orig<object>()), withinDay: async (_d: unknown, kind: string, route: string) => { day.asked.push([kind, route]); return day.ok; } }));
const code = vi.hoisted(() => ({ matched: 0, mailed: 0, quarter: 'yes' as string }));
const passed = vi.hoisted(() => ({ device: [] as unknown[] }));
// matchCode asks the day only of a try that took one of its device's own tries: here every try did. `matched` = compared.
vi.mock('@/lib/join-flow/codes', async (orig) => ({ ...(await orig<object>()),
  matchCode: async (_db: unknown, _e: string, _c: unknown, device: unknown, mayCompare?: () => Promise<boolean>) => {
    passed.device.push(device);
    if (mayCompare && !(await mayCompare())) return { answer: 'held' };
    code.matched++; return { answer: 'wrong' };
  },
  mailCode: async (_db: unknown, _e: string, device: unknown) => { passed.device.push(device); code.mailed++; }, mayTryCode: async () => code.quarter }));
vi.mock('@/lib/join-flow/limits', async (orig) => ({ ...(await orig<object>()), mayAsk: async () => true }));
vi.mock('@/lib/join-flow/http', async (orig) => ({ ...(await orig<Any>()), joinRoute: (_n: string, f: Any) => async (req: Request) => f({} as never, await req.json(), req) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => unknown) => { f(); } }));

const A = 'owner@example.com';
const post = (path: string, body: Any) => new Request(`http://x${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const { POST: verify } = await import('@/app/api/public/join/verify/route');
const { POST: ask } = await import('@/app/api/public/join/code/route');
process.env.ENCRYPTION_KEY = 'k'.repeat(40);
beforeEach(() => { passed.device = []; day.ok = true; day.asked = []; code.matched = 0; code.mailed = 0; code.quarter = 'yes'; });

describe('the join routes and the day of an address', () => {
  it('a typed code is compared only within the day', async () => {
    expect((await verify(post('/api/public/join/verify', { email: A, code: '123456' }))).status).toBe(401);
    expect(code.matched).toBe(1);
    day.ok = false;
    // Past the day: the same answer as a wrong code, for any address.
    const past = await verify(post('/api/public/join/verify', { email: A, code: '123456' }));
    expect([past.status, (await past.json()).code]).toEqual([401, 'bad-code']);
    expect(code.matched).toBe(1);
    expect(day.asked).toEqual([['try', 'join'], ['try', 'join']]);
  });
  it('a code that is not six digits is a wrong code and uses nothing of the day', async () => {
    for (const typed of ['12345', 'abc', '', null]) {
      expect((await verify(post('/api/public/join/verify', { email: A, code: typed }))).status, String(typed)).toBe(401);
    }
    expect(day.asked).toEqual([]);
    expect(code.matched).toBe(0);
  });
  it('the device key goes with the code and with its tries; anything not a key is none', async () => {
    await ask(post('/api/public/join/code', { email: A, device: 'join-device-0123456789abcdef' }));
    await verify(post('/api/public/join/verify', { email: A, code: '123456', device: 'join-device-0123456789abcdef' }));
    await verify(post('/api/public/join/verify', { email: A, code: '123456', device: 'short' }));
    expect(passed.device).toEqual(['join-device-0123456789abcdef', 'join-device-0123456789abcdef', null]);
  });
  it('a code is mailed only within the day', async () => {
    expect((await ask(post('/api/public/join/code', { email: A }))).status).toBe(200);
    expect(code.mailed).toBe(1);
    day.ok = false;
    expect((await ask(post('/api/public/join/code', { email: A }))).status).toBe(429);
    expect(code.mailed).toBe(1);
    expect(day.asked).toEqual([['send', 'join'], ['send', 'join']]);
  });
  it('a try the quarter-hour limits refuse is answered as before and uses nothing of the day', async () => {
    for (const q of ['used-up', 'no-code']) {
      code.quarter = q;
      expect((await verify(post('/api/public/join/verify', { email: A, code: '123456' }))).status, q).toBe(401);
    }
    expect(day.asked).toEqual([]);
    expect(code.matched).toBe(0);
  });
});
