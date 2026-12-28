import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * T123 GET /api/packs/:id/leader-status — gate (leader of that pack / staff, flag off → 404),
 * shape, and that a leader never gets a score, pace, HR or message text.
 */

const gate = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ requirePackLeader: (...a: unknown[]) => gate(...a) }));
const flagOn = vi.fn();
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: (...a: unknown[]) => flagOn(...a),
  enablementRows: async () => [],
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-12-15' }));
vi.mock('@/lib/packs/server', () => ({
  loadPack: async (_db: unknown, id: string) => (id === 'pack-1' ? { id, name: 'דבוקה 2', groupIndex: 2 } : null),
  packMembers: async () => [
    { athleteId: 'a1', name: 'אבי', avatarUrl: null, lastSeenAt: null },
    { athleteId: 'a2', name: 'בני', avatarUrl: null, lastSeenAt: null },
    { athleteId: 'a3', name: 'גל', avatarUrl: null, lastSeenAt: null },
  ],
}));
vi.mock('@/lib/academy/ask-coach-unhandled-server', () => ({
  loadUnhandled: async () => ({ rows: [{ athleteId: 'a2', name: 'בני', askedAt: '2026-12-14T08:00:00Z', waitingHours: 30, lastText: 'SECRET', groupId: null }], degraded: false }),
}));
let laneUnknown = false;
let traineesDown = false;
const { PackLaneUnknownError } = await import('@/lib/groups/pack-lane');
const run = (distance: number) => ({ workoutName: 'ריצה', name: 'ריצה', steps: [{ type: 'run', durationType: 'distance', durationValue: distance }] });
vi.mock('@/lib/packs/leader-status', async (orig) => {
  const real = await orig<typeof import('@/lib/packs/leader-status')>();
  return {
    ...real,
    ownWeekIds: async () => new Set(),
    traineeIds: async () => (traineesDown ? Promise.reject(new Error('down')) : new Set(['a3'])),
    packWeekWorkouts: async () => laneUnknown ? Promise.reject(new PackLaneUnknownError('pack-1')) : ({ weekStart: '2026-12-13', workouts: [{ dayOfWeek: 0, ...run(10000) }, { dayOfWeek: 1, ...run(8000) }, { dayOfWeek: 2, ...run(5000) }, { dayOfWeek: 4, ...run(12000) }] }),
    weekRuns: async () => new Map([['a1', [
      { id: 'r1', date: '2026-12-13', distance: 10050, duration: 3000, averageHr: 150, averagePace: 300 },
      { id: 'r2', date: '2026-12-14', distance: 3000, duration: 900 },
    ]]]),
  };
});

const { GET } = await import('@/app/api/packs/[id]/leader-status/route');
const { dayStatus, planDays } = await import('@/lib/packs/leader-status');
const { isDayDone } = await import('@/lib/plans/day-outcome');
const real = await vi.importActual<typeof import('@/lib/packs/leader-status')>('@/lib/packs/leader-status');
const { createMemoryDb } = await import('./helpers/memory-db');
const req = () => new Request('https://x.test/api/packs/pack-1/leader-status', { headers: { authorization: 'Bearer t' } });
const p = (id = 'pack-1') => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  gate.mockReset(); flagOn.mockReset();
  gate.mockResolvedValue({ denied: null, caller: { athleteId: 'leader-1' }, asLeader: true });
  flagOn.mockResolvedValue(true);
});

describe('leader-status gate', () => {
  it('passes the gate’s refusal through', async () => {
    gate.mockResolvedValue({ denied: new Response('{}', { status: 403 }), caller: {}, asLeader: false });
    expect((await GET(req(), p())).status).toBe(403);
  });
  it('404 while the flag is off', async () => {
    flagOn.mockResolvedValue(false);
    const r = await GET(req(), p());
    expect(r.status).toBe(404);
    expect((await r.json()).code).toBe('feature_off');
  });
  it('409 when nobody can say which week is the pack\'s: never "no plan"', async () => {
    laneUnknown = true;
    const r = await GET(req(), p());
    laneUnknown = false;
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: 'pack_unclear' });
  });
  it('404 for an unknown pack', async () => {
    expect((await GET(req(), p('nope'))).status).toBe(404);
  });
});

describe('leader-status shape', () => {
  it('returns the week day by day and a status per member per day', async () => {
    const r = await GET(req(), p());
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.weekStart).toBe('2026-12-13');
    expect(body.hasPlan).toBe(true);
    expect(body.days).toHaveLength(7);
    expect(body.days[0]).toMatchObject({ date: '2026-12-13', dayOfWeek: 0, hasWorkout: true });
    expect(body.days[0].workout).toBeUndefined();
    const a1 = body.members.find((m: any) => m.athleteId === 'a1');
    expect(a1.days.map((d: any) => d.status)).toEqual(['done', 'partial', 'pending', 'rest', 'upcoming', 'rest', 'rest']);
    expect(a1).toMatchObject({ doneCount: 2, dueCount: 2, waitingForCoach: null }); // today's workout waits, it is not missed
    const a2 = body.members.find((m: any) => m.athleteId === 'a2');
    expect(a2.days[0].status).toBe('missed');
    expect(a2.dueCount).toBe(a2.days.filter((d: any) => ['done', 'partial', 'missed'].includes(d.status)).length);
    expect(a2.dueCount).toBeGreaterThan(a2.doneCount);
    expect(a2.waitingForCoach).toEqual({ since: '2026-12-14T08:00:00Z', waitingHours: 30 });
  });
  it('an academy trainee is not marked by the pack\'s plan: no marks, 0 of 0, and the reason', async () => {
    const { members } = await (await GET(req(), p())).json();
    expect(members.find((m: any) => m.athleteId === 'a3')).toEqual({
      athleteId: 'a3', name: 'גל', avatarUrl: null, days: [], doneCount: 0, dueCount: 0, noMarks: 'academy_trainee', waitingForCoach: null,
    });
    expect(members.filter((m: any) => m.noMarks === null)).toHaveLength(2);
  });
  it('who is a trainee was not read: an error, never a trainee marked as missing', async () => {
    traineesDown = true;
    const r = await GET(req(), p());
    traineesDown = false;
    expect(r.status).toBe(500);
  });
  it('never carries a score, pace, HR or the message text', async () => {
    const text = JSON.stringify(await (await GET(req(), p())).json());
    for (const bad of ['SECRET', 'score', 'pace', 'Hr', 'verdict', 'distance']) expect(text).not.toContain(bad);
  });
});

describe('dayStatus', () => {
  const w = [{ name: 'קל', type: 'easy', optional: false, kmMin: 10, kmMax: 10, kmFrom: 'coach' as const }];
  it('rest without a workout, upcoming after today', () => {
    expect(dayStatus(null, '2026-12-13', '2026-12-15', [])).toBe('rest');
    expect(dayStatus(w, '2026-12-16', '2026-12-15', [])).toBe('upcoming');
  });
  it('pending today with no run, missed before', () => {
    expect(dayStatus(w, '2026-12-15', '2026-12-15', [])).toBe('pending');
    expect(dayStatus(w, '2026-12-14', '2026-12-15', [])).toBe('missed');
  });
});

/** The rule of the runner's own week: what the app's DayWorkouts.required asks for, everything run that day, from 80%. */
describe('a day against what was run on it', () => {
  const SUN = '2026-12-13';
  const work = (o: object) => ({ dayOfWeek: 0, name: 'קל', distanceMinKm: 10, distanceMaxKm: 10, steps: [{ stepOrder: 1, type: 'active', durationType: 'open', targetType: 'no_target' }], ...o }) as any;
  const after = (workouts: object[], ...km: number[]) => {
    const d = planDays(SUN, workouts.map(work))[0];
    return [d.hasWorkout, dayStatus(d.asked, SUN, '2026-12-15', km.map((k, i) => ({ id: `r${i}`, date: SUN, distance: k * 1000, duration: 1 })))];
  };

  it.each<[string, object]>([
    ['optional', { optional: true }],
    ['optional by its name only', { name: 'ערב אופציה' }],
    ['strength', { name: 'אימון כוח' }],
    ['a rest row with a name', { name: 'מנוחה', distanceMinKm: undefined, distanceMaxKm: undefined, steps: [] }],
  ])('%s: not running is not missed, and running is not marked', (_name, o) => {
    expect(after([o])).toEqual([false, 'rest']);
    expect(after([o], 5)).toEqual([false, 'rest']);
  });
  it('beside a workout, they are not asked for', () => {
    const day = [{ name: 'טמפו' }, { name: 'ערב אופציה', optional: true, partIndex: 2 }, { name: 'אימון כוח', partIndex: 3 }];
    expect(after(day, 10)).toEqual([true, 'done']);
    expect(after(day)).toEqual([true, 'missed']);
  });
  it('a warm-up, the main part and a cool-down recorded apart are one workout', () => {
    expect(after([{}], 2, 6, 2)).toEqual([true, 'done']);
  });
  it('done from 80%, partial below it', () => {
    expect(after([{}], 8)).toEqual([true, 'done']);
    expect(after([{}], 7.9)).toEqual([true, 'partial']);
  });
  it('two workouts are both asked for', () => {
    const day = [{ name: 'בוקר', distanceMinKm: 6, distanceMaxKm: 6 }, { name: 'טמפו', partIndex: 2 }];
    expect(after(day, 6, 10)).toEqual([true, 'done']);
    expect(after(day, 10)).toEqual([true, 'partial']);
    expect(after(day, 16)).toEqual([true, 'done']); // both in one recording
  });
  it('two workouts are not added up: one cut short is partly, as the runner sees it', () => {
    const day = [{ name: 'בוקר', distanceMinKm: 6, distanceMaxKm: 6 }, { name: 'טמפו', distanceMinKm: 12, distanceMaxKm: 12, partIndex: 2 }];
    expect(after(day, 14, 3)).toEqual([true, 'partial']); // 17 of 18 km, and the second run is half of its workout
    expect(after(day, 5, 6)).toEqual([true, 'partial']);
    expect(after(day, 13)).toEqual([true, 'partial']); // the long one alone
    expect(after(day, 9.6, 4.8)).toEqual([true, 'done']); // 80% of each
    expect(after(day, 9.6, 4.7)).toEqual([true, 'partial']);
  });
  it('a range the coach wrote keeps its short end on a day of two', () => {
    const day = [{ distanceMinKm: 8, distanceMaxKm: 13 }, { name: 'ערב', distanceMinKm: 4, distanceMaxKm: 4, partIndex: 2 }];
    expect(after(day, 7.8, 4)).toEqual([true, 'done']);
    expect(after(day, 7.7, 4)).toEqual([true, 'partial']);
  });
  it('a hard workout cut short is not made whole by a jog; an easy run is only its kilometres', () => {
    const session = (type: string) => [{ name: 'x', type, optional: false, kmMin: 10, kmMax: 10, kmFrom: 'coach' as const }];
    expect(isDayDone(session('tempo'), [7, 6])).toBe(false);
    expect(isDayDone(session('easy'), [7, 6])).toBe(true);
  });
});

describe('what is read', () => {
  const db = () => createMemoryDb({ schema: {
    athletes: ['id', 'is_academy'],
    athlete_activities: ['id', 'athlete_id', 'activity_type', 'start_time', 'distance', 'duration', 'moving_duration'],
  } });
  it('a ride is no run', async () => {
    const m = db();
    const at = { athlete_id: 'a1', start_time: '2026-12-13T06:00:00Z', duration: 1800, moving_duration: null };
    m.tables.athlete_activities.push(
      { id: 'r', activity_type: 'treadmill_running', distance: 5000, ...at },
      { id: 'b', activity_type: 'cycling', distance: 30000, ...at },
    );
    expect((await real.weekRuns(m.client as never, ['a1'], '2026-12-13')).get('a1')!.map((r) => r.id)).toEqual(['r']);
  });
  it('a run with a distance and no time counts; a time with no distance does not', async () => {
    const m = db();
    const at = { athlete_id: 'a1', activity_type: 'running', start_time: '2026-12-13T06:00:00Z', moving_duration: null };
    m.tables.athlete_activities.push(
      { id: 'null', distance: 8000, duration: null, ...at },
      { id: 'zero', distance: 8000, duration: 0, ...at },
      { id: 'none', distance: null, duration: 1800, ...at },
    );
    const runs = (await real.weekRuns(m.client as never, ['a1'], '2026-12-13')).get('a1')!;
    expect(runs.map((r) => r.id).sort()).toEqual(['null', 'zero']);
    expect(runs.every((r) => r.duration === 0)).toBe(true);
  });
  it('the trainees, and a failed read throws', async () => {
    const m = db();
    m.tables.athletes.push({ id: 'a1', is_academy: true }, { id: 'a2', is_academy: false }, { id: 'a3', is_academy: null });
    expect([...await real.traineeIds(m.client as never, ['a1', 'a2', 'a3'])]).toEqual(['a1']);
    delete (m.tables as Record<string, unknown>).athletes;
    await expect(real.traineeIds(m.client as never, ['a1'])).rejects.toThrow();
  });
});
