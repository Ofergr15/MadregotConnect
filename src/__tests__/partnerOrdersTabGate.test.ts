import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ROLE-AUDIT S12 follow-up: the "שותפויות" tab of "מדרגות במספרים" must follow the same rule as
 * GET /api/admin/partner-orders (super user or primary admin), or an extra-role admin sees a tab
 * that answers 403. Both ask `mayViewPartnerOrders`; the club-numbers route hands it to the screen
 * as `access.partners`. Synthetic data only.
 */

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: vi.fn().mockResolvedValue(false) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: vi.fn() }));
vi.mock('@/lib/club-numbers/server', () => ({ loadClubNumbers: vi.fn().mockResolvedValue({ runners: 1 }), loadClubMonthly: vi.fn() }));

const mayViewNumbers = vi.fn();
vi.mock('@/lib/club-numbers/access', async (orig) => ({
  ...(await orig<typeof import('@/lib/club-numbers/access')>()),
  mayViewNumbers: (...a: unknown[]) => mayViewNumbers(...a),
  readSnapshot: vi.fn().mockResolvedValue(null),
  writeSnapshot: vi.fn().mockResolvedValue(undefined),
  clubManagers: vi.fn().mockResolvedValue([]),
}));

const { isClubAdmin, mayViewPartnerOrders } = await import('@/lib/club-numbers/access');
const { GET } = await import('@/app/api/admin/club-numbers/route');

type Caller = { isSuperUser: boolean; role: string | null; roles?: string[] };
const CALLERS: Array<[string, Caller, boolean]> = [
  ['the super user', { isSuperUser: true, role: null }, true],
  ['the primary admin', { isSuperUser: false, role: 'admin' }, true],
  ['an extra-role admin', { isSuperUser: false, role: 'coach', roles: ['coach', 'admin'] }, false],
  ['a club manager', { isSuperUser: false, role: 'runner' }, false],
  ['a coach', { isSuperUser: false, role: 'coach' }, false],
];

beforeEach(() => {
  vi.clearAllMocks();
  mayViewNumbers.mockResolvedValue(true);
});

describe('mayViewPartnerOrders', () => {
  it.each(CALLERS)('%s -> %s', (_label, c, want) => {
    expect(mayViewPartnerOrders(c)).toBe(want);
  });

  it('never opens it to someone isClubAdmin refuses (narrow only)', () => {
    for (const [, c] of CALLERS) if (mayViewPartnerOrders(c)) expect(isClubAdmin(c)).toBe(true);
  });
});

describe('GET /api/admin/club-numbers access.partners', () => {
  it.each(CALLERS)('%s -> partners %s', async (_label, c, want) => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a1', ...c } });
    const res = await GET(new Request('http://x/api/admin/club-numbers'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.access.partners).toBe(want);
    expect(body.access.admin).toBe(isClubAdmin(c));
  });
});

describe('the tab and the route share the rule', () => {
  const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

  it('the partner-orders route gates on mayViewPartnerOrders', () => {
    expect(src('src/app/api/admin/partner-orders/route.ts')).toMatch(/if \(!mayViewPartnerOrders\(caller\)\)/);
  });

  it('the screen shows the tab and its body only on access.partners, never on access.admin', () => {
    const s = src('src/components/club-numbers/ClubNumbers.tsx');
    expect(s).toContain("k !== 'partners' || data?.access?.partners === true");
    expect(s).toContain("tab === 'partners' && data.access?.partners === true && <Partners />");
    expect(s).not.toMatch(/'partners'[^\n]*access\?\.admin/);
  });
});
