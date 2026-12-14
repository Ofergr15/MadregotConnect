import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isIsoDate, mergeDay, presenceKeyOf } from '@/lib/attendance/checkin';

// Task 189 — member self check-in + the staff day view.

describe('checkin helpers', () => {
  it('presenceKeyOf maps a date to the Sunday plan week + day', () => {
    expect(presenceKeyOf('2026-11-29')).toEqual({ weekStart: '2026-11-29', day: 0 }); // Sunday
    expect(presenceKeyOf('2026-12-04')).toEqual({ weekStart: '2026-11-29', day: 5 }); // Friday
    expect(presenceKeyOf('2026-11-28')).toEqual({ weekStart: '2026-11-22', day: 6 }); // Saturday
  });
  it('isIsoDate is strict', () => {
    expect(isIsoDate('2026-11-28')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('28/11/2026')).toBe(false);
  });
  it('mergeDay: unconfirmed check-ins first; a confirmed one is not a to-do', () => {
    const rows = mergeDay(
      [
        { athlete_id: 'a', group_id: 'g1', checked_in_at: '2026-11-28T05:00:00Z' },
        { athlete_id: 'b', group_id: 'g1', checked_in_at: '2026-11-28T05:01:00Z' },
        { athlete_id: 'd', group_id: 'g2', checked_in_at: '2026-11-28T05:02:00Z' },
      ],
      [
        { athlete_id: 'a', present: true, group_label: null, marked_at: '2026-11-28T06:00:00Z' },
        { athlete_id: 'c', present: true, group_label: null, marked_at: '2026-11-28T06:00:00Z' },
        { athlete_id: 'd', present: false, group_label: null, marked_at: '2026-11-28T06:00:00Z' },
      ],
      new Map([['a', 'Avi'], ['b', 'Bat'], ['c', 'Cohen'], ['d', 'Dana']]),
    );
    expect(rows.map((r) => [r.athleteId, r.needsConfirm, r.coachMark])).toEqual([
      ['b', true, null], ['d', true, false], ['a', false, true], ['c', false, true],
    ]);
  });
});

// ── routes ──
type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; role: string; viewingAsBy?: string };
let caller: Caller;
let athleteRow: Record<string, unknown> | null;
let writes: Array<{ table: string; op: string; row?: unknown; opts?: unknown; filters?: Array<[string, unknown]> }>;
let tableMissing: boolean;
let dayRows: Record<string, unknown[]>;

vi.mock('@/lib/auth/self-or-staff', async () => {
  const { NextResponse } = await import('next/server');
  return {
    resolveVerifiedCaller: async () => ({ denied: null, caller }),
    requireStaffCaller: async () => (caller.isStaff || caller.isSuperUser
      ? { denied: null, caller }
      : { denied: NextResponse.json({ error: 'Staff access required' }, { status: 403 }), caller }),
  };
});
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-11-28' }));

const missingErr = { code: '42P01', message: 'relation "practice_checkins" does not exist' };
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const err = () => (tableMissing && table === 'practice_checkins' ? missingErr : null);
      const q: Record<string, unknown> = {};
      Object.assign(q, {
        select: () => q, in: () => q, limit: () => q,
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        maybeSingle: async () => (table === 'athletes' ? { data: athleteRow, error: null } : { data: err() ? null : { checked_in_at: '2026-11-28T05:00:00Z' }, error: err() }),
        upsert: async (row: unknown, opts: unknown) => { writes.push({ table, op: 'upsert', row, opts }); return { error: err() }; },
        delete: () => { writes.push({ table, op: 'delete', filters }); return q; },
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: err() ? null : dayRows[table] ?? [], error: err() }).then(ok),
      });
      return q;
    },
  }),
}));

const self = await import('@/app/api/attendance/checkin/route');
const staff = await import('@/app/api/attendance/checkins/route');
const member: Caller = { athleteId: 'a1', isStaff: false, isSuperUser: false, role: 'runner' };
const coach: Caller = { athleteId: 'c1', isStaff: true, isSuperUser: false, role: 'coach' };
const req = (url = 'http://x/api/attendance/checkin', method = 'GET', body?: unknown) =>
  new Request(url, { method, body: body ? JSON.stringify(body) : undefined });

beforeEach(() => {
  caller = member;
  athleteRow = { group_id: 'g1', status: 'active' };
  writes = [];
  tableMissing = false;
  dayRows = {};
});

describe('member self check-in', () => {
  it('checks in the CALLER for today, whatever the body says', async () => {
    const res = await self.POST(req(undefined, 'POST', { athleteId: 'someone-else', date: '2026-01-01' }));
    expect(await res.json()).toEqual({ ok: true, date: '2026-11-28', checkedIn: true });
    expect(writes).toEqual([{ table: 'practice_checkins', op: 'upsert', row: { athlete_id: 'a1', session_date: '2026-11-28', group_id: 'g1' }, opts: { onConflict: 'athlete_id,session_date', ignoreDuplicates: true } }]);
  });
  it('a non-active member cannot check in', async () => {
    athleteRow = { group_id: 'g1', status: 'invited' };
    expect((await self.POST(req(undefined, 'POST'))).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it('a staff account with no athlete row gets 403', async () => {
    caller = { ...coach, athleteId: null };
    expect((await self.POST(req(undefined, 'POST'))).status).toBe(403);
  });
  it('viewing-as is read-only', async () => {
    caller = { ...member, viewingAsBy: 'admin@x' };
    expect((await self.POST(req(undefined, 'POST'))).status).toBe(403);
    expect((await self.DELETE(req(undefined, 'DELETE'))).status).toBe(403);
    expect(writes).toEqual([]);
  });
  it('DELETE undoes today only, own row only', async () => {
    await self.DELETE(req(undefined, 'DELETE'));
    expect(writes[0]).toMatchObject({ table: 'practice_checkins', op: 'delete', filters: [['athlete_id', 'a1'], ['session_date', '2026-11-28']] });
  });
  it('GET reports today', async () => {
    expect(await (await self.GET(req())).json()).toEqual({ date: '2026-11-28', checkedIn: true, checkedInAt: '2026-11-28T05:00:00Z' });
  });
  it('before 352: POST 503, GET migrationPending', async () => {
    tableMissing = true;
    expect((await self.POST(req(undefined, 'POST'))).status).toBe(503);
    expect((await (await self.GET(req())).json()).migrationPending).toBe(true);
  });
});

describe('staff day view', () => {
  it('a member gets 403', async () => {
    expect((await staff.GET(req('http://x/api/attendance/checkins'))).status).toBe(403);
  });
  it('400 on a bad date', async () => {
    caller = coach;
    expect((await staff.GET(req('http://x/api/attendance/checkins?date=2026-13-01'))).status).toBe(400);
  });
  it('merges self check-ins with coach marks', async () => {
    caller = coach;
    dayRows = {
      practice_checkins: [{ athlete_id: 'a1', group_id: 'g1', checked_in_at: '2026-11-28T05:00:00Z' }],
      practice_presence: [{ athlete_id: 'a2', present: true, group_label: null, marked_at: '2026-11-28T06:00:00Z' }],
      athletes: [{ id: 'a1', name: 'Avi' }, { id: 'a2', name: 'Bat' }],
    };
    const j = await (await staff.GET(req('http://x/api/attendance/checkins'))).json();
    expect(j).toMatchObject({ date: '2026-11-28', weekStart: '2026-11-22', day: 6, checkedIn: 1, needsConfirm: 1 });
    expect(j.rows.map((r: { name: string }) => r.name)).toEqual(['Avi', 'Bat']);
  });
});
