import { beforeEach, describe, expect, it, vi } from 'vitest';

/** `club_records_serve_old`: the stored table goes out while it is old, and one server computes the next one after the answer. */
const h = vi.hoisted(() => ({
  on: true, stored: null as string | null, held: false, runs: 0, walks: 0, open: 0, most: 0, writes: 0, cards: 0,
  jobs: [] as Array<() => Promise<void>>, during: null as null | (() => void), locks: [] as string[],
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (job: () => Promise<void>) => { h.jobs.push(job); } }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (k: string) => h.on && k === 'club_records_serve_old' }));
vi.mock('@/lib/youth/world', () => ({ clubHiddenIds: async () => new Set() }));
vi.mock('@/lib/athletes/test-accounts', () => ({ testAccountIds: async () => new Set() }));
vi.mock('@/lib/prs/exclusions-store', async (orig) => ({ ...(await orig<object>()), readAllPrExclusions: async () => new Map() }));
vi.mock('@/lib/records/club-record-card-server', () => ({ postClubRecordCards: async () => { h.cards++; } }));

import { CLUB_RECORDS_KEY, getClubRecords, markClubRecordsStale, SERVE_OLD_MS, TTL_MS } from '@/lib/prs/club-records-store';

const PAGE = 1000;
const db = {
  rpc: async (fn: string) => {
    h.locks.push(fn);
    return fn === 'cron_lock_acquire' && h.held ? { data: false, error: null } : { data: true, error: null };
  },
  from: (table: string) => {
    let range: [number, number] | null = null;
    let laps = false;
    const q: Record<string, unknown> = {};
    for (const m of ['eq', 'in', 'gte', 'not', 'order']) q[m] = () => q;
    q.select = (c: string) => { laps = c === 'id, laps'; return q; };
    q.range = (a: number, b: number) => { range = [a, b]; return q; };
    q.maybeSingle = async () => ({ data: h.stored ? { value: h.stored } : null, error: null });
    q.upsert = async (r: { key: string; value: string }) => { expect(r.key).toBe(CLUB_RECORDS_KEY); h.writes++; h.stored = r.value; return { error: null }; };
    q.then = async (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => {
      if (table === 'athletes') { h.walks++; try { h.during?.(); } catch (e) { return no(e); } return ok({ data: [{ id: 'a1', name: 'Runner', group_id: null, gender: null }], error: null }); }
      if (table !== 'athlete_activities' || laps) return ok({ data: [], error: null });
      h.open++; h.most = Math.max(h.most, h.open);
      await new Promise((r) => setTimeout(r, 1));
      h.open--;
      const [a, b] = range!;
      const n = Math.max(0, Math.min(h.runs, b + 1) - a);
      return ok({ data: Array.from({ length: n }, (_, i) => ({ id: `r${a + i}`, athlete_id: 'a1', activity_name: null, activity_type: 'running', start_time: '2026-11-01T06:00:00', distance: 5000, duration: 1500 - (a + i === h.runs - 1 ? 300 : 0) })), error: null });
    };
    return q;
  },
} as never;
const put = (ageMs: number) => { const computedAt = new Date(Date.now() - ageMs).toISOString(); h.stored = JSON.stringify({ computedAt, buckets: [], athleteCount: 7 }); return computedAt; };
const storedAt = () => JSON.parse(h.stored!).computedAt as string;
const flush = async () => { for (const j of h.jobs.splice(0)) await j(); };

beforeEach(async () => {
  h.held = false; h.during = null; await flush();
  Object.assign(h, { on: true, stored: null, runs: 1, walks: 0, open: 0, most: 0, writes: 0, cards: 0, locks: [] });
  vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('an old table', () => {
  it('goes out at once with its own date; one recompute after it, however many asked', async () => {
    const at = put(TTL_MS + 1000);
    const all = await Promise.all([1, 2, 3].map(() => getClubRecords(db)));
    for (const a of all) expect(a).toMatchObject({ recomputed: false, snapshot: { computedAt: at, athleteCount: 7 } });
    expect(h.walks).toBe(0);
    expect(h.jobs).toHaveLength(1);
    await flush();
    expect([h.walks, h.writes, h.cards]).toEqual([1, 1, 1]);
    expect((await getClubRecords(db)).snapshot.athleteCount).toBe(1);
    expect(h.jobs).toHaveLength(0);
    expect(h.locks).toEqual(['cron_lock_acquire', 'cron_lock_release']);
  });

  it('another server has the turn, or was quicker: nothing is read here', async () => {
    put(TTL_MS + 1000); h.held = true;
    await getClubRecords(db); await flush();
    h.held = false;
    await getClubRecords(db); put(0); await flush();
    expect([h.walks, h.writes]).toEqual([0, 0]);
  });

  it('a record changed: the next reader waits and sees it, and a walk from before the change is not stored', async () => {
    put(TTL_MS + 1000);
    await getClubRecords(db);
    let mark: Promise<void> | null = null;
    h.during = () => { h.during = null; mark = markClubRecordsStale(db); };
    await flush(); await mark;
    expect(storedAt()).toMatch(/^1970-/);
    expect(await getClubRecords(db)).toMatchObject({ recomputed: true, snapshot: { athleteCount: 1 } });
  });

  it('refresh, no table yet, a table older than a day, and the switch off: computed before the answer', async () => {
    put(TTL_MS + 1000);
    expect((await getClubRecords(db, { refresh: true })).recomputed).toBe(true);
    h.stored = null;
    expect((await getClubRecords(db)).recomputed).toBe(true);
    put(SERVE_OLD_MS + 1000);
    expect((await getClubRecords(db)).recomputed).toBe(true);
    h.on = false; put(TTL_MS + 1000);
    expect((await getClubRecords(db)).recomputed).toBe(true);
    expect(h.jobs).toHaveLength(0);
  });

  it('a refresh that fails keeps the table, and the next reader starts another', async () => {
    const at = put(TTL_MS + 1000);
    await getClubRecords(db);
    h.during = () => { h.during = null; throw new Error('down'); };
    await flush();
    expect(storedAt()).toBe(at);
    await getClubRecords(db); await flush();
    expect(h.writes).toBe(1);
  });
});

it('the walk reads every page, three at a time at most', async () => {
  h.runs = 10 * PAGE + 5;
  const { snapshot } = await getClubRecords(db);
  expect(h.most).toBe(3);
  // The fastest run is the last row of the last page.
  expect(snapshot.buckets.find((b) => b.key === '5k')!.entries[0]).toMatchObject({ seconds: 1200, activityId: `r${h.runs - 1}` });
});
