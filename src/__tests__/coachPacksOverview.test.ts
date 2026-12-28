import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { buildOverview, stepPaceText, workoutForDate } from '@/lib/coach/packs-overview';

/**
 * Roi 12.12 item 10 — GET/POST /api/coach/packs/overview: staff gate, flag-off 404, the club
 * pace notation per step, packs numbered by resolveGroup(), and the push forwarded to
 * POST /api/garmin/push-workouts with the pack's members.
 */
type Row = Record<string, unknown>;
let denied: Response | null = null;
let flagOn = true;
let tables: Record<string, Row[]> = {};
let libraryMissing = false;
const pushed: unknown[] = [];

function builder(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  const b: Record<string, unknown> = {};
  const rows = () => (tables[table] || []).filter((r) => filters.every((f) => f(r)));
  b.select = () => b;
  b.eq = (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; };
  b.is = (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; };
  b.order = () => b;
  b.limit = () => b;
  b.maybeSingle = () => Promise.resolve(table === 'workout_library' && libraryMissing
    ? { data: null, error: { code: '42P01', message: 'relation "workout_library" does not exist' } }
    : { data: rows()[0] ?? null, error: null });
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok);
  return b;
}
const fakeDb = { from: (t: string) => builder(t) };

/** `send_approval_gate`; null = it cannot be read. */
let gate: boolean | null = false;
vi.mock('@/lib/notifications/send-approval-switch', () => ({ readApprovalSwitch: async () => gate }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaff: async () => denied,
  requireStaffCaller: async () => ({ denied, caller: { isStaff: true, isSuperUser: false, role: 'coach' } }),
}));
vi.mock('@/lib/features/server', () => ({
  readEnablementRows: async () => ({ rows: flagOn ? [{ feature: 'coach_packs_overview', scope_type: 'club', scope_id: '*', enabled: true }] : [], failed: false }),
}));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'c1' }));
vi.mock('@/app/api/garmin/push-workouts/route', () => ({
  POST: async (req: Request) => {
    pushed.push({ auth: req.headers.get('authorization'), body: await req.json() });
    return Response.json({ results: [{ athleteId: 'a1', status: 'success' }] });
  },
}));

const plan = {
  group1: { workouts: [{ dayOfWeek: 2, name: 'Tempo', workoutKey: 'k1', steps: [{ type: 'interval', name: 'Tempo', targetPaceMinPerKm: 210 }] }] },
  group2: { workouts: [{ dayOfWeek: 2, name: 'Tempo', workoutKey: 'k1', steps: [{ type: 'interval', name: 'Tempo', targetPaceMinPerKm: 220 }] }] },
  group3: { workouts: [{ dayOfWeek: 2, name: 'Tempo', workoutKey: 'k1', steps: [{ type: 'interval', name: 'Tempo', targetPaceMinPerKm: 230 }] }] },
};

beforeEach(() => {
  denied = null; flagOn = true; libraryMissing = false; pushed.length = 0;
  tables = {
    groups: [{ id: 'g2', name: 'Group 2', coach_id: 'c1' }, { id: 'g1', name: 'SUB 2:30', coach_id: 'c1' }],
    weekly_plans: [{ id: 'p1', parsed_workouts: plan, week_start_date: '', athlete_id: null }],
    athletes: [{ id: 'a1', name: 'A', group_id: 'g1', status: 'active' }, { id: 'a2', name: 'B', group_id: 'g1', status: 'active' }],
    workout_library: [{ id: 'L1', workout: { dayOfWeek: 0, name: '6 × 1 ק״מ', steps: [] } }],
  };
});

const req = (method: string, body?: unknown) => new NextRequest('http://x/api/coach/packs/overview', {
  method, headers: { authorization: 'Bearer t' }, ...(body ? { body: JSON.stringify(body) } : {}),
});

describe('pure helpers', () => {
  it('club notation from joined pack paces', () => {
    expect(stepPaceText({ type: 'interval', targetPaceMinPerKm: 210, groupPaces: [{ min: 210, max: 210 }, { min: 220, max: 220 }, { min: 230, max: 230 }] } as never)).toBe('3:30 (3:40) ((3:50))');
    expect(stepPaceText({ type: 'recovery' } as never)).toBeNull();
  });
  it('numbers packs through resolveGroup and puts every pace on the club day', () => {
    const o = buildOverview({ weekStart: '2026-12-13', plan: { id: 'p1', parsed_workouts: plan }, groups: tables.groups as never, memberCounts: new Map([['g1', 2]]) });
    expect(o.packs.map((p) => [p.id, p.index])).toEqual([['g1', 1], ['g2', 2]]);
    expect(o.days[0]).toMatchObject({ date: '2026-12-15', paceText: '3:30 (3:40) ((3:50))' });
    expect(o.packs[1].days[0].paceText).toBe('3:40');
    expect(o.packs[0].push).toEqual({ packId: 'g1', athleteCount: 2 });
  });
  it('places a library workout on the date’s weekday', () => {
    expect(workoutForDate({ dayOfWeek: 0 }, '2026-12-15').dayOfWeek).toBe(2);
  });
});

describe('GET/POST /api/coach/packs/overview', () => {
  it('refuses a non-staff caller', async () => {
    denied = Response.json({ error: 'Staff only' }, { status: 403 });
    const { GET, POST } = await import('@/app/api/coach/packs/overview/route');
    expect((await GET(req('GET'))).status).toBe(403);
    expect((await POST(req('POST', {}))).status).toBe(403);
  });
  it('404 while the flag is off', async () => {
    flagOn = false;
    const { GET } = await import('@/app/api/coach/packs/overview/route');
    expect((await GET(req('GET'))).status).toBe(404);
  });
  it('GET answers the overview shape', async () => {
    tables.weekly_plans[0].week_start_date = (await import('@/lib/plans/workout-parsing')).getDisplayWeekStart(new Date());
    const { GET } = await import('@/app/api/coach/packs/overview/route');
    const j = await (await GET(req('GET'))).json();
    expect(j).toMatchObject({ hasPlan: true, planId: 'p1', splitsClubWorkouts: true });
    expect(j.packs[0]).toMatchObject({ id: 'g1', index: 1, memberCount: 2 });
  });
  it.each([['on', true, 'needed'], ['not read', null, 'unread'], ['off', false, undefined]] as const)('GET says whether the message of a workout for a pack waits for an approval: the switch %s', async (_n, is, says) => {
    const { resetSendApprovalMemo } = await import('@/lib/notifications/send-approval');
    const { GET } = await import('@/app/api/coach/packs/overview/route');
    gate = is; resetSendApprovalMemo();
    try {
      const r = await GET(req('GET')), j = await r.json();
      expect([r.status, j.packs.length, j.messageApproval, 'messageApproval' in j]).toEqual([200, 2, says, !!says]);
    } finally { gate = false; resetSendApprovalMemo(); }
  });
  it('POST forwards the library workout to the pack through push-workouts', async () => {
    const { POST } = await import('@/app/api/coach/packs/overview/route');
    const res = await POST(req('POST', { libraryItemId: 'L1', packId: 'g1', date: '2099-01-06' }));
    expect(res.status).toBe(200);
    expect(pushed[0]).toMatchObject({ auth: 'Bearer t', body: { athleteIds: ['a1', 'a2'], weekStartDate: '2099-01-04', workouts: [{ dayOfWeek: 2 }] } });
  });
  it('POST validates and answers 503 before migration 406', async () => {
    const { POST } = await import('@/app/api/coach/packs/overview/route');
    expect((await POST(req('POST', { packId: 'g1', date: '2099-01-06' }))).status).toBe(400);
    expect((await POST(req('POST', { libraryItemId: 'L1', packId: 'g1', date: '2000-01-01' }))).status).toBe(400);
    libraryMissing = true;
    expect((await POST(req('POST', { libraryItemId: 'L1', packId: 'g1', date: '2099-01-06' }))).status).toBe(503);
  });
});

describe('a workout saved for the whole club, sent to one pack', () => {
  const at = (sec: number) => ({ min: sec, max: sec });
  const step = (over: Row = {}) => ({
    order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace',
    targetPaceMinPerKm: 210, targetPaceMaxPerKm: 210, group2Pace: at(220), group3Pace: at(230), ...over,
  });
  const note = { notes: 'בקצב 3:30 (3:40) ((3:50))' };
  /** The one-day session as api/day-session keeps it: a repeat, whose steps carry the paces. */
  const club = (inner: Row, group: number | null = null) => {
    tables.workout_library = [{ id: 'L1', group_number: group, workout: { name: '6x1000', workoutName: '6x1000', steps: [{ ...inner, repeatCount: 6, repeatSteps: [inner] }] } }];
  };
  const PACKS = { g1: ['Group 1', '2:30'], g2: ['Group 2', '2:40'], g3: ['Group 3', '2:50'] };
  const send = async (packId: string) => {
    pushed.length = 0;
    const { POST } = await import('@/app/api/coach/packs/overview/route');
    const res = await POST(req('POST', { libraryItemId: 'L1', packId, date: '2099-01-06' }));
    const sent = (pushed[0] as { body: { workouts: Row[] } } | undefined)?.body.workouts[0];
    return { status: res.status, answer: await res.json(), sent };
  };
  /** What the watch prints on the rep. */
  const watchText = (w: Row | undefined) => JSON.stringify(convertToGarminWorkout(w as never, {}, { paceTarget: false })).match(/\d:\d\d/g);
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    tables.groups = Object.entries(PACKS).map(([id, [name, goal]]) => ({ id, name, coach_id: 'c1', pace_profile: { marathonGoal: `SUB ${goal}` } }));
    tables.athletes = Object.keys(PACKS).map((g) => ({ id: `a-${g}`, name: g, group_id: g, status: 'active' }));
  });

  it.each([['g1', '3:30'], ['g2', '3:40'], ['g3', '3:50']])('%s gets its own pace on the watch, %s, and no other', async (pack, pace) => {
    for (const more of [{}, note]) {
      club(step(more));
      const { status, sent } = await send(pack);
      expect(status).toBe(200);
      expect(new Set(watchText(sent))).toEqual(new Set([pace]));
      expect(JSON.stringify(sent)).not.toMatch(/group[23]Pace/);
      expect(sent).toMatchObject({ dayOfWeek: 2, name: '6x1000' });
    }
  });
  it('the copy is the one of the number the GET answers as `index`, also when the goals say another order', async () => {
    tables.weekly_plans = [];
    tables.groups.reverse();
    // By goal g3 would be the first pack and g1 the last.
    tables.groups.forEach((g) => { g.pace_profile = { marathonGoal: ({ g1: 'SUB 2:50', g2: 'SUB 2:40', g3: 'SUB 2:30' } as Row)[g.id as string] }; });
    club(step());
    const { GET } = await import('@/app/api/coach/packs/overview/route');
    const { packs } = await (await GET(req('GET'))).json() as { packs: Array<{ id: string; index: number }> };
    expect(packs.map((p) => [p.id, p.index])).toEqual([['g1', 1], ['g2', 2], ['g3', 3]]);
    for (const p of packs) expect(new Set(watchText((await send(p.id)).sent))).toEqual(new Set([['3:30', '3:40', '3:50'][p.index - 1]]));
  });
  it('a pack with no number: refused while the paces differ, sent as it is when they are the same', async () => {
    tables.groups[1].name = 'מתחילים'; // its goal alone gives it no number: the app shows none
    club(step());
    const no = await send('g2');
    expect(no).toMatchObject({ status: 409, answer: { code: 'pack_unknown', error: expect.stringContaining('לא נשלח לאף אחד') }, sent: undefined });
    club(step({ group2Pace: at(210), group3Pace: at(210) }));
    const yes = await send('g2');
    expect(yes.status).toBe(200);
    expect(watchText(yes.sent)).toContain('3:30');
  });
  it('a pace for each pack in the note alone counts as different', async () => {
    club(step({ targetType: 'no_target', targetPaceMinPerKm: undefined, targetPaceMaxPerKm: undefined, group2Pace: undefined, group3Pace: undefined, ...note }));
    expect(new Set(watchText((await send('g2')).sent))).toEqual(new Set(['3:40']));
  });
  it('a fourth group with no number in its name is refused, and is never the middle pack', async () => {
    tables.groups.push({ id: 'g4', name: 'נוער', coach_id: 'c1', pace_profile: null });
    tables.athletes.push({ id: 'a-g4', name: 'x', group_id: 'g4', status: 'active' });
    club(step());
    expect(await send('g4')).toMatchObject({ status: 409, answer: { code: 'pack_unknown' } });
  });
  it('a workout with no pace, and one saved for a pack, go out exactly as they were kept', async () => {
    tables.groups[2].name = 'מתחילים'; // neither asks which pack this is
    const free = step({ targetType: 'no_target', targetPaceMinPerKm: undefined, targetPaceMaxPerKm: undefined, group2Pace: undefined, group3Pace: undefined, notes: 'קל' });
    for (const [inner, group] of [[free, null], [step(note), 1]] as const) {
      club(inner, group);
      const { status, sent } = await send('g3');
      expect(status).toBe(200);
      expect(sent).toEqual({ ...JSON.parse(JSON.stringify(tables.workout_library[0].workout)), dayOfWeek: 2 });
    }
  });
});
