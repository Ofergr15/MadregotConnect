import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * P0 17.12: "the code arrives by mail, I type it, the app says it is wrong."
 *
 * verify only compared against the NEWEST login_codes row. A member who pressed
 * send twice (double tap, resend while the first mail was in flight, PWA + app)
 * got two mails and typed the code from the one that arrived first — a code the
 * server had issued and still held, but answered wrong-code. Every live code for
 * the address must open it; an expired or burned one must not. Synthetic data only.
 */

const EMAIL = 'resend@example.com';
type Row = { id: string; email: string; code_hash: string; expires_at: string; attempts: number; created_at: string };
let rows: Row[];
const minted = vi.fn();

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const filters: Array<[string, string, unknown]> = [];
      let patch: Record<string, unknown> | null = null;
      let del = false;
      let wantRows = false;
      const match = (r: Record<string, unknown>) => filters.every(([op, c, v]) =>
        op === 'eq' ? r[c] === v : op === 'lt' ? (r[c] as any) < (v as any) : op === 'gte' ? (r[c] as any) >= (v as any) : (r[c] as any) > (v as any));
      const live = () => (table === 'login_codes' ? rows : []).filter((r) => match(r as any))
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      const run = async () => {
        if (table !== 'login_codes') return { data: null, error: null };
        if (del) { const gone = live(); rows = rows.filter((r) => !match(r as any)); return { data: wantRows ? gone : null, error: null }; }
        if (patch) {
          const hit = live();
          hit.forEach((r) => Object.assign(r, patch));
          return { data: wantRows ? hit.map((r) => ({ id: r.id })) : null, error: null };
        }
        return { data: live().map((r) => ({ ...r })), error: null };
      };
      const chain: any = {
        select: () => { if (patch || del) wantRows = true; return chain; },
        update: (p: Record<string, unknown>) => { patch = p; return chain; },
        delete: () => { del = true; return chain; },
        eq: (c: string, v: unknown) => { filters.push(['eq', c, v]); return chain; },
        lt: (c: string, v: unknown) => { filters.push(['lt', c, v]); return chain; },
        gt: (c: string, v: unknown) => { filters.push(['gt', c, v]); return chain; },
        gte: (c: string, v: unknown) => { filters.push(['gte', c, v]); return chain; },
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === 'athletes') return { data: { id: 'a1', email: EMAIL, name: 'R', group_id: null, status: 'active', approved: true, role: 'runner', is_academy: false }, error: null };
          const first = live()[0];
          return { data: first ? { ...first } : null, error: null };
        },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej),
      };
      return chain;
    },
  }),
}));
vi.mock('@/lib/auth/member-session', () => ({
  mintMemberSession: (...a: unknown[]) => { minted(...a); return { ok: true, body: { ok: true, athleteId: 'a1' } }; },
}));
vi.mock('@/lib/email', () => ({ notifyLoginCode: vi.fn(), notifyAccountClosed: vi.fn() }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: vi.fn(), deviceFromUa: () => 'test' }));

import { POST } from '@/app/api/auth/email-code/route';
import { DAILY_MAX_ATTEMPTS, DAILY_MAX_SENDS, hashCode, MAX_ATTEMPTS } from '@/lib/auth/email-code';

const verify = (code: string) => POST(new Request('http://x/api/auth/email-code', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ action: 'verify', email: EMAIL, code }),
}));
const row = (id: string, code: string, createdAgo: number, over: Partial<Row> = {}): Row => ({
  id, email: EMAIL, code_hash: hashCode(EMAIL, code)!, attempts: 0,
  created_at: new Date(Date.now() - createdAgo).toISOString(),
  expires_at: new Date(Date.now() - createdAgo + 600_000).toISOString(), ...over,
});

beforeAll(() => { process.env.ENCRYPTION_KEY = 'k'.repeat(40); });
beforeEach(() => { minted.mockClear(); });

describe('email-code verify after a resend', () => {
  it('the code from the FIRST mail still signs in once a second one was sent', async () => {
    rows = [row('old', '111111', 60_000), row('new', '222222', 10_000)];
    const res = await verify('111111');
    expect(res.status).toBe(200);
    expect(minted).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(0); // one use burns every code for the address
  });

  it('the newest code still works', async () => {
    rows = [row('old', '111111', 60_000), row('new', '222222', 10_000)];
    expect((await verify('222222')).status).toBe(200);
  });

  it('a code nobody was sent is still wrong, and spends a try', async () => {
    rows = [row('old', '111111', 60_000), row('new', '222222', 10_000)];
    const res = await verify('333333');
    expect(res.status).toBe(401);
    expect((await res.json()).left).toBe(MAX_ATTEMPTS - 1);
    expect(minted).not.toHaveBeenCalled();
  });

  it('an expired or burned older code does not open it', async () => {
    rows = [row('dead', '111111', 700_000), row('burned', '444444', 30_000, { attempts: MAX_ATTEMPTS }), row('new', '222222', 10_000)];
    expect((await verify('111111')).status).toBe(401);
    expect((await verify('444444')).status).toBe(401);
    expect(minted).not.toHaveBeenCalled();
  });
});

describe('an address over a day, across every code', () => {
  const send = () => POST(new Request('http://x/api/auth/email-code', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'send', email: EMAIL }),
  }));
  it(`takes at most ${DAILY_MAX_ATTEMPTS} tries, even with a fresh code and the right digits`, async () => {
    rows = [
      row('a', '111111', 5 * 3_600_000, { attempts: MAX_ATTEMPTS }),
      row('b', '222222', 3 * 3_600_000, { attempts: MAX_ATTEMPTS }),
      row('c', '333333', 3_600_000, { attempts: MAX_ATTEMPTS }),
      row('new', '444444', 10_000),
    ];
    expect((await verify('444444')).status).toBe(429);
    expect(minted).not.toHaveBeenCalled();
  });
  it('counts only the last day', async () => {
    rows = [
      row('a', '111111', 30 * 3_600_000, { attempts: MAX_ATTEMPTS }),
      row('b', '222222', 29 * 3_600_000, { attempts: MAX_ATTEMPTS }),
      row('c', '333333', 26 * 3_600_000, { attempts: MAX_ATTEMPTS }),
      row('new', '444444', 10_000),
    ];
    expect((await verify('444444')).status).toBe(200);
  });
  it(`is mailed at most ${DAILY_MAX_SENDS} codes`, async () => {
    rows = Array.from({ length: DAILY_MAX_SENDS }, (_, i) => row(`s${i}`, '111111', (i + 1) * 3_600_000));
    expect((await send()).status).toBe(429);
  });
});
