import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergePersonalDays, weekStartOf } from '@/lib/plans/personal-week';
import type { ParsedWorkout } from '@/lib/ai/types';
import { israelToday } from '@/lib/utils';

// The staff "race workout for one runner" service: the week merge (the TypeScript twin of
// add_personal_workout, migration 176) and the route's gates.

const w = (dayOfWeek: number, name: string): ParsedWorkout => ({ dayOfWeek, name, steps: [] });

describe('weekStartOf', () => {
  it('returns the Sunday of the week (weeks start on Sunday)', () => {
    expect(weekStartOf('2026-12-06')).toBe('2026-12-06'); // a Sunday
    expect(weekStartOf('2026-12-09')).toBe('2026-12-06');
    expect(weekStartOf('2026-12-12')).toBe('2026-12-06');
    expect(weekStartOf('2026-11-01')).toBe('2026-11-01');
  });
});

describe('mergePersonalDays', () => {
  const race = w(0, 'ולנסיה 2:45');

  it('swaps the day in the flat list and every pace group, and flags it manual', () => {
    const club = {
      workouts: [w(0, 'club sun'), w(2, 'club tue')],
      group1: { workouts: [w(0, 'g1 sun'), w(3, 'g1 wed')], paces: 'x' },
      group2: { workouts: [w(2, 'g2 tue')] },
      group3: { workouts: [w(0, 'g3 sun')] },
    };
    const out = mergePersonalDays(club, [race]) as any;
    expect(out.manual).toBe(true);
    expect(out.workouts.map((x: ParsedWorkout) => x.name)).toEqual(['club tue', 'ולנסיה 2:45']);
    expect(out.group1.workouts.map((x: ParsedWorkout) => x.name)).toEqual(['g1 wed', 'ולנסיה 2:45']);
    expect(out.group1.paces).toBe('x');
    expect(out.group2.workouts.map((x: ParsedWorkout) => x.name)).toEqual(['g2 tue', 'ולנסיה 2:45']);
    expect(out.group3.workouts.map((x: ParsedWorkout) => x.name)).toEqual(['ולנסיה 2:45']);
  });

  it('does not mutate the club blob it was given', () => {
    const club = { workouts: [w(0, 'club sun')] };
    mergePersonalDays(club, [race]);
    expect(club.workouts[0].name).toBe('club sun');
    expect((club as any).manual).toBeUndefined();
  });

  it('starts from an empty week when the club has none', () => {
    expect(mergePersonalDays(null, [race])).toEqual({ workouts: [race], manual: true });
  });

  it('leaves a group with no workouts list alone', () => {
    const out = mergePersonalDays({ workouts: [], group1: { note: 'n' } }, [race]) as any;
    expect(out.group1).toEqual({ note: 'n' });
  });
});

// ── The route's gates ──
let session: any = { ok: false, status: 401, error: 'Unauthorized' };
let flagOn = false;
type Runner = { approved?: boolean; status?: string; birth_date: string | null; is_youth: boolean | null; role: string; extra_roles: string[] };
const ADULT: Runner = { approved: true, status: 'active', birth_date: '1980-01-01', is_youth: false, role: 'runner', extra_roles: [] };
let runner = ADULT;
let agesFail = false;
let deliveredKey = 'personal-2026-12-06';
let deliveredPlan = 'p';
let askedPlan: string | null = null;
const save = vi.fn(async () => ({ planId: 'p', weekStartDate: '2026-12-06' }));
const push = vi.fn(async () => ({ status: 'ok' }));

vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => session,
  authError: (r: { status: number; error: string }) => new Response(JSON.stringify({ error: r.error }), { status: r.status }),
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn }));
vi.mock('@/lib/plans/personal-week', async (orig) => ({ ...(await orig<any>()), savePersonalWorkout: (...a: unknown[]) => (save as any)(...a) }));
vi.mock('@/lib/watch/own-week', () => ({ pushOwnWeek: (...a: unknown[]) => (push as any)(...a) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => {
    const q: any = {
      select: () => q, eq: (c: string, v: string) => { if (c === 'plan_id') askedPlan = v; return q; }, limit: () => Promise.resolve({ data: askedPlan !== deliveredPlan ? [] : [{ workout_date: '2026-12-06', workout_key: deliveredKey }] }),
      maybeSingle: () => Promise.resolve({ data: { id: ATH } }),
      in: () => Promise.resolve(agesFail ? { data: null, error: { code: '57014', message: 'canceled' } } : { data: [{ id: ATH, ...runner }], error: null }),
    };
    return { from: () => q };
  },
}));

const ATH = '11111111-1111-4111-8111-111111111111';
const body = { athleteId: ATH, date: '2026-12-06', workout: { name: 'ולנסיה 2:45', steps: [{ durationType: 'distance', durationValue: 3000, notes: '3:55-3:59' }, { durationType: 'open' }] } };
const call = async (b: unknown = body) => {
  const { POST } = await import('@/app/api/staff/personal-workout/route');
  return POST(new Request('http://x/api/staff/personal-workout', { method: 'POST', body: JSON.stringify(b) }));
};
const user = (over: Record<string, unknown>) => ({ ok: true, user: { athleteId: 'me', role: 'athlete', roles: ['athlete'], isStaff: false, isSuperUser: false, ...over } });

describe('POST /api/staff/personal-workout', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-06T10:00:00Z') }); save.mockClear(); push.mockClear(); flagOn = false; runner = ADULT; agesFail = false; });
  afterEach(() => { vi.useRealTimers(); });

  it('401 signed out', async () => {
    session = { ok: false, status: 401, error: 'Unauthorized' };
    expect((await call()).status).toBe(401);
  });

  it('403 for a plain runner and for an academy coach, and writes nothing', async () => {
    flagOn = true;
    session = user({});
    expect((await call()).status).toBe(403);
    session = user({ role: 'academy_coach', roles: ['academy_coach'], isStaff: true });
    expect((await call()).status).toBe(403);
    expect(save).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('404 for staff while the flag is off, and writes nothing', async () => {
    session = user({ role: 'admin', roles: ['admin'], isStaff: true });
    expect((await call()).status).toBe(404);
    expect(save).not.toHaveBeenCalled();
  });

  it('400 on a distance step with no distance', async () => {
    flagOn = true;
    session = user({ role: 'coach', roles: ['coach'], isStaff: true });
    const bad = { ...body, workout: { name: 'x', steps: [{ durationType: 'distance' }] } };
    expect((await call(bad)).status).toBe(400);
  });

  it('only the pack\'s library workout is on the watch that day: never "it is on Garmin"', async () => {
    flagOn = true;
    session = user({ role: 'admin', roles: ['admin'], isStaff: true });
    deliveredKey = 'pack:lib:2026-12-06';
    try { expect(await (await call()).json()).toMatchObject({ onGarmin: false, push: 'ok' }); } finally { deliveredKey = 'personal-2026-12-06'; save.mockClear(); push.mockClear(); }
  });

  it('only the club\'s workout is on the watch that day: never "it is on Garmin"', async () => {
    flagOn = true;
    session = user({ role: 'admin', roles: ['admin'], isStaff: true });
    deliveredPlan = 'club';
    try { expect(await (await call()).json()).toMatchObject({ onGarmin: false, push: 'ok' }); } finally { deliveredPlan = 'p'; }
  });

  it.each([
    ['yesterday', '2026-12-05', '2026-12-06T10:00:00Z', 400],
    ['the day before, a moment after midnight in Israel', '2026-12-06', '2026-12-06T22:00:01Z', 400],
    ['today, in the last minute in Israel', '2026-12-06', '2026-12-06T21:59:30Z', 200],
    ['tomorrow', '2026-12-07', '2026-12-06T10:00:00Z', 200],
  ])('%s: %s at %s', async (_what, date, now, status) => {
    flagOn = true;
    vi.setSystemTime(new Date(now));
    session = user({ role: 'coach', roles: ['coach'], isStaff: true });
    const res = await call({ ...body, date });
    expect(res.status).toBe(status);
    if (status === 400) expect(await res.json()).toEqual({ error: 'התאריך הזה כבר עבר, והאימון לא נשמר ולא נשלח. אפשר לבחור את היום או תאריך מאוחר יותר.', code: 'past_date' });
    expect(save).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    expect(push).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });

  it('a day that is over, with the switch off: 404 as before', async () => {
    session = user({ role: 'coach', roles: ['coach'], isStaff: true });
    expect((await call({ ...body, date: '2026-12-01' })).status).toBe(404);
  });

  it('flag on: saves for that athlete only, pushes their week, answers with the read-back', async () => {
    flagOn = true;
    session = user({ role: 'admin', roles: ['admin'], isStaff: true });
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ onGarmin: true, push: 'ok', weekStartDate: '2026-12-06' });
    const [, id, date, workout] = save.mock.calls[0] as any[];
    expect(id).toBe(ATH);
    expect(date).toBe('2026-12-06');
    expect(workout.steps).toEqual([
      { order: 1, type: 'active', durationType: 'distance', durationValue: 3000, targetType: 'no_target', notes: '3:55-3:59' },
      { order: 2, type: 'active', durationType: 'open', targetType: 'no_target' },
    ]);
    expect(push).toHaveBeenCalledWith(ATH, '2026-12-06', { planId: 'p', date: '2026-12-06' });
  });

  const yearsAgo = (n: number, days = 0) => { const [y, m, d] = israelToday().split('-').map(Number); return new Date(Date.UTC(y - n, m - 1, d + days)).toISOString().slice(0, 10); };

  it.each([
    ['no birth date', { birth_date: null }], ['an empty birth date', { birth_date: '' }], ['21 tomorrow', { birth_date: yearsAgo(21, 1) }],
    ['the youth mark', { is_youth: true }], ['a mark that was not read', { is_youth: null }], ['the role u21', { extra_roles: ['u21'] }],
  ])('%s: refused for every caller, with no reason, and nothing is written or sent', async (_what, over) => {
    flagOn = true;
    runner = { ...ADULT, ...over };
    // The last one writes it for themselves: the rule is about the runner, whoever asks.
    for (const who of [{ role: 'admin', roles: ['admin'], isStaff: true }, { role: 'coach', roles: ['coach'], isStaff: true }, { isSuperUser: true }, { athleteId: ATH, role: 'coach', roles: ['coach'], isStaff: true }]) {
      session = user(who);
      const res = await call();
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'אי אפשר לשלוח מכאן אימון לרץ הזה.', code: 'forbidden' });
    }
    expect(save).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it.each([['not approved yet', { approved: false }], ['removed', { status: 'removed' }]])('%s: refused with the same words, and nothing is written or sent', async (_what, over) => {
    flagOn = true;
    runner = { ...ADULT, ...over };
    session = user({ role: 'admin', roles: ['admin'], isStaff: true });
    const res = await call();
    expect([res.status, await res.json()]).toEqual([403, { error: 'אי אפשר לשלוח מכאן אימון לרץ הזה.', code: 'forbidden' }]);
    expect(save).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('21 today: as every adult', async () => {
    flagOn = true;
    runner = { ...ADULT, birth_date: yearsAgo(21) };
    session = user({ role: 'coach', roles: ['coach'], isStaff: true });
    expect((await call()).status).toBe(200);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('the age cannot be read: 503, and nothing is written or sent', async () => {
    flagOn = true;
    agesFail = true;
    session = user({ role: 'admin', roles: ['admin'], isStaff: true });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await call();
    expect([res.status, (await res.json()).code]).toEqual([503, 'unavailable']);
    expect(save).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('while the switch is off the runner is not asked about: 404 as before', async () => {
    runner = { ...ADULT, birth_date: null };
    session = user({ role: 'admin', roles: ['admin'], isStaff: true });
    expect((await call()).status).toBe(404);
  });
});
