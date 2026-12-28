import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';
import { DEFAULT_ACADEMY_SETTINGS } from '@/lib/academy/settings';

/**
 * The step number of each lap (`laps[].wktStepIndex`) in /api/activities/stream, and the two answers
 * the app's laps view is built from. fixtures/runLapAnswers.json holds the real answers of both routes
 * for synthetic runs; RunLapTableTests.swift (the app) reads that same file, so a field the route does
 * not send can never again be assumed there. After a deliberate change: UPDATE_LAP_ANSWERS=1.
 */
const RUNNER = 'aaaaaaaa-0000-4000-8000-000000000001';
const ACT = 'aaaaaaaa-0000-4000-8000-0000000000c5';
const DATE = '2026-09-09'; // Wednesday of the plan week starting 2026-09-06
const FILE = path.join(__dirname, 'fixtures', 'runLapAnswers.json');

type Rows = Array<Record<string, unknown>>;
type RunCase = { plan: Record<string, unknown> | null; laps: Rows; steps: Rows | null };
const h = vi.hoisted(() => ({ caller: {} as Record<string, unknown>, run: null as unknown }));
const current = () => h.run as RunCase;

vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: vi.fn(async () => ({ denied: null, caller: h.caller })),
}));
vi.mock('@/lib/athletes/test-accounts', async (o) => ({
  ...(await o<typeof import('@/lib/athletes/test-accounts')>()),
  hiddenFromCaller: vi.fn(async () => false),
}));
vi.mock('@/lib/athletes/hr-trace-privacy', async (o) => ({
  ...(await o<typeof import('@/lib/athletes/hr-trace-privacy')>()),
  readHrTracePublic: vi.fn(async () => false),
}));
vi.mock('@/lib/academy/pairing-server', () => ({ academyTraineesNotYours: vi.fn(async () => []) }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: vi.fn(async () => DEFAULT_ACADEMY_SETTINGS) }));

/** The 1 Hz trace the laps were cut from. */
const seriesOf = (laps: Rows) => {
  const t = [0], d = [0];
  for (const l of laps) {
    const sec = Number(l.duration);
    for (let s = 0; s < sec; s++) { t.push(t[t.length - 1] + 1); d.push(d[d.length - 1] + Number(l.distance) / sec); }
  }
  return { t, d };
};
vi.mock('@/lib/garmin/stream-store', () => ({
  loadActivityStream: vi.fn(async () => ({ series: seriesOf(current().laps), laps: current().laps })),
}));

const sum = (laps: Rows, k: string) => laps.reduce((a, l) => a + Number(l[k]), 0);
const runRow = () => {
  const { laps, steps } = current();
  const distance = sum(laps, 'distance'), duration = sum(laps, 'duration');
  return {
    id: ACT, athlete_id: RUNNER, garmin_activity_id: 1, garmin_workout_id: null, activity_type: 'running', max_hr: null,
    start_time: `${DATE}T06:00:00Z`, distance, duration, moving_duration: duration,
    average_pace: Math.round(duration / (distance / 1000)), laps,
    executed_workout: steps ? { name: 'אימון', createdAt: null, steps } : null,
  };
};
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const seen: unknown[][] = [];
      const rows = (): unknown[] => {
        if (table === 'athlete_activities') return [runRow()];
        if (table === 'athletes') return [{ id: RUNNER, group_id: 'g1' }];
        if (table === 'groups') return [{ id: 'g1', name: 'Group A - SUB 2:30' }];
        const club = table === 'weekly_plans' && seen.some((a) => a[0] === 'coach_id');
        return club ? [{ week_start_date: '2026-09-06', parsed_workouts: { workouts: current().plan ? [current().plan] : [] }, created_at: '2026-09-05T00:00:00Z' }] : [];
      };
      const chain: unknown = new Proxy({}, {
        get: (_t, prop) => {
          if (typeof prop === 'symbol') return undefined;
          if (prop === 'then') return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok, bad);
          if (prop === 'maybeSingle' || prop === 'single') return async () => ({ data: rows()[0] ?? null, error: null });
          return (...args: unknown[]) => { seen.push(args); return chain; };
        },
      });
      return chain;
    },
  }),
}));

const stream = await import('@/app/api/activities/stream/route');
const segments = await import('@/app/api/academy/segments/route');

/** `step` null = a lap the watch stamped with no step. */
const lap = (distance: number, pace: number, step: number | null, intensityType?: string): Record<string, unknown> => ({
  distance, duration: Math.round(distance / 1000 * pace), averagePace: pace, averageHR: null, maxHR: null,
  ...(step == null ? {} : { wktStepIndex: step }), ...(intensityType ? { intensityType } : {}),
});
const stand = (sec: number, step: number): Record<string, unknown> => ({ distance: 0, duration: sec, averagePace: null, averageHR: null, maxHR: null, wktStepIndex: step, intensityType: 'REST' });
const paced = (type: string, meters: number, min: number, max: number) => ({ order: 1, type, durationType: 'distance', durationValue: meters, targetType: 'pace', targetPaceMinPerKm: min, targetPaceMaxPerKm: max });
const free = (type: string, durationType: string, durationValue?: number) => ({ order: 1, type, durationType, durationValue, targetType: 'no_target' });
const step = (stepIndex: number, intensity: string, durationType: string, value?: number, notes?: string) => ({
  stepIndex, intensity, durationType, ...(durationType === 'DISTANCE' ? { distanceM: value } : durationType === 'TIME' ? { durationSec: value } : {}), ...(notes ? { notes } : {}),
});
const plan = (name: string, km: number, steps: unknown[]) => ({ dayOfWeek: 3, name, distanceMinKm: km, distanceMaxKm: km, steps });

const blocks = plan('6 + 3 + 3', 14, [paced('warmup', 2000, 300, 330), free('recovery', 'open'), paced('active', 6000, 245, 250), paced('active', 3000, 235, 240), paced('active', 3000, 225, 230)]);
const CASES: Record<string, RunCase> = {
  // A warm-up, 3 × 1 km with a rest that ends on the Lap button (stood through twice, jogged once), 2 km steady that Auto Lap
  // cut in two, one stride, a cool-down by heart rate, and a lap after the workout ended. The third rep stopped at 600 m.
  mixed: {
    plan: plan('חזרות וקצב', 9, [
      paced('warmup', 2000, 330, 340),
      { order: 2, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: 3, repeatSteps: [paced('interval', 1000, 225, 235), free('recovery', 'open')] },
      paced('active', 2000, 250, 260), free('interval', 'distance', 100),
      { order: 5, type: 'cooldown', durationType: 'time', durationValue: 600, targetType: 'heart_rate', targetHrMinPct: 65, targetHrMaxPct: 75 },
    ]),
    steps: [
      step(0, 'WARMUP', 'DISTANCE', 2000, '5:30-5:40'), step(1, 'INTERVAL', 'DISTANCE', 1000, '3:45-3:55'), step(2, 'REST', 'OPEN'),
      { stepIndex: 3, intensity: null, durationType: 'REPEAT_UNTIL_STEPS_CMPLT', repeatFrom: 1, iterations: 3 },
      step(4, 'ACTIVE', 'DISTANCE', 2000, '4:10-4:20'), step(5, 'INTERVAL', 'DISTANCE', 100), step(6, 'COOLDOWN', 'TIME', 600, '65-75% דופק'),
    ],
    laps: [
      lap(2000, 350, 0, 'WARMUP'), lap(1000, 230, 1, 'INTERVAL'), stand(90, 2), lap(1000, 255, 1, 'INTERVAL'), stand(90, 2), lap(600, 230, 1, 'INTERVAL'),
      lap(200, 400, 2, 'REST'), lap(1000, 255, 4, 'ACTIVE'), lap(1000, 280, 4, 'ACTIVE'), lap(100, 200, 5, 'INTERVAL'), lap(1500, 400, 6, 'COOLDOWN'), lap(500, 400, null),
    ],
  },
  // The Lap button not pressed on the walk (readWorkout repairStuckOpenStep): the whole main part sits under the open recovery.
  stuckRest: {
    plan: blocks,
    steps: [step(0, 'WARMUP', 'DISTANCE', 2000, '5:00-5:30'), step(1, 'RECOVERY', 'OPEN', undefined, 'הליכה'), step(2, 'ACTIVE', 'DISTANCE', 6000, '4:05-4:10'),
      step(3, 'ACTIVE', 'DISTANCE', 3000, '3:55-4:00'), step(4, 'ACTIVE', 'DISTANCE', 3000, '3:45-3:50')],
    laps: [lap(1000, 320, 0, 'WARMUP'), lap(1000, 318, 0, 'WARMUP'), lap(1000, 337, 1, 'RECOVERY'),
      ...[248, 247, 246, 248, 249, 238, 237, 239, 228, 227, 229].map((p) => lap(1000, p, 1, 'RECOVERY')),
      lap(10, 300, 2, 'ACTIVE'), lap(4, 300, 3, 'ACTIVE'), lap(9, 300, 4, 'ACTIVE')],
  },
  // The same workout sent to the watch with no pace on any step, and its button pressed.
  noPacesOnWatch: {
    plan: blocks,
    steps: [step(0, 'WARMUP', 'DISTANCE', 2000), step(1, 'RECOVERY', 'OPEN'), step(2, 'ACTIVE', 'DISTANCE', 6000), step(3, 'ACTIVE', 'DISTANCE', 3000), step(4, 'ACTIVE', 'DISTANCE', 3000)],
    laps: [lap(2000, 320, 0, 'WARMUP'), lap(200, 700, 1, 'RECOVERY'), lap(6000, 248, 2, 'ACTIVE'), lap(3000, 238, 3, 'ACTIVE'), lap(3000, 228, 4, 'ACTIVE')],
  },
  // Not driven by a workout: 1 km Auto Laps with no step. The warm-up and the cool-down each ran a km over the plan.
  noSteps: {
    plan: plan('טמפו', 10, [paced('warmup', 2000, 330, 340), paced('active', 6000, 250, 260), paced('cooldown', 2000, 330, 340)]),
    steps: null,
    laps: [335, 335, 335, 255, 255, 255, 255, 255, 255, 335, 335, 335].map((p) => lap(1000, p, null, 'INTERVAL')),
  },
  // A tempo from the watch, Auto Lap on: each part's laps carry its step.
  tempo: {
    plan: plan('טמפו', 10, [paced('warmup', 2000, 330, 340), paced('active', 6000, 250, 260), paced('cooldown', 2000, 330, 340)]),
    steps: [step(0, 'WARMUP', 'DISTANCE', 2000, '5:30-5:40'), step(1, 'ACTIVE', 'DISTANCE', 6000, '4:10-4:20'), step(2, 'COOLDOWN', 'DISTANCE', 2000, '5:30-5:40')],
    laps: [...[335, 335].map((p) => lap(1000, p, 0, 'WARMUP')), ...[255, 254, 256, 280, 255, 255].map((p) => lap(1000, p, 1, 'ACTIVE')), ...[335, 335].map((p) => lap(1000, p, 2, 'COOLDOWN'))],
  },
  // 4 × 1 km with a jog that ends on the Lap button. After the second rep it was not pressed: the third is under the rest.
  repInRest: {
    plan: plan('4 × 1000', 7, [paced('warmup', 2000, 330, 340),
      { order: 2, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: 4, repeatSteps: [paced('interval', 1000, 225, 235), free('recovery', 'open')] }]),
    steps: [step(0, 'WARMUP', 'DISTANCE', 2000, '5:30-5:40'), step(1, 'INTERVAL', 'DISTANCE', 1000, '3:45-3:55'), step(2, 'RECOVERY', 'OPEN'),
      { stepIndex: 3, intensity: null, durationType: 'REPEAT_UNTIL_STEPS_CMPLT', repeatFrom: 1, iterations: 4 }],
    laps: [lap(2000, 335, 0, 'WARMUP'), lap(1000, 230, 1, 'INTERVAL'), lap(400, 400, 2, 'RECOVERY'), lap(1000, 231, 1, 'INTERVAL'), lap(400, 400, 2, 'RECOVERY'),
      lap(1000, 232, 2, 'RECOVERY'), lap(400, 410, 2, 'RECOVERY'), lap(1000, 233, 1, 'INTERVAL')],
  },
  noPlan: { plan: null, steps: null, laps: [320, 321, 322].map((p) => lap(1000, p, null, 'INTERVAL')) },
};

const ask = async (GET: (r: Request) => Promise<Response>, url: string) => {
  const res = await GET(new Request(`http://x/api/${url}`));
  expect(res.status).toBe(200);
  return res.json();
};
const readStream = () => ask(stream.GET, `activities/stream?activityId=${ACT}`);
const readSegments = () => ask(segments.GET, `academy/segments?athleteId=${RUNNER}&date=${DATE}&bands=1&verdict=1&activityId=${ACT}`);
const asRunner = () => { h.caller = { athleteId: RUNNER, isStaff: false, isSuperUser: false }; };
const asCoach = () => { h.caller = { athleteId: 'coach', isStaff: true, isSuperUser: false }; };
const asTeammate = () => { h.caller = { athleteId: 'teammate', isStaff: false, isSuperUser: false }; };

beforeEach(() => { asRunner(); h.run = CASES.mixed; });

describe('activities/stream: the step number of each lap', () => {
  const numbers = (body: { laps: Rows }) => body.laps.map((l) => ('wktStepIndex' in l ? l.wktStepIndex : 'absent'));

  it('the runner and staff get the stored number, 0 included; a lap with none has no key', async () => {
    const want = [0, 1, 2, 1, 2, 1, 2, 4, 4, 5, 6, 'absent'];
    for (const as of [asRunner, asCoach]) {
      as();
      const body = await readStream();
      expectIosContract('activities.stream', body);
      expect(numbers(body)).toEqual(want);
    }
  });

  it('a teammate gets what they got before: the same laps, no step number', async () => {
    const own = await readStream();
    asTeammate();
    const body = await readStream();
    expect(JSON.stringify(body)).not.toContain('wktStepIndex');
    expect(body.laps).toEqual(own.laps.map((l: Record<string, unknown>) => { const x = { ...l }; delete x.wktStepIndex; return x; }));
    expect(Object.keys(body.laps[0])).toEqual(['distance', 'duration', 'pace', 'hr', 'intensity']);
  });

  it('a standing rest is sent with its time and its step', async () => {
    expect((await readStream()).laps[2]).toEqual({ distance: 0, duration: 90, pace: null, hr: null, intensity: 'REST', wktStepIndex: 2 });
  });

  it('the seconds stood still are said of their kilometre to the runner and staff, never to a teammate', async () => {
    const stops = (body: { kmSplits: Rows }) => body.kmSplits.flatMap((k) => ('stopSec' in k ? [[k.km, k.stopSec]] : []));
    for (const as of [asRunner, asCoach]) {
      as();
      const body = await readStream();
      expectIosContract('activities.stream', body);
      expect(stops(body)).toEqual([[4, 90], [5, 90]]);
    }
    asTeammate();
    expect(JSON.stringify(await readStream())).not.toContain('stopSec');
  });

  it('a run with no workout on the watch answers as before', async () => {
    h.run = CASES.noSteps;
    expect(JSON.stringify(await readStream())).not.toContain('wktStepIndex');
  });
});

describe('the answers the app builds its laps view from', () => {
  it('fixtures/runLapAnswers.json is what the two routes answer', async () => {
    const got: Record<string, unknown> = {};
    for (const [name, run] of Object.entries(CASES)) {
      h.run = run;
      const answer = await readStream();
      delete answer.stream; // the 400-point chart: not what the laps view reads
      got[name] = { stream: answer, segments: await readSegments() };
    }
    const text = JSON.stringify(got, null, 1) + '\n';
    if (process.env.UPDATE_LAP_ANSWERS) writeFileSync(FILE, text);
    expect(JSON.parse(text)).toEqual(JSON.parse(readFileSync(FILE, 'utf8')));
  });
});
