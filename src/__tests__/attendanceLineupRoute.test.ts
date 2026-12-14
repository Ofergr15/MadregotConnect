// S4: GET /api/attendance/lineup — a fixed 500 body, and the caller's pack off the verified caller.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Result = { data: unknown; error: unknown };
const reads: string[] = [];
let clients = 0;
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
  callerVisibility: async () => ({ scope: null, hidden: new Set<string>(), sees: () => true }),
}));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let caller: any = null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));

const URL_OK = 'http://x/api/attendance/lineup?weekStart=2026-12-13&day=2';
const get = async () => (await import('@/app/api/attendance/lineup/route')).GET(new Request(URL_OK));

beforeEach(() => {
  reads.length = 0;
  clients = 0;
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
});
