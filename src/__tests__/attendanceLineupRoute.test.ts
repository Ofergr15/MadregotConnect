// S4: GET /api/attendance/lineup — a fixed 500 body, and the caller's pack off the verified caller.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Result = { data: unknown; error: unknown };
const reads: string[] = [];
let clients = 0;
let hidden: string[] = [];
let results: Record<string, Result> = {};

function query(table: string) {
  const res = () => results[table] ?? { data: null, error: null };
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'order']) q[m] = () => q;
  q.maybeSingle = async () => res();
  q.then = (ok: (r: Result) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(res()).then(ok, bad);
  return q;
}
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => {
    clients++;
    return { from: (t: string) => { reads.push(t); return query(t); } };
  },
}));
vi.mock('@/lib/athletes/test-caller-scope', () => ({
  callerVisibility: async () => ({ scope: null, hidden: new Set<string>(hidden), sees: () => true }),
}));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let caller: any = null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));

const URL_OK = 'http://x/api/attendance/lineup?weekStart=2026-12-13&day=2';
const get = async (more = '') => (await import('@/app/api/attendance/lineup/route')).GET(new Request(URL_OK + more));

beforeEach(() => {
  reads.length = 0;
  clients = 0;
  hidden = [];
  results = {};
  caller = { email: 'a@x.test', athleteId: 'me', groupId: 'g2', isStaff: false, isSuperUser: false, role: 'runner' };
});

describe('attendance/lineup', () => {
  it('a failed read is a fixed 500 body — never the raw error text', async () => {
    results.workout_attendance = { data: null, error: { message: 'relation "x" secret detail for athlete 123' } };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await get();
    spy.mockRestore();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: 'Could not load the lineup', code: 'internal' });
    expect(JSON.stringify(body)).not.toContain('secret');
  });

  it("takes the caller's pack from caller.groupId — one client, no athlete re-read", async () => {
    results.workout_attendance = { data: [], error: null };
    results.groups = { data: { name: 'Group B' }, error: null };
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).homeIndex).toBe(1);
    expect(clients).toBe(1);
    expect(reads).not.toContain('athletes');
    expect(reads.filter((t) => t === 'groups')).toHaveLength(1);
  });

  it('a caller with no group gets homeIndex -1 and no group read', async () => {
    caller = { ...caller, groupId: null };
    results.workout_attendance = { data: [], error: null };
    const res = await get();
    expect((await res.json()).homeIndex).toBe(-1);
    expect(reads).not.toContain('groups');
    expect(reads).not.toContain('athletes');
  });

  describe('names=all (the owner, 24.12: the sheet names everybody who is coming)', () => {
    const person = (id: string, attending = true) => ({
      athlete_id: id, attending, group_label: 'דבוקה 1', athletes: { name: `Name ${id}`, avatar_url: null, groups: null },
      reason: `reason of ${id}`,
    });
    // The practice of URL_OK is Tuesday 15.12.2026.
    const on = (day: string) => vi.setSystemTime(new Date(`${day}T10:00:00Z`));
    afterEach(() => { vi.useRealTimers(); });
    beforeEach(() => {
      on('2026-12-14');
      hidden = ['kid'];
      results.workout_attendance = { data: [...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'kid', 'me'].map((id) => person(id)), person('no', false)], error: null };
    });
    type Body = { total: number; packs: Array<{ count: number; faces: Array<{ id: string }> }>; withoutPack?: Array<{ id: string }> };
    const body = async (more: string): Promise<Body> => (await get(more)).json();

    it('everybody who is coming, the caller first; the same counts as the short answer', async () => {
      const short = await body('');
      const all = await body('&names=all');
      expect(short.packs[0].faces).toHaveLength(5);
      expect(all.packs[0].faces.map((f) => f.id)).toEqual(['me', 'a', 'b', 'c', 'd', 'e', 'f', 'g']);
      expect(all.packs[0].count).toBe(8);
      expect([all.total, all.packs[0].count]).toEqual([short.total, short.packs[0].count]);
    });

    it('nobody hidden from the caller, nobody who is not coming, and no field beyond name and photo', async () => {
      const all = await body('&names=all');
      const text = JSON.stringify(all);
      for (const never of ['kid', 'Name no', 'reason']) expect(text).not.toContain(never);
      for (const f of all.packs[0].faces) expect(Object.keys(f).sort()).toEqual(['avatarUrl', 'id', 'name']);
    });

    it('who is in no pack is named in a list of their own, under the same rules', async () => {
      const loose = (id: string, attending = true) => ({ ...person(id, attending), group_label: null });
      hidden = ['kid', 'kid2', 'reviewer'];
      results.workout_attendance = {
        data: [person('a'), person('kid'), loose('x'), loose('kid2'), loose('reviewer'), loose('me'), loose('no', false)],
        error: null,
      };
      const short = await body('');
      const all = await body('&names=all');
      expect(all.withoutPack?.map((f) => f.id)).toEqual(['me', 'x']);
      for (const f of all.withoutPack ?? []) expect(Object.keys(f).sort()).toEqual(['avatarUrl', 'id', 'name']);
      expect([all.total, all.packs[0].count]).toEqual([3, 1]);
      expect(short.total).toBe(3);
      expect(short).not.toHaveProperty('withoutPack');
      const text = JSON.stringify(all);
      for (const never of ['kid', 'reviewer', 'Name no', 'reason']) expect(text).not.toContain(never);
    });

    it('a regular member: from today to the end of next week, and the short answer for any other date', async () => {
      const short = await body('');
      for (const day of ['2026-12-15', '2026-12-06']) {   // the practice's own day; the Sunday of the week before
        on(day);
        expect((await body('&names=all')).packs[0].faces, day).toHaveLength(8);
      }
      for (const day of ['2026-12-16', '2027-01-20', '2026-12-05']) {   // it was yesterday; long ago; two weeks ahead
        on(day);
        expect(await body('&names=all'), day).toEqual(short);
      }
    });

    it('staff: any date, as the roster gives them today', async () => {
      on('2027-01-20');
      caller = { ...caller, isStaff: true, role: 'coach' };
      expect((await body('&names=all')).packs[0].faces).toHaveLength(8);
    });

    it('a removed member is neither named nor counted; the short answer stays as it was', async () => {
      const closed = (id: string, status: string, label: string | null) => {
        const p = person(id);
        return { ...p, group_label: label, athletes: { ...p.athletes, status } };
      };
      hidden = [];
      results.workout_attendance = {
        data: [closed('a', 'active', 'דבוקה 1'), closed('gone', 'removed', 'דבוקה 1'), closed('gone2', 'disconnected', null)],
        error: null,
      };
      const all = await body('&names=all');
      expect([all.total, all.packs[0].count, all.withoutPack]).toEqual([1, 1, []]);
      expect(JSON.stringify(all)).not.toContain('gone');
      const short = await body('');
      expect([short.total, short.packs[0].count]).toEqual([3, 2]);
    });

    it('everybody in a pack: the list is there and empty', async () => {
      expect((await body('&names=all')).withoutPack).toEqual([]);
    });

    it('any other value is the short answer', async () => {
      expect(await body('&names=1')).toEqual(await body(''));
    });
  });
});
