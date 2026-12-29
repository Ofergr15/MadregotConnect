import { beforeEach, describe, expect, it, vi } from 'vitest';

// POST /api/me/watch/resend — a runner re-sends their OWN day to their own watch.
const state = vi.hoisted(() => ({
  caller: 'me' as string,
  flag: true,
  athletes: {} as Record<string, any>,
  plans: [] as any[],
  tests: [] as any[],
  pushes: [] as any[],
  busy: false,
  answer: {} as Record<string, unknown>,
  paceAlerts: true,
}));

vi.mock('@/lib/auth-session', () => ({
  requireAthlete: async () => ({ ok: true, user: { athleteId: state.caller } }),
  authError: (r: { status: number; error: string }) => new Response(JSON.stringify({ error: r.error }), { status: r.status }),
}));
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async (k: string) => k === 'native_resend_workout' && state.flag,
  featureKnown: async () => false, // pace-alerts.ts: the trainee's own choice is not offered
}));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: state.paceAlerts }) }));
// The trainees here chose to hear it; the rule itself is in paceAlertsPerson.test.ts.
vi.mock('@/lib/academy/pace-alerts', () => ({ paceAlertsFor: async (a: { is_academy?: boolean | null }) => !!a.is_academy && state.paceAlerts }));
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (args: any) => { if (state.busy) return { status: 'failed', busy: true, error: 'send-running' }; state.pushes.push(args); return { status: 'success', ...state.answer }; },
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const f: Record<string, unknown> = {};
      const rows = () => {
        if (table === 'athletes') return Object.values(state.athletes).filter((a) => a.id === f.id);
        if (table === 'academy_tests') return state.tests;
        if (table === 'groups') return [{ id: 'g1', pace_profile: { marathonGoal: '3:00' } }];
        return state.plans.filter((p) => p.week_start_date === f.week_start_date
          && ('athlete_id' in f ? (p.athlete_id ?? null) === f.athlete_id : true));
      };
      const c: any = {
        select: () => c, order: () => c, limit: () => c, range: () => c,
        in: () => c, gte: () => c, lte: () => c,
        eq: (k: string, v: unknown) => { if (k !== 'coach_id') f[k] = v; return c; },
        is: (k: string, v: unknown) => { f[k] = v; return c; },
        maybeSingle: async () => ({ data: rows()[0] ?? null }),
        then: (res: any) => res({ data: rows() }),
      };
      return c;
    },
  }),
}));

import { POST } from '@/app/api/me/watch/resend/route';

const wk = (dayOfWeek: number, name: string) => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 1200, targetType: 'open' }] });
// 2026-11-22 is a Sunday → plan week 2026-11-22; Tuesday 2026-11-24 = dayOfWeek 2.
const WEEK = '2026-11-22';
const req = (body: unknown) => new Request('http://x/api/me/watch/resend', { method: 'POST', body: JSON.stringify(body) });

let n = 0;
beforeEach(() => {
  state.caller = `me${++n}`; // fresh rate-limit key per test
  state.flag = true;
  state.pushes = [];
  state.tests = [];
  state.answer = {};
  state.busy = false;
  state.paceAlerts = true;
  state.athletes = {
    [state.caller]: { id: state.caller, name: 'Me', garmin_auth: { enc: 'SECRET' }, is_academy: false, group_id: 'g1' },
    other: { id: 'other', name: 'Other', garmin_auth: { enc: 'X' }, is_academy: false, group_id: 'g1' },
  };
  state.plans = [{ id: 'club', week_start_date: WEEK, athlete_id: null, status: 'pushed',
    parsed_workouts: { workouts: [wk(2, 'club tue'), wk(4, 'club thu')] } }];
});

describe('POST /api/me/watch/resend', () => {
  it('404s while native_resend_workout is off', async () => {
    state.flag = false;
    expect((await POST(req({ date: '2026-11-24' }))).status).toBe(404);
    expect(state.pushes).toHaveLength(0);
  });

  it('sends only the caller\'s workout for that day, never the token', async () => {
    const res = await POST(req({ date: '2026-11-24' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, sent: 1, date: '2026-11-24' });
    expect(JSON.stringify(body)).not.toContain('SECRET');
    expect(state.pushes).toHaveLength(1);
    expect(state.pushes[0].athlete.id).toBe(state.caller);
    expect(state.pushes[0].plannedWorkouts.map((w: any) => w.name)).toEqual(['club tue']);
    expect(state.pushes[0].paceTarget).toBe(false);
  });

  it('an earlier workout Garmin would not delete: still ok, and the answer says it (S97)', async () => {
    state.answer = { workoutIds: ['w1'], oldStays: ['2026-11-24'] };
    const res = await POST(req({ date: '2026-11-24' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, sent: 1, date: '2026-11-24', oldStays: true, code: 'old-not-removed', message: expect.stringContaining('אולי עדיין בשעון'), days: ['2026-11-24'] });
  });

  it('ignores an athleteId in the body', async () => {
    const res = await POST(req({ date: '2026-11-24', athleteId: 'other', athlete_id: 'other' }));
    expect(res.status).toBe(200);
    expect(state.pushes[0].athlete.id).toBe(state.caller);
  });

  it('409 when Garmin is not connected', async () => {
    state.athletes[state.caller].garmin_auth = null;
    expect((await POST(req({ date: '2026-11-24' }))).status).toBe(409);
    expect(state.pushes).toHaveLength(0);
  });

  // The app reads every 409 here as "not connected" (WatchResend.swift) and opens the connect screen.
  it('another send still running is a 502 with an error, and is not one of the five an hour', async () => {
    state.busy = true;
    for (let i = 0; i < 7; i++) {
      const res = await POST(req({ date: '2026-11-24' }));
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: 'send-running', message: expect.stringContaining('בעוד כמה דקות') });
    }
    state.busy = false;
    for (let i = 0; i < 5; i++) expect((await POST(req({ date: '2026-11-24' }))).status).toBe(200);
    expect((await POST(req({ date: '2026-11-24' }))).status).toBe(429);
  });

  it('404 when there is no planned workout that day', async () => {
    expect((await POST(req({ date: '2026-11-23' }))).status).toBe(404); // Monday: nothing planned
    expect((await POST(req({ date: '2026-12-01' }))).status).toBe(404); // a week with no plan
    expect(state.pushes).toHaveLength(0);
  });

  it('prefers a trainee\'s individual academy week over the group plan, with pace targets', async () => {
    Object.assign(state.athletes[state.caller], { is_academy: true, academy_band_id: 'band' });
    state.plans.push({ id: 'mine', week_start_date: WEEK, athlete_id: state.caller, status: 'pushed',
      parsed_workouts: { workouts: [wk(2, 'academy tue')] } });
    const res = await POST(req({ date: '2026-11-24' }));
    expect(res.status).toBe(200);
    expect(state.pushes[0].planId).toBe('mine');
    expect(state.pushes[0].plannedWorkouts.map((w: any) => w.name)).toEqual(['academy tue']);
    expect(state.pushes[0].paceTarget).toBe(true);
  });

  it('pace targets when only a test prices the paces (C-09)', async () => {
    Object.assign(state.athletes[state.caller], { is_academy: true, academy_band_id: null });
    state.tests = [{ athlete_id: state.caller, test_date: '2026-09-16', protocol: '30min', duration_sec: 1800, distance_m: 7143, excluded_reason: null, status: 'approved' }];
    state.plans.push({ id: 'mine', week_start_date: WEEK, athlete_id: state.caller, status: 'pushed', parsed_workouts: { workouts: [wk(2, 'academy tue')] } });
    expect((await POST(req({ date: '2026-11-24' }))).status).toBe(200);
    expect(state.pushes[0].paceTarget).toBe(true);
  });

  // The same rule as the whole week (lib/watch/own-week.ts academyAlarms).
  it.each([['the academy has pace alerts off', { paceAlerts: false }, 'band'], ['no band and no offset to price the paces from', {}, null]])('no pace targets on an academy day when %s', async (_n, over, band) => {
    Object.assign(state, over);
    Object.assign(state.athletes[state.caller], { is_academy: true, academy_band_id: band });
    state.plans.push({ id: 'mine', week_start_date: WEEK, athlete_id: state.caller, status: 'pushed', parsed_workouts: { workouts: [wk(2, 'academy tue')] } });
    expect((await POST(req({ date: '2026-11-24' }))).status).toBe(200);
    expect(state.pushes[0].paceTarget).toBe(false);
  });

  it('rejects a malformed date', async () => {
    expect((await POST(req({ date: '24/11/2026' }))).status).toBe(400);
  });

  it('rate-limits at 5 per hour per athlete', async () => {
    for (let i = 0; i < 5; i++) expect((await POST(req({ date: '2026-11-24' }))).status).toBe(200);
    expect((await POST(req({ date: '2026-11-24' }))).status).toBe(429);
    expect(state.pushes).toHaveLength(5);
  });
});

describe('a day of the plan that is over', () => {
  const at = async (now: string, body: object) => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(now));
    state.answer = { workoutIds: [], nothingSent: true, behind: true }; // what the send says for a day that passed, or was run
    try { const res = await POST(req(body)); return { status: res.status, body: await res.json() }; } finally { vi.useRealTimers(); }
  };
  it('says that the day has passed, not that it had no workout', async () => {
    expect(await at('2026-11-26T10:00:00Z', { date: '2026-11-24' })).toEqual({ status: 404, body: { error: 'day-passed' } });
    expect(await at('2026-11-24T22:30:00Z', { date: '2026-11-24', timeZone: 'Asia/Jerusalem' })).toEqual({ status: 404, body: { error: 'day-passed' } });
  });
  it('by the day where the phone is, and a day with nothing planned is still "no workout"', async () => {
    expect(await at('2026-11-24T22:30:00Z', { date: '2026-11-24', timeZone: 'America/New_York' })).toEqual({ status: 404, body: { error: 'no-workout' } }); // still that day there: it was run
    expect(await at('2026-11-26T10:00:00Z', { date: '2026-11-23' })).toEqual({ status: 404, body: { error: 'no-workout' } });
  });
});
