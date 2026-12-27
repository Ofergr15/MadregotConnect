import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

/**
 * GET /api/athletes/me/new-record — the newest record the caller broke this week.
 * Synthetic rows only. The route reads the notification row the push wrote, so what
 * it announces is exactly what the push announced.
 */

type Row = Record<string, unknown>;
let rows: Row[] = [];
let dbError: unknown = null;
const calls: Array<[string, ...unknown[]]> = [];

const chain: Record<string, unknown> = {};
for (const m of ['select', 'eq', 'gte', 'order']) {
  chain[m] = (...a: unknown[]) => { calls.push([m, ...a]); return chain; };
}
chain.limit = async (n: number) => { calls.push(['limit', n]); return { data: rows, error: dbError }; };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: () => chain }) }));

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (req: Request) => resolveVerifiedCaller(req),
}));

let always: string[] = [];
let onRun = new Set<string>();
vi.mock('@/lib/share/mask-server', () => ({ readShareHidden: async () => always }));
vi.mock('@/lib/activities/hidden-stats', () => ({ readHiddenStats: async () => onRun }));

const { GET } = await import('@/app/api/athletes/me/new-record/route');
const get = () => GET(new Request('http://x/api/athletes/me/new-record'));
const asMember = (athleteId: string | null) =>
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId } });

const ACT = '0b1c2d3e-1111-4222-8333-444455556666';

beforeEach(() => {
  rows = [];
  dbError = null;
  always = [];
  onRun = new Set();
  calls.length = 0;
  resolveVerifiedCaller.mockReset();
});

describe('GET /api/athletes/me/new-record', () => {
  it('passes the gate refusal through untouched', async () => {
    resolveVerifiedCaller.mockResolvedValue({
      denied: NextResponse.json({ error: 'unauthorized' }, { status: 401 }), caller: {},
    });
    expect((await get()).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('answers null without reading anything for a caller with no athlete row', async () => {
    asMember(null);
    expect(await (await get()).json()).toEqual({ record: null });
    expect(calls).toEqual([]);
  });

  it('scopes the read to the caller and a 7-day window', async () => {
    asMember('a1');
    await get();
    expect(calls).toContainEqual(['eq', 'audience_id', 'a1']);
    const gte = calls.find(c => c[0] === 'gte')!;
    const ageDays = (Date.now() - Date.parse(gte[2] as string)) / 86_400_000;
    expect(ageDays).toBeGreaterThan(6.99);
    expect(ageDays).toBeLessThan(7.01);
  });

  it('parses the bucket and activity id out of the push link', async () => {
    asMember('a1');
    rows = [{ url: `/records/5k?new=${ACT}`, last_sent_at: '2026-12-15T08:00:00Z' }];
    expect(await (await get()).json()).toEqual({
      record: { bucket: '5k', activityId: ACT, url: '/dashboard/records', sentAt: '2026-12-15T08:00:00Z' },
    });
  });

  it('the link to share names nobody, and there is none when pace is hidden, always or on the run', async () => {
    asMember('a1');
    rows = [{ url: `/dashboard/teammate/a1/records/5k?new=${ACT}`, last_sent_at: '2026-12-15T08:00:00Z' }];
    expect((await (await get()).json()).record.url).not.toMatch(/a1|new=/);
    always = ['pace'];
    expect((await (await get()).json()).record).toMatchObject({ bucket: '5k', activityId: ACT, url: null });
    always = ['calories'];
    onRun = new Set(['pace']);
    expect((await (await get()).json()).record.url).toBeNull();
  });

  it('answers null when the link is not a record link', async () => {
    asMember('a1');
    rows = [{ url: '/dashboard', last_sent_at: '2026-12-15T08:00:00Z' }];
    expect(await (await get()).json()).toEqual({ record: null });
  });

  it('answers null for a row with no url', async () => {
    asMember('a1');
    rows = [{ url: null, last_sent_at: '2026-12-15T08:00:00Z' }];
    expect(await (await get()).json()).toEqual({ record: null });
  });

  it('answers null when there is no notification or the read fails', async () => {
    asMember('a1');
    expect(await (await get()).json()).toEqual({ record: null });
    rows = [{ url: `/records/5k?new=${ACT}`, last_sent_at: '2026-12-15T08:00:00Z' }];
    dbError = { message: 'boom' };
    expect(await (await get()).json()).toEqual({ record: null });
  });
});
