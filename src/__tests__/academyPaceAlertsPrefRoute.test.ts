import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

/**
 * POST /api/academy/me/pace-alerts { pref } — the trainee's own "beep on pace" answer.
 *
 * Self only (the session's athlete, never a body id), academy trainees only, 409 before
 * migration 457, and storing the answer re-sends this week + next from today on with the
 * new configuration, never a past day.
 */

type Row = Record<string, unknown>;
const db: Record<string, Row[]> = { athletes: [], weekly_plans: [] };
let updateError: { code?: string; message?: string } | null = null;
const updates: Array<{ table: string; patch: Row }> = [];

class Query implements PromiseLike<{ data: unknown; error: unknown }> {
  private filters: Array<(r: Row) => boolean> = [];
  private single = false;
  private desc: string | null = null;
  private patch: Row | null = null;
  constructor(private table: string) {}
  select() { return this; }
  update(p: Row) { this.patch = p; return this; }
  eq(c: string, v: unknown) { this.filters.push(r => r[c] === v); return this; }
  in(c: string, v: unknown[]) { this.filters.push(r => v.includes(r[c])); return this; }
  order(c: string, o?: { ascending?: boolean }) { if (o?.ascending === false) this.desc = c; return this; }
  limit() { return this; }
  maybeSingle() { this.single = true; return this; }
  then<R1 = { data: unknown; error: unknown }, R2 = never>(
    ok?: ((v: { data: unknown; error: unknown }) => R1 | PromiseLike<R1>) | null,
    bad?: ((e: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    let rows = (db[this.table] || []).filter(r => this.filters.every(f => f(r)));
    if (this.patch) {
      if (updateError) return Promise.resolve({ data: null, error: updateError }).then(ok, bad);
      updates.push({ table: this.table, patch: this.patch });
      rows.forEach(r => Object.assign(r, this.patch));
      return Promise.resolve({ data: null, error: null }).then(ok, bad);
    }
    if (this.desc) rows = [...rows].sort((a, b) => String(b[this.desc!]).localeCompare(String(a[this.desc!])));
    return Promise.resolve({ data: this.single ? rows[0] ?? null : rows, error: null }).then(ok, bad);
  }
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => new Query(t) }) }));
vi.mock('@/lib/constants', () => ({ COACH_ID: 'club' }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-12-22' }));

const session = vi.fn();
vi.mock('@/lib/auth-session', () => ({
  requireAthlete: () => session(),
  authError: (r: { status: number; error: string }) => NextResponse.json({ error: r.error }, { status: r.status }),
}));
const push = vi.fn();
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: (args: unknown) => push(args) }));

const { POST } = await import('@/app/api/academy/me/pace-alerts/route');
const post = (body: unknown) => POST(new Request('http://x/api/academy/me/pace-alerts', { method: 'POST', body: JSON.stringify(body) }));
const as = (athleteId: string, extra: Row = {}) => session.mockResolvedValue({ ok: true, user: { athleteId, ...extra } });

const THIS_WEEK = '2026-12-20';
const NEXT_WEEK = '2026-12-27';
const LAST_WEEK = '2026-12-13';

beforeEach(() => {
  session.mockReset(); push.mockReset(); updates.length = 0; updateError = null;
  db.athletes = [
    { id: 't1', name: 'Tom', coach_id: 'club', is_academy: true, garmin_auth: 'enc', academy_band_id: 'b3', academy_pace_offset_sec: null, pace_alerts_pref: null },
    { id: 'c1', name: 'Club', coach_id: 'club', is_academy: false, garmin_auth: 'enc', pace_alerts_pref: null },
  ];
  db.weekly_plans = [
    { id: 'last', coach_id: 'club', athlete_id: 't1', week_start_date: LAST_WEEK, created_at: '1', parsed_workouts: { workouts: [{ dayOfWeek: 2, name: 'past' }] } },
    // Sunday 20 and Monday 21 are past; Tuesday 22 (today) and Thursday 24 go.
    { id: 'this', coach_id: 'club', athlete_id: 't1', week_start_date: THIS_WEEK, created_at: '1', parsed_workouts: { workouts: [0, 1, 2, 4].map(d => ({ dayOfWeek: d, name: `d${d}`, steps: [] })) } },
    { id: 'next', coach_id: 'club', athlete_id: 't1', week_start_date: NEXT_WEEK, created_at: '1', parsed_workouts: { workouts: [{ dayOfWeek: 1, name: 'n1', steps: [] }] } },
  ];
  push.mockResolvedValue({ status: 'success' });
});

describe('who may answer', () => {
  it('passes the session gate refusal through', async () => {
    session.mockResolvedValue({ ok: false, status: 401, error: 'Missing bearer token' });
    expect((await post({ pref: true })).status).toBe(401);
  });

  it('403 for a club (non-academy) athlete, nothing written, nothing pushed', async () => {
    as('c1');
    const res = await post({ pref: true });
    expect(res.status).toBe(403);
    expect(updates).toEqual([]);
    expect(push).not.toHaveBeenCalled();
  });

  it('403 for an admin viewing as the trainee: it is the trainee\'s own choice', async () => {
    as('t1', { viewingAsBy: 'admin@x' });
    expect((await post({ pref: false })).status).toBe(403);
    expect(updates).toEqual([]);
  });

  it('400 on anything but a boolean', async () => {
    as('t1');
    for (const pref of ['true', 1, null, undefined]) expect((await post({ pref })).status).toBe(400);
    expect(updates).toEqual([]);
  });

  it('ignores a body athlete id: only the session\'s own row is written', async () => {
    as('t1');
    await post({ pref: false, athleteId: 'c1' });
    expect(db.athletes.find(a => a.id === 'c1')!.pace_alerts_pref).toBeNull();
    expect(db.athletes.find(a => a.id === 't1')!.pace_alerts_pref).toBe(false);
  });
});

describe('storing the answer', () => {
  it('409 migration-pending when the column does not exist yet', async () => {
    as('t1');
    updateError = { code: '42703', message: 'column "pace_alerts_pref" does not exist' };
    const res = await post({ pref: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('migration-pending');
    expect(push).not.toHaveBeenCalled();
  });

  it('"no" re-pushes this week from today and next week, info-only, and never a past day', async () => {
    as('t1');
    const res = await post({ pref: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pref: false, repushed: 3 });
    expect(push).toHaveBeenCalledTimes(2);
    const [thisWeek, nextWeek] = push.mock.calls.map(c => c[0]);
    expect(thisWeek.weekStartDate).toBe(THIS_WEEK);
    expect(thisWeek.planId).toBe('this');
    expect(thisWeek.plannedWorkouts.map((w: { dayOfWeek: number }) => w.dayOfWeek)).toEqual([2, 4]);
    expect(nextWeek.weekStartDate).toBe(NEXT_WEEK);
    for (const call of [thisWeek, nextWeek]) {
      expect(call.paceTarget).toBe(false);
      expect(call.notify).toBe(false);
    }
    expect(push.mock.calls.some(c => c[0].planId === 'last')).toBe(false);
  });

  it('"yes" re-pushes with pace alarms on', async () => {
    as('t1');
    expect(await (await post({ pref: true })).json()).toEqual({ pref: true, repushed: 3 });
    expect(push.mock.calls.every(c => c[0].paceTarget === true)).toBe(true);
  });

  it('"yes" with paces not priced from the trainee (no band, no offset) still pushes without alarms', async () => {
    as('t1');
    db.athletes[0]!.academy_band_id = null;
    await post({ pref: true });
    expect(push.mock.calls.every(c => c[0].paceTarget === false)).toBe(true);
  });

  it('no watch: the answer is stored and nothing is pushed (repushed 0)', async () => {
    as('t1');
    db.athletes[0]!.garmin_auth = null;
    expect(await (await post({ pref: true })).json()).toEqual({ pref: true, repushed: 0 });
    expect(db.athletes[0]!.pace_alerts_pref).toBe(true);
    expect(push).not.toHaveBeenCalled();
  });

  it('a failed push counts nothing and is not an error: the answer is still stored', async () => {
    as('t1');
    push.mockResolvedValue({ status: 'failed', error: 'x' });
    const res = await post({ pref: false });
    expect(res.status).toBe(200);
    expect((await res.json()).repushed).toBe(0);
  });
});
