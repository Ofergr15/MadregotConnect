// /api/records/champions?month=YYYY-MM took any two digits: 2026-13 built `2026-14-01`
// as the window's upper bound and 2026-00 built `2026--1-01` as the lower one, both of
// which Postgres refuses (22008) — a 500. An impossible month now reads as no month.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

const bounds: Array<[string, string]> = [];
const VALID = /^\d{4}-\d{2}-\d{2}$/;
function chain() {
  const c: Record<string, unknown> = {};
  let lo = '', hi = '';
  for (const k of ['select', 'in', 'order', 'eq']) c[k] = () => c;
  c.gte = (_k: string, v: string) => { lo = v; return c; };
  c.lt = (_k: string, v: string) => { hi = v; return c; };
  c.range = async () => {
    bounds.push([lo, hi]);
    const bad = [lo, hi].find((d) => !VALID.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)));
    return bad ? { data: null, error: { code: '22008', message: `date/time field value out of range: "${bad}"` } } : { data: [], error: null };
  };
  return c;
}
const noCards = () => { const c: Record<string, unknown> = {}; for (const k of ['select', 'not', 'contains', 'order']) c[k] = () => c; c.range = async () => ({ data: [], error: null }); return c; };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => (t === 'feed_items' ? noCards() : chain()) }) }));
let caller: { athleteId: string; viewingAsBy?: string } = { athleteId: 'a1' };
const asked: unknown[] = [];
vi.mock('@/lib/records/gate', () => ({ recordsGate: async () => ({ out: null, caller }) }));
vi.mock('@/lib/records/server', () => ({ readRoster: async () => [{ id: 'a1', name: 'A' }] }));
vi.mock('@/lib/athletes/weekly-volume', () => ({ fetchWeeklyVolume: async () => ({ byAthlete: new Map() }) }));
vi.mock('@/lib/prs/club-records-store', () => ({ getClubRecords: async (_db: unknown, opts?: unknown) => { asked.push(opts); return { snapshot: { breaks: {} } }; } }));

const get = async (month: string) => {
  const { GET } = await import('@/app/api/records/champions/route');
  return GET(new Request(`http://x/api/records/champions?month=${month}`));
};

beforeEach(() => { bounds.length = 0; vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('champions ?month=', () => {
  it.each(['2026-13', '2026-00', '2026-99'])('%s is not a 500', async (m) => {
    const r = await get(m);
    expect(r.status).toBe(200);
    expect((await r.json()).month).not.toBe(m);
  });
  it('December and January still roll the year', async () => {
    expect((await get('2026-12')).status).toBe(200);
    expect(bounds.at(-1)).toEqual(['2026-11-01', '2027-01-01']);
    expect((await get('2026-01')).status).toBe(200);
    expect(bounds.at(-1)).toEqual(['2025-12-01', '2026-02-01']);
  });
  it('an admin viewing as the runner reads the stored records: nothing recomputed, no feed card', async () => {
    caller = { athleteId: 'a1', viewingAsBy: 'admin@x.test' };
    await get('2026-10');
    expect(asked.at(-1)).toEqual({ readOnly: true });
    caller = { athleteId: 'a1' };
    await get('2026-10');
    expect(asked.at(-1)).toEqual({ readOnly: false });
  });
  it('a real month is answered for that month', async () => {
    const r = await get('2026-10');
    const body = await r.json();
    expect(body.month).toBe('2026-10');
    expectIosContract('records.champions', body);
  });
});
