import { describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isCalendarDate } from '@/lib/calendar-date';

/**
 * Task 265 — an impossible calendar date in a query or body ("2026-02-30", "2026-13-01") passed
 * the bare /^\d{4}-\d{2}-\d{2}$/ check in 50 api routes: Postgres then refused the DATE cast
 * (22008) and the route answered 500 (some with the raw error text), or JS Date rolled the day
 * into the next month and the route answered about the wrong day. Every date gate in
 * src/app/api now goes through isCalendarDate.
 */

describe('isCalendarDate', () => {
  it.each(['2026-02-28', '2028-02-29', '2026-12-31', '2026-01-01'])('%s is a day', (d) => expect(isCalendarDate(d)).toBe(true));
  it.each(['2026-02-29', '2026-02-30', '2026-13-01', '2026-00-10', '2026-04-31', '2026-99-99', '2026-1-01', ' 2026-01-01', '2026-01-01T00:00', '', null, undefined, 20260101])(
    '%s is not', (d) => expect(isCalendarDate(d)).toBe(false));
});

// Fixed on #328's branch (round 8) with its own import; listed here so the two PRs don't collide.
// academy/tests keeps its shape check: it validates the calendar date right after, with field: 'date'.
const FIXED_IN_328 = new Set([
  'admin/birthdays/route.ts', 'admin/champions/route.ts', 'athletes/activities/manual/route.ts', 'stories/mark/route.ts', 'week-setup/done/route.ts',
  'academy/tests/route.ts',
]);
const API = join(__dirname, '..', 'app', 'api');
function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? routes(p) : n.endsWith('.ts') ? [p] : [];
  });
}

describe('no api route gates a date with the bare pattern', () => {
  it('every YYYY-MM-DD check in src/app/api is isCalendarDate (or one of #328\'s five)', () => {
    const bare = /\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\//;
    const offenders = routes(API).map((p) => p.slice(API.length + 1)).filter((rel) => !FIXED_IN_328.has(rel) && bare.test(readFileSync(join(API, rel), 'utf8')));
    expect(offenders).toEqual([]);
  });
});

// One route end to end: a staff-only pack read used to 500 (with the DB's own message) on 02-30.
vi.mock('@/lib/auth/self-or-staff', () => ({ requirePackLeader: async () => ({ denied: null, caller: { athleteId: 'x', viewingAsBy: null } }) }));
const from = vi.fn(() => { throw new Error('the DB must not be reached'); });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));

describe('GET/POST /api/packs/[id]/attendance', () => {
  it('2026-02-30 is a 400 before any DB read, not a 500', async () => {
    const { GET, POST } = await import('@/app/api/packs/[id]/attendance/route');
    const ctx = { params: Promise.resolve({ id: 'p1' }) };
    const g = await GET(new Request('http://x/api/packs/p1/attendance?date=2026-02-30'), ctx);
    expect(g.status).toBe(400);
    const p = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ date: '2026-02-30', marks: [] }) }), ctx);
    expect(p.status).toBe(400);
    expect(from).not.toHaveBeenCalled();
  });
});
