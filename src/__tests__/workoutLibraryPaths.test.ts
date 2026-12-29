import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

/**
 * Item 140: every workout entered, from every path, is in the workout library by itself — for the
 * people the switch is on for, once per content, a trainee's workout as its structure only, and
 * after the reply, so a library that is down never touches the plan.
 *
 * The real routes and writers over an in-memory database; only sending, caches and the session are fakes.
 */
let db: ReturnType<typeof createMemoryDb>;
let me: Record<string, unknown>;
const jobs: Array<() => unknown> = [];
const sent = vi.fn(async () => ({ status: 'success' }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (job: () => unknown) => { jobs.push(job); } }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/week-setup/server', () => ({ logWeek: async () => {}, tellWeekAdmins: async () => {} }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {} }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), academyTraineesNotYours: async () => [] }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: () => sent() }));
vi.mock('@/lib/watch/own-week', () => ({ pushOwnWeek: async () => ({ status: 'no_watch' }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: () => sent(), notifyAthletes: () => sent() }));
vi.mock('@/lib/day-session/server', () => ({
  readDaySession: async () => ({ setup: true, session: null }),
  saveDaySession: async (row: Record<string, unknown>) => ({ id: 'd1', date: row.session_date, steps: row.steps, title: row.title }),
  claimNotify: async () => false, daySessionRecipients: async () => [], sendDaySessionPush: async () => 0,
}));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: me }) }));

const plans = await import('@/app/api/plans/route');
const daySession = await import('@/app/api/day-session/route');
const personal = await import('@/app/api/staff/personal-workout/route');
const builder = await import('@/lib/plan-builder/server');
const { writeWeek } = await import('@/lib/academy/coach-tools-server');
const lib = await import('@/lib/workouts/library');

const W = '2026-12-20';
const STAFF = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const TRAINEE = '33333333-3333-4333-8333-333333333333';

const step = (s: Partial<WorkoutStep>): WorkoutStep => ({ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'no_target', ...s });
/** Everything a trainee's workout may carry that must not reach the shared library. */
const theirs = (): ParsedWorkout => ({
  dayOfWeek: 2,
  name: 'סשן לדנה לוי',
  workoutName: 'דנה: חזרה מפציעה',
  description: 'דנה, לעצור אם כואבת הברך',
  steps: [
    step({ type: 'warmup', durationValue: 2000, notes: 'הברך של דנה' }),
    step({
      order: 2, type: 'interval', durationType: 'open', durationValue: undefined, repeatCount: 5,
      repeatSteps: [
        step({ type: 'interval', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 251, targetPaceMaxPerKm: 257, group2Pace: { min: 263, max: 269 } as never, notes: 'דנה 4:11' }),
        step({ order: 2, type: 'recovery', durationType: 'time', durationValue: 90, targetType: 'heart_rate', targetHrMinPct: 61, targetHrMaxPct: 67 }),
      ],
    }),
    step({ order: 3, type: 'cooldown', durationValue: 1000 }),
  ],
});
const PRIVATE = ['דנה', 'ברך', 'פציעה', 'notes', 'description', '251', '257', '263', '269', '4:11', 'targetPace', 'group2Pace', 'Hr', TRAINEE];

const library = () => db.tables.workout_library;
const settle = async () => { while (jobs.length) await jobs.shift()!(); };
const on = (scope: { club?: boolean; person?: string }) => {
  db.tables.feature_enablements = [
    ...(scope.club ? [{ feature: 'workout_library', scope_type: 'club', scope_id: '*', enabled: true }] : []),
    ...(scope.person ? [{ feature: 'workout_library', scope_type: 'athlete', scope_id: scope.person, enabled: true }] : []),
    { feature: 'personal_race_workout', scope_type: 'club', scope_id: '*', enabled: true },
  ];
};
const send = (url: string, method: string, body: unknown) => new Request(`http://x${url}`, { method, body: JSON.stringify(body) }) as never;
const LIBRARY = ['id', 'fingerprint', 'name', 'workout_type', 'distance_km', 'duration_sec', 'group_number', 'workout', 'source_plan_id', 'first_seen_at', 'last_seen_at'];

function fresh(withLibrary = true) {
  jobs.length = 0;
  sent.mockClear();
  me = { athleteId: STAFF, role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true, email: 's', name: 'S' };
  db = createMemoryDb({
    schema: {
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'original_input', 'parsed_workouts', 'status', 'created_at'],
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      athletes: ['id', 'name', 'group_id', 'role', 'extra_roles', 'is_academy', 'garmin_auth', 'coach_id', 'status', 'birth_date', 'is_youth', 'approved', 'email', 'is_super_user'],
      workout_deliveries: ['athlete_id', 'workout_date', 'status', 'plan_id', 'workout_key'],
      // Read when a draft is saved again: was it ever sent (lib/plans/given-plan)?
      activity_plan_matches: ['weekly_plan_id', 'workout_key'],
      app_settings: ['key', 'value', 'updated_at'],
      ...(withLibrary ? { workout_library: LIBRARY } : {}),
    },
    unique: { workout_library: [['fingerprint']] },
    defaults: {
      weekly_plans: () => ({ id: uid(), athlete_id: null }), weekly_plan_versions: () => ({ id: uid(), created_at: new Date().toISOString() }),
      workout_library: () => ({ id: uid() }),
    },
  });
  db.client.storage = { from: () => ({ list: async () => ({ data: [], error: null }) }) };
  db.tables.athletes.push(...[STAFF, OTHER, TRAINEE].map((id) => ({ id, name: 'x', group_id: null, role: id === TRAINEE ? 'athlete' : 'admin', extra_roles: [], is_academy: id === TRAINEE, approved: true, birth_date: '1980-01-01', is_youth: false })));
  on({ person: STAFF });
}
// A row carries the time it was made, and the private paces are looked for in the whole row: at 11:24:11 the clock said "4:11".
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-21T08:00:00Z') }); fresh(); });
afterEach(() => { vi.useRealTimers(); });

/** Every path a person enters a workout by. `one` = written for a single trainee. */
const PATHS: Array<{ path: string; one: boolean; enter: (w: ParsedWorkout) => Promise<unknown> }> = [
  { path: 'POST /api/plans, the club week', one: false, enter: (w) => plans.POST(send('/api/plans', 'POST', { coach_id: COACH_ID, week_start_date: W, original_input: '', status: 'draft', parsed_workouts: { workouts: [w] } })) },
  { path: 'POST /api/plans, one trainee', one: true, enter: (w) => plans.POST(send('/api/plans', 'POST', { coach_id: COACH_ID, week_start_date: W, original_input: '', status: 'draft', athlete_id: TRAINEE, parsed_workouts: { workouts: [w] } })) },
  {
    path: 'PUT /api/plans, one trainee', one: true, enter: async (w) => {
      if (!db.tables.weekly_plans.length) db.tables.weekly_plans.push({ id: 'p1', coach_id: COACH_ID, athlete_id: TRAINEE, week_start_date: W, status: 'draft', parsed_workouts: { workouts: [] } });
      return plans.PUT(send('/api/plans', 'PUT', { plan_id: 'p1', parsed_workouts: { workouts: [w] } }));
    },
  },
  { path: 'academy day', one: true, enter: (w) => builder.writeIndividualWeek(db.client as never, { athleteId: TRAINEE, weekStart: W, parsed: { workouts: [w] } as never, status: 'pushed', by: STAFF }) },
  { path: 'academy week (copy, missed week)', one: true, enter: (w) => writeWeek(db.client as never, { athleteId: TRAINEE, weekStart: W, workouts: [w], pushDays: [], enteredBy: STAFF }) },
  { path: 'one-day session', one: false, enter: (w) => daySession.PUT(send('/api/day-session', 'PUT', { date: '2026-12-22', startTime: '19:00', place: '', quickText: '', title: 'חמש פעמים קילומטר', steps: w.steps, nutrition: [], publish: true, notify: false })) },
  {
    path: 'personal race workout', one: true, enter: () => personal.POST(send('/api/staff/personal-workout', 'POST', {
      athleteId: TRAINEE, date: '2026-12-22', workout: { name: 'דנה ולנסיה', steps: [{ durationType: 'distance', durationValue: 3000, notes: 'דנה 4:11' }] },
    })),
  },
];

/** A path that answers a request took it: nothing below may pass on a save that was refused. */
const took = (answer: unknown) => { if (answer instanceof Response) expect([200, 201]).toContain(answer.status); };

describe.each(PATHS)('$path', ({ one, enter }) => {
  it('is saved after the reply, once, whoever is asked for has the switch', async () => {
    took(await enter(theirs()));
    expect(library()).toHaveLength(0); // the reply did not wait for it
    await settle();
    expect(library()).toHaveLength(1);
    took(await enter(theirs()));
    await settle();
    expect(library()).toHaveLength(1);
    expect(library()[0].name).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
  });

  it('is not saved while the switch is on for somebody else only', async () => {
    on({ person: OTHER });
    await enter(theirs());
    await settle();
    expect(library()).toHaveLength(0);
  });

  it('is saved when the switch is on for the club', async () => {
    on({ club: true });
    await enter(theirs());
    await settle();
    expect(library()).toHaveLength(1);
  });

  if (one) it('goes in with nothing of the trainee', async () => {
    await enter(theirs());
    await settle();
    const [row] = library();
    // The row's own times are not the trainee's: a save at 05:34:11 holds "4:11", and its milliseconds can be 251.
    const kept = JSON.stringify(row).replace(/"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, '"time"');
    for (const secret of PRIVATE) expect(kept, secret).not.toContain(secret);
    expect(row).toMatchObject({ source_plan_id: null, group_number: null });
  });
});

it('a one-day session that is not published yet stays out', async () => {
  const r = await daySession.PUT(send('/api/day-session', 'PUT', { date: '2026-12-22', startTime: '19:00', place: '', quickText: '', title: 'טיוטה', steps: theirs().steps, nutrition: [], publish: false, notify: false }));
  expect(r.status).toBe(200);
  await settle();
  expect(library()).toHaveLength(0);
});

it('a failed library save leaves the plan saved and answered as usual', async () => {
  fresh(false);
  on({ person: STAFF });
  const r = await plans.POST(send('/api/plans', 'POST', { coach_id: COACH_ID, week_start_date: W, original_input: '', status: 'draft', parsed_workouts: { workouts: [theirs()] } }));
  expect(r.status).toBe(201);
  await settle();
  expect(db.tables.weekly_plans).toHaveLength(1);
});

describe('the plan builder', () => {
  const draft = (over: Record<string, unknown>) => {
    const v = { id: uid(), week_start: W, version: 1, state: 'draft', athlete_id: TRAINEE, body: { workouts: [theirs()] }, plan_id: null, publish_at: null, publish_opts: null, published_at: null, created_by: STAFF, ...over };
    db.tables.weekly_plan_versions.push(v);
    return v as never;
  };
  const quiet = { notify: false, push: false, overwriteWatch: false };

  it('asks for the one who publishes', async () => {
    await builder.publishVersion(db.client as never, draft({ created_by: OTHER }), quiet, STAFF);
    await settle();
    expect(library()).toHaveLength(1);
    expect(library()[0].source_plan_id).toBeNull();
  });

  it('a scheduled publish has nobody signed in: it asks for the one who wrote it', async () => {
    await builder.publishVersion(db.client as never, draft({}), quiet, null);
    await settle();
    expect(library()).toHaveLength(1);
    fresh();
    await builder.publishVersion(db.client as never, draft({ created_by: OTHER }), quiet, null);
    await settle();
    expect(library()).toHaveLength(0);
  });
});

describe('a trainee workout as structure', () => {
  const rows = (w: ParsedWorkout) => lib.libraryRowsFromPlan({ workouts: [w] }, 'p1', 'now', { personal: true });

  it('two trainees, other paces and words: one key', () => {
    const other = theirs();
    other.name = 'יוסי';
    other.steps[1].repeatSteps![0].targetPaceMinPerKm = 300;
    other.steps[1].repeatSteps![0].notes = undefined;
    expect(rows(other)).toEqual(rows(theirs()));
  });

  it('other structure: other key', () => {
    const six = theirs();
    six.steps[1].repeatCount = 6;
    expect(rows(six)[0].fingerprint).not.toBe(rows(theirs())[0].fingerprint);
  });

  it('is named by its structure, and its estimates do not follow the paces', () => {
    expect(rows(theirs())[0].name).toContain('5 × 1 ק״מ');
    const slow = theirs();
    slow.steps[1].repeatSteps![0].targetPaceMinPerKm = 420;
    slow.steps[1].repeatSteps![0].targetPaceMaxPerKm = 430;
    expect(rows(slow)[0].duration_sec).toBe(rows(theirs())[0].duration_sec);
  });

  it('a length that is only in the words: the number goes in, the words do not', () => {
    const [row] = rows({ dayOfWeek: 1, name: 'x', steps: [step({ durationType: 'open', durationValue: undefined, notes: '50 דקות עם דנה' })] });
    expect((row.workout.steps as WorkoutStep[])[0]).toEqual({ order: 1, type: 'active', targetType: 'no_target', durationType: 'time', durationValue: 3000 });
  });

  it('sets inside sets have a name; a run with no named effort is not called easy', () => {
    const inner = step({ type: 'interval', durationType: 'open', durationValue: undefined, repeatCount: 2, repeatSteps: [step({ type: 'interval', durationValue: 2000 })] });
    const sets = step({ type: 'interval', durationType: 'open', durationValue: undefined, repeatCount: 3, repeatSteps: [inner, step({ order: 2, type: 'recovery', durationType: 'time', durationValue: 120 })] });
    expect(rows({ dayOfWeek: 1, name: 'x', steps: [sets] })[0].name).toBe('3 × (2 × 2 ק״מ)');
    expect(rows({ dayOfWeek: 1, name: 'x', steps: [step({ durationValue: 3000, targetType: 'pace', targetPaceMinPerKm: 240, targetPaceMaxPerKm: 245 })] })[0].name).toBe('3 ק״מ');
    expect(rows({ dayOfWeek: 1, name: 'x', steps: [step({ durationValue: 3000, targetZone: 'easy' })] })[0].name).toBe('3 ק״מ קל');
  });

  it('no clean copy, no row: work whose content is only words', () => {
    expect(rows({ dayOfWeek: 1, name: 'x', steps: [step({ durationType: 'open', durationValue: undefined, notes: 'לפי ההרגשה, דנה' })] })).toEqual([]);
    expect(rows({ dayOfWeek: 1, name: 'x', steps: [step({ type: 'other' as never })] })).toEqual([]);
  });

  it('a named effort stays, an unknown word in its place does not', () => {
    const zone = (targetZone: string) => (rows({ dayOfWeek: 1, name: 'x', steps: [step({ durationType: 'time', durationValue: 1200, targetZone })] })[0].workout.steps as WorkoutStep[])[0].targetZone;
    expect(zone('tempo')).toBe('tempo');
    expect(zone('דנה')).toBeUndefined();
  });
});

describe('reading', () => {
  const save = (parsed: unknown, personalOne: boolean) => lib.saveWorkoutsToLibrary(db.client as never, { planId: 'p', parsed, by: STAFF, personal: personalOne });

  it('a trainee structure a club workout already shows is not listed twice; without the club one it is', async () => {
    await save({ workouts: [theirs()] }, true);
    await settle();
    const alone = await lib.readWorkoutLibrary(db.client as never, { limit: 50 });
    expect(alone.items).toHaveLength(1);
    await save({ group1: { workouts: [{ ...theirs(), name: 'שלישי', workoutName: '5 × 1000', description: 'קבוצתי' }] } }, false);
    await settle();
    const both = await lib.readWorkoutLibrary(db.client as never, { limit: 50 });
    expect(library()).toHaveLength(2);
    expect(both.items.map((i) => i.name)).toEqual(['5 × 1000']);
    expect(JSON.stringify(both.items)).not.toContain('fingerprint');
    // Two rows were read and one is shown: `more` goes by what was read.
    expect(both.more).toBe(false);
    expect(await lib.readWorkoutLibrary(db.client as never, { limit: 2 })).toMatchObject({ more: true, items: [{ name: '5 × 1000' }] });
  });
});

describe('who enters is passed on', () => {
  it.each(['src/app/api/academy/copy-week/route.ts', 'src/app/api/academy/missed-week/route.ts'])('%s: every week written says by whom', (file) => {
    const src = readFileSync(file, 'utf8');
    expect(src.match(/enteredBy: caller\.athleteId \?\? null/g)?.length).toBe(src.match(/await writeWeek\(/g)?.length);
  });
  it.each(['import-program', 'reimport'])('plans/%s: the club week, by the caller', (r) => {
    expect(readFileSync(`src/app/api/plans/${r}/route.ts`, 'utf8')).toMatch(/by: auth\.user\.athleteId \?\? null, personal: false/);
  });
});
