import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * POST /api/auth/email-code action 'send' when the mail provider fails (T110).
 *
 * It answered { ok: true } even when Resend refused the mail or the call threw, so a
 * member waited for a code that was never sent. It now answers 502 send-failed — but
 * only on the member branch, after the code was stored and the send was really
 * attempted. A stranger's answer is byte-identical to a member's success, and a
 * failing provider changes nothing for a stranger (no mail is attempted for one).
 * Synthetic data only.
 */

const MEMBER = 'member@example.com';
const CLOSED = 'closed@example.com';
let athletes: Array<Record<string, unknown>>;
let inserted: Array<Record<string, unknown>>;

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      let made: Record<string, unknown> | null = null;
      let del = false;
      const codes = () => inserted.filter((r) => r.table === 'login_codes' && filters.every(([c, v]) => r[c] === v));
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: (c: string, v: unknown) => { filters.push([c, v]); return chain; },
        gte: () => chain,
        order: () => chain,
        limit: () => chain,
        delete: () => { del = true; return chain; },
        update: () => chain,
        // A code row is kept only if it is among the first of its quarter hour (read back after the write).
        insert: (row: Record<string, unknown>) => { made = { table, id: `r${inserted.length}`, created_at: new Date().toISOString(), ...row }; inserted.push(made); return chain; },
        single: () => Promise.resolve({ data: made ? { id: made.id } : null, error: null }),
        maybeSingle: () => {
          const rows = table === 'athletes' ? athletes : [];
          const hit = rows.find(r => filters.every(([c, v]) => r[c] === v));
          return Promise.resolve({ data: hit ?? null, error: null });
        },
        // The send-window count: select('id', { count, head }) awaited directly.
        then: (res: (v: unknown) => unknown) => {
          if (del) { const gone = new Set(codes()); inserted = inserted.filter((r) => !gone.has(r)); return Promise.resolve({ error: null }).then(res); }
          return Promise.resolve({ count: 0, data: table === 'login_codes' ? codes() : null, error: null }).then(res);
        },
      };
      return chain;
    },
  }),
}));

const notifyLoginCode = vi.fn();
// The day's count is its own test (codeDayLimits.test.ts); here a send is within the day.
const day = vi.hoisted(() => ({ ok: true }));
vi.mock('@/lib/auth/day-limits', async (orig) => ({ ...(await orig<object>()), withinDay: async () => day.ok }));
const notifyAccountClosed = vi.fn();
vi.mock('@/lib/email', () => ({
  notifyLoginCode: (...a: unknown[]) => notifyLoginCode(...a),
  notifyAccountClosed: (...a: unknown[]) => notifyAccountClosed(...a),
}));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: vi.fn(), deviceFromUa: () => 'test' }));
vi.mock('@/lib/auth/synthetic-session', () => ({ createSyntheticSession: vi.fn() }));

import { POST } from '@/app/api/auth/email-code/route';

const send = (email: string) => POST(new Request('http://x/api/auth/email-code', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'send', email }),
}));

const SENT = { ok: true, status: 'sent', providerId: 'p1', logId: 'l1' };
const REFUSED = { ok: false, status: 'refused', code: 'validation_error', reason: 'Resend said no to member@example.com', logId: 'l2' };
const THREW = { ok: false, status: 'failed', code: 'exception', reason: 'fetch failed', logId: 'l3' };
const SKIPPED = { ok: false, status: 'skipped', code: 'email-not-configured', reason: 'no key', logId: 'l4' };

beforeEach(() => {
  process.env.ENCRYPTION_KEY = 'k'.repeat(40);
  inserted = [];
  day.ok = true;
  notifyLoginCode.mockReset();
  notifyAccountClosed.mockReset();
  athletes = [
    { id: 'a1', email: MEMBER, name: 'Synthetic Member', approved: true, status: 'active' },
    { id: 'a2', email: CLOSED, name: 'Synthetic Closed', approved: true, status: 'removed' },
  ];
});

describe("POST /api/auth/email-code action 'send' — provider failure (T110)", () => {
  it('success is unchanged: 200 { ok: true }, one code stored, one mail', async () => {
    notifyLoginCode.mockResolvedValue(SENT);
    const res = await send(MEMBER);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(notifyLoginCode).toHaveBeenCalledTimes(1);
    expect(inserted.filter(r => r.table === 'login_codes')).toHaveLength(1);
  });

  it.each([['refused', REFUSED], ['threw', THREW]])('a %s send answers 502 with a generic body and a code', async (_l, result) => {
    notifyLoginCode.mockResolvedValue(result);
    const res = await send(MEMBER);
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'send-failed', code: 'unavailable' });
    // The provider's own words (which can name the address) never reach the caller.
    expect(text).not.toContain('Resend');
    expect(text).not.toContain('fetch failed');
    expect(text).not.toContain(MEMBER);
  });

  it("'skipped' (no key on a preview, synthetic address) is not a provider failure: still ok", async () => {
    notifyLoginCode.mockResolvedValue(SKIPPED);
    const res = await send(MEMBER);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('an unknown address answers exactly what a member success answers', async () => {
    notifyLoginCode.mockResolvedValue(SENT);
    const member = await send(MEMBER);
    const stranger = await send('nobody@example.com');
    expect(stranger.status).toBe(member.status);
    expect(await stranger.text()).toBe(await member.text());
    expect(stranger.headers.get('content-type')).toBe(member.headers.get('content-type'));
  });

  it('a failing provider cannot single out a stranger: no mail is tried, the answer stays ok', async () => {
    notifyLoginCode.mockResolvedValue(REFUSED);
    notifyAccountClosed.mockResolvedValue(REFUSED);
    const stranger = await send('nobody@example.com');
    expect(stranger.status).toBe(200);
    expect(await stranger.json()).toEqual({ ok: true });
    expect(notifyLoginCode).not.toHaveBeenCalled();
    // A removed member's "your access was closed" mail failing is not surfaced either:
    // that branch answers what a stranger gets.
    const closed = await send(CLOSED);
    expect(closed.status).toBe(200);
    expect(await closed.json()).toEqual({ ok: true });
    expect(notifyAccountClosed).toHaveBeenCalledTimes(1);
  });
  it('a closed account\'s notice is within the day too: past it, no mail and the same { ok: true }', async () => {
    notifyAccountClosed.mockResolvedValue(SENT);
    day.ok = false;
    const closed = await send(CLOSED);
    const stranger = await send('nobody@example.com');
    expect(closed.status).toBe(200);
    expect(await closed.text()).toBe(await stranger.text());
    expect(notifyAccountClosed).not.toHaveBeenCalled();
    expect(inserted.filter((r) => r.table === 'login_codes')).toEqual([]);
  });
});

