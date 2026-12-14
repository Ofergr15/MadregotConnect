import { beforeEach, describe, expect, it, vi } from 'vitest';
import { httpsOnly, parsePlacement, toSponsors, type SponsorRow } from '@/lib/sponsors/sponsors';

/**
 * Roi 12.12 item 18 — GET /api/sponsors: member gate, flag-off 404, placement validation, the
 * empty answer before migration 412, and the exact shape the native card decodes
 * (SponsorModel.swift: { sponsors: [{ id, name, tagline, logoUrl, link }] }, https only).
 */
type Row = Record<string, unknown>;
let caller: Record<string, unknown> | null = null;
let flagOn = true;
let missing = false;
let rows: Row[] = [];
let filters: Array<[string, unknown]> = [];

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      filters = [];
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = (c: string, v: unknown) => { filters.push([c, v]); return b; };
      b.then = (ok: (v: unknown) => unknown) => Promise.resolve(missing
        ? { data: null, error: { code: '42P01', message: 'relation "sponsors" does not exist' } }
        : { data: rows.filter((r) => filters.every(([c, v]) => r[c] === v)), error: null }).then(ok);
      return b;
    },
  }),
}));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => caller ? { denied: null, caller } : { denied: Response.json({ error: 'auth' }, { status: 401 }), caller: null },
}));
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async () => flagOn,
  enablementRows: async () => (flagOn ? [{ feature: 'native_sponsors', scope_type: 'club', scope_id: '*', enabled: true }] : []),
}));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => '2026-12-13' }));

const EVENT = '11111111-2222-4333-8444-555555555555';
const runner = { isStaff: false, isSuperUser: false, role: 'runner', athleteId: 'r1' };
const row = (o: Partial<SponsorRow> & Row): Row => ({
  id: 's', name: 'x', tagline: null, logo_url: null, link: null, active_from: null, active_until: null,
  sort_order: 0, created_at: '2026-12-01T00:00:00Z', placement: 'home', event_id: null, ...o,
});
const req = (qs: string) => new Request(`http://x/api/sponsors${qs}`);
const GET = async (qs: string) => (await import('@/app/api/sponsors/route')).GET(req(qs));

beforeEach(() => {
  caller = runner; flagOn = true; missing = false;
  rows = [
    row({ id: 's1', name: 'ריצה פלוס', tagline: 'נותני החסות של המדרגות לעונת 2026–27', link: 'https://example.com' }),
    row({ id: 's2', name: 'מים חיים', tagline: 'עמדת שתייה בקילומטר 10 ובקו הסיום', placement: 'event', event_id: EVENT, sort_order: 0 }),
    row({ id: 's1e', name: 'ריצה פלוס', tagline: 'הנחה של 15 אחוז לחברי המועדון לפני המרוץ', link: 'https://example.com', placement: 'event', event_id: EVENT, sort_order: 1 }),
    row({ id: 'old', name: 'עבר', active_until: '2026-12-01' }),
    row({ id: 'soon', name: 'עתיד', active_from: '2027-01-01' }),
  ];
});

describe('pure rules', () => {
  it('parses the placement', () => {
    expect(parsePlacement(new URLSearchParams('placement=home'))).toEqual({ ok: true, value: { placement: 'home' } });
    expect(parsePlacement(new URLSearchParams(`placement=event&eventId=${EVENT}`))).toEqual({ ok: true, value: { placement: 'event', eventId: EVENT } });
    expect(parsePlacement(new URLSearchParams('placement=event')).ok).toBe(false);
    expect(parsePlacement(new URLSearchParams('placement=event&eventId=e1')).ok).toBe(false);
    expect(parsePlacement(new URLSearchParams('placement=feed')).ok).toBe(false);
    expect(parsePlacement(new URLSearchParams('')).ok).toBe(false);
  });
  it('lets only https out', () => {
    expect(httpsOnly('https://a.com/l.png')).toBe('https://a.com/l.png');
    expect(httpsOnly('http://a.com')).toBeNull();
    expect(httpsOnly('javascript:alert(1)')).toBeNull();
    expect(httpsOnly('not a url')).toBeNull();
    expect(httpsOnly(null)).toBeNull();
  });
  it('keeps the window and the order, drops a nameless row', () => {
    const out = toSponsors([
      row({ id: 'b', sort_order: 2 }), row({ id: 'a', sort_order: 1 }), row({ id: 'n', name: '  ' }),
      row({ id: 'edge', active_from: '2026-12-13', active_until: '2026-12-13', sort_order: 3 }),
    ] as unknown as SponsorRow[], '2026-12-13');
    expect(out.map((s) => s.id)).toEqual(['a', 'b', 'edge']);
  });
});

describe('GET /api/sponsors', () => {
  it('401 without a session', async () => {
    caller = null;
    expect((await GET('?placement=home')).status).toBe(401);
  });
  it('404 feature_off while the flag is off (per athlete, and club scope for staff with no row)', async () => {
    flagOn = false;
    const r = await GET('?placement=home');
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ code: 'feature_off' });
    caller = { isStaff: true, isSuperUser: false, role: 'admin', athleteId: null };
    expect((await GET('?placement=home')).status).toBe(404);
  });
  it('400 for a bad placement or an event without a uuid', async () => {
    expect((await GET('?placement=x')).status).toBe(400);
    expect((await GET('?placement=event')).status).toBe(400);
    expect((await GET('?placement=event&eventId=e1')).status).toBe(400);
  });
  it('the home card: exactly the fields the app decodes, live rows only', async () => {
    const r = await GET('?placement=home');
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ sponsors: [
      { id: 's1', name: 'ריצה פלוס', tagline: 'נותני החסות של המדרגות לעונת 2026–27', logoUrl: null, link: 'https://example.com' },
    ] });
  });
  it('the event card: that event only, in sort order', async () => {
    const j = await (await GET(`?placement=event&eventId=${EVENT}`)).json();
    expect(j.sponsors.map((s: { id: string }) => s.id)).toEqual(['s2', 's1e']);
    expect(Object.keys(j.sponsors[0]).sort()).toEqual(['id', 'link', 'logoUrl', 'name', 'tagline']);
    expect(j.sponsors[0].link).toBeNull();
    const other = await (await GET('?placement=event&eventId=99999999-2222-4333-8444-555555555555')).json();
    expect(other).toEqual({ sponsors: [] });
  });
  it('before migration 412: 200 with no sponsors (no card), not a 500', async () => {
    missing = true;
    const r = await GET('?placement=home');
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ sponsors: [] });
  });
});
