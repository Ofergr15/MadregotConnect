// 28.12: a second workout saved BEFORE the one that is there, with no part number. The day was numbered again, the saved workout got
// a new key, and it went to the watches again. Every door that saves a week, and the real sender on a Garmin in memory. No switch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { COACH_ID } from '@/lib/constants';
import { FakeGarminClient, NOW, WEEK, dateOf, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/plans/cache', async (orig) => ({ ...(await orig<object>()), revalidateWeeklyPlans: () => {} }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'coach', isStaff: true } }) }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { isStaff: true, name: 'coach', athleteId: 'coach' } }), authError: () => new Response(null, { status: 401 }) }));
const { keepSavedKeys, lostNumbers } = await import('@/lib/plans/keep-keys');
const { normalizeParsedWorkouts } = await import('@/lib/plans/normalize-plan');
const { daySorted } = await import('@/lib/plans/day-order').then((m) => ({ daySorted: (l: ParsedWorkout[]) => [...l].sort(m.byPlace) }));
const { planWatchChanges } = await import('@/lib/watch/changes');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { saveWeekPlanRow } = await import('@/lib/plans/save-week');
const { draftVersionOf } = await import('@/lib/plan-builder/draft-version');
const { PUT } = await import('@/app/api/plans/route');
const { PUT: BUILDER } = await import('@/app/api/plan-builder/weeks/[week]/route');

const DAY = 4;
/** As an older app or the website sends a new one: no number, no key. */
const fresh = (name: string, km = 5, more: object = {}): ParsedWorkout => {
  const { workoutKey: _k, ...plain } = w.workout(DAY, name);
  return { ...plain, ...more, steps: [{ ...plain.steps[0], durationValue: km * 1000 }] } as never;
};
const list = (x: unknown) => (x as { workouts: ParsedWorkout[] }).workouts;
const norm = (...ws: ParsedWorkout[]) => normalizeParsedWorkouts({ workouts: ws });
const keys = (ws: ParsedWorkout[]) => Object.fromEntries(list(norm(...ws)).map((x) => [x.name, x.workoutKey]));
const order = (ws: ParsedWorkout[]) => daySorted(ws).map((x) => x.name);
/** The row as the client got it, with what an old one drops. */
const old = (x: ParsedWorkout) => { const { partIndex: _i, partKind: _k, partCount: _c, workoutKey: _w, dayPlace: _p, ...rest } = x; return rest as ParsedWorkout; };
const bytes = (x: unknown) => JSON.stringify(x);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  w = watchWorld();
  (w.tables as Record<string, unknown[]>).plan_edit_locks = [];
});
afterEach(() => vi.useRealTimers());

describe('the numbers of a day that came without them', () => {
  const kept = (saved: ParsedWorkout[], sent: ParsedWorkout[], used?: Map<number, number>) => list(keepSavedKeys([norm(...saved)], { workouts: sent }, used));

  it('a morning one before the saved one: the saved one keeps its key, the new one gets a free number, the order stays', () => {
    const stored = list(norm(fresh('A', 10)));
    for (const sent of [[fresh('B'), stored[0]], [fresh('B'), old(stored[0])]]) {
      expect(keys(sent).A).not.toBe(stored[0].workoutKey); // as it was
      const got = kept(stored, sent);
      expect(keys(got)).toEqual({ A: stored[0].workoutKey, B: 'day-4-part-2-main' });
      expect(order(got)).toEqual(['B', 'A']);
    }
  });
  it('one after it: the saved one stays the one it was', () => {
    const stored = list(norm(fresh('A', 10)));
    expect(keys([old(stored[0]), fresh('B')]).A).toBe('day-4-part-1-main'); // as it was: another key
    const got = kept(stored, [old(stored[0]), fresh('B')]);
    expect(keys(got)).toEqual({ A: 'day-4-part-1-single', B: 'day-4-part-2-main' });
    expect(got.some((x) => x.dayPlace)).toBe(false);
  });
  it('edited in the same save: known by the key it carries, by its name, or by what is run in it', () => {
    const [a] = list(norm(fresh('A', 10)));
    for (const edited of [{ ...a, partIndex: undefined, name: 'Other', description: 'x' }, { ...old(a), steps: fresh('A', 14).steps }, { ...old(a), name: 'A2' }]) {
      const got = list(norm(...kept([a], [fresh('B', 3), edited as ParsedWorkout])));
      expect(got[1].workoutKey).toBe(a.workoutKey);
    }
  });
  it('one of two is taken out and another is added: no key moves, and the free number is above every used one', () => {
    const two = list(norm(fresh('A', 10), fresh('B', 6)));
    const left = kept(two, [old(two[1])]);
    expect(keys(left)).toEqual({ B: two[1].workoutKey });
    const again = kept(left, [old(left[0]), fresh('C', 3)], new Map([[DAY, 2]]));
    expect(keys(again)).toEqual({ B: two[1].workoutKey, C: 'day-4-part-3-main' });
    // Put before it, the saved one has its number by the order too: nothing would move, so the day is saved as it was till now.
    expect(keys(kept(left, [fresh('C', 3), old(left[0])], new Map([[DAY, 2]]))).B).toBe(two[1].workoutKey);
  });
  it('the three packs get the same numbers', () => {
    const saved = { group1: norm(fresh('A', 10)), group2: norm(fresh('A', 9)), group3: norm(fresh('A', 8)) };
    const sent = { group1: { workouts: [fresh('B'), old(saved.group1.workouts[0])] }, group2: { workouts: [fresh('B'), old(saved.group2.workouts[0])] }, group3: { workouts: [fresh('B'), old(saved.group3.workouts[0])] } };
    const got = keepSavedKeys([saved], sent);
    for (const g of ['group1', 'group2', 'group3'] as const) expect(keys(got[g].workouts)).toEqual({ A: 'day-4-part-1-single', B: 'day-4-part-2-main' });
  });

  it.each<[string, (a: ParsedWorkout, b: ParsedWorkout) => [ParsedWorkout[], ParsedWorkout[]]]>([
    ['a new one after it', (a, b) => [[a], [a, b]]],
    ['a new one before it', (a, b) => [[a], [b, a]]],
    ['one of two taken out', (a, b) => [[a, b], [a]]],
    ['the first of two taken out', (a, b) => [[a, b], [b]]],
  ])('the same week saved again by a client with no numbers and no kinds: %s', (_n, make) => {
    const [before, after] = make(fresh('A', 10), fresh('B', 6));
    const saved = list(norm(...before));
    const first = list(norm(...kept(saved, after.map(old))));
    for (const x of first) { const was = saved.find((s) => s.name === x.name); if (was) expect(x.workoutKey).toBe(was.workoutKey); }
    const again = list(norm(...kept(first, daySorted(first).map(old))));
    expect(keys(again)).toEqual(keys(first));
  });
  it.each([['rest', { name: 'מנוחה', steps: [] }], ['words only', { name: 'כוח', description: 'x', steps: [] }]])(
    'a row with no steps (%s) in a week that is stored without numbers has its place in the numbers', (_n, row) => {
      const rest = { dayOfWeek: DAY, description: '', ...row } as unknown as ParsedWorkout;
      const stored = { workouts: [rest, fresh('A', 10)] };
      const watch = list(norm(...stored.workouts)).find((x) => x.name === 'A')!.workoutKey;
      const save = (sent: ParsedWorkout[]) => list(norm(...list(keepSavedKeys([stored], { workouts: sent })))).find((x) => x.name === 'A')!.workoutKey;
      expect(save([rest, fresh('A', 10)])).toBe(watch);
      expect(save([rest, fresh('B', 5), fresh('A', 10)])).toBe(watch);
      expect(save([fresh('A', 10)])).toBe(watch);
    });
  it('random days, saved twice: a workout that is saved never gets another key', () => {
    let seed = 143;
    const roll = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    const pool = () => ['A', 'B', 'C', 'D'].map((n, i) => fresh(n, 4 + i * 3)).concat([{ dayOfWeek: DAY, name: 'מנוחה', description: '', steps: [] } as unknown as ParsedWorkout]);
    const some = () => { const all = pool(), out: ParsedWorkout[] = []; for (let n = 1 + roll(3); n > 0; n--) out.push(...all.splice(roll(all.length), 1)); return out; };
    const save = (saved: unknown, sent: ParsedWorkout[]) => norm(...list(keepSavedKeys([saved], { workouts: sent })));
    const run = (week: unknown) => Object.fromEntries(list(week).filter((x) => x.steps.length).map((x) => [x.name, x.workoutKey]));
    for (let i = 0; i < 400; i++) {
      const first = some();
      let week = (roll(2) ? { workouts: first } : norm(...first)) as unknown;
      let was = run(norm(...first));
      for (let k = 0; k < 3; k++) {
        const next = save(week, some().map(old)), now = run(next);
        for (const n of Object.keys(now)) if (was[n]) expect([i, k, n, now[n]]).toEqual([i, k, n, was[n]]);
        const again = save(next, daySorted(list(next)).map(old));
        expect([i, k, run(again)]).toEqual([i, k, now]);
        week = again; was = now;
      }
    }
  });

  it('every day that keeps its keys is the very same object', () => {
    const one = list(norm(fresh('A', 10)));
    const two = list(norm(fresh('A', 10), fresh('B', 6)));
    const same: Array<[ParsedWorkout[], ParsedWorkout[]]> = [
      [one, one], [one, [old(one[0])]], [one, [fresh('Z', 21)]], [two, two], [two, two.map(old)], [two, [two[1], two[0]]], [two, [two[1]]], [[], [fresh('B'), fresh('A')]],
      [one, [fresh('B', 5, { partIndex: 2 }), one[0]]], // the app of today: the numbers came
      [one, [one[0], { ...fresh('B'), dayOfWeek: 4 }]],
      [two, [{ ...old(two[0]), name: 'A ערב' }, old(two[1])]], // named the evening one: that is what it is now
    ];
    for (const [saved, sent] of same) { const week = { workouts: sent }; expect(keepSavedKeys([{ workouts: saved }], week)).toBe(week); }
    const junk = { original: 1 };
    expect(keepSavedKeys([null, undefined], junk)).toBe(junk);
  });
});

describe('every door that saves a week', () => {
  const row = (athlete: string | null = null) => {
    w.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: athlete, week_start_date: WEEK, status: 'pushed', parsed_workouts: norm(fresh('A', 10)), created_at: '2026-12-19T00:00:00Z' } as never);
    return list(norm(fresh('A', 10)))[0];
  };
  const stored = () => list(w.tables.weekly_plans[0].parsed_workouts);
  const put = (body: object) => PUT(new Request('http://x/api/plans', { method: 'PUT', body: JSON.stringify({ plan_id: 'p', ...body }) }) as never);
  const DONE = { A: 'day-4-part-1-single', B: 'day-4-part-2-main' };

  it('the website: PUT /api/plans', async () => {
    const a = row();
    expect((await put({ parsed_workouts: { workouts: [fresh('B'), old(a)] } })).status).toBe(200);
    expect(keys(stored())).toEqual(DONE);
    expect(order(stored())).toEqual(['B', 'A']);
  });
  it('a number of one that was sent and taken out is not given again', async () => {
    const a = row();
    w.tables.workout_deliveries.push({ id: 'd', athlete_id: 'a', plan_id: 'p', workout_key: 'day-4-part-2-evening', workout_date: dateOf(DAY) } as never);
    await put({ parsed_workouts: { workouts: [fresh('B'), old(a)] } });
    expect(keys(stored())).toEqual({ A: a.workoutKey, B: 'day-4-part-3-main' });
  });
  it('POST /api/plans, the club\'s week and a trainee\'s', async () => {
    for (const who of [null, 'a']) {
      w.tables.weekly_plans.length = 0;
      const a = row(who);
      const r = await saveWeekPlanRow(w.client as never, { weekStart: WEEK, parsed: { workouts: [fresh('B'), old(a)] }, status: 'pushed', by: 'coach', kind: 'pwa', athleteId: who });
      expect(r.error).toBeNull();
      expect(keys(stored())).toEqual(DONE);
    }
  });
  it('the plan builder: an older app\'s draft over a week that is out, saved twice', async () => {
    const a = row();
    w.tables.weekly_plan_versions.push({ id: 'v1', week_start: WEEK, version: 1, state: 'published', plan_id: 'p', athlete_id: null, body: { workouts: [a] }, source: null, created_by: 'coach', created_at: '2026-12-19T00:00:00Z', published_at: '2026-12-19T00:00:00Z' } as never);
    const save = async (workouts: ParsedWorkout[]) => {
      const r = await BUILDER(new Request('http://x', { method: 'PUT', body: JSON.stringify({ body: { workouts } }) }) as never, { params: Promise.resolve({ week: WEEK }) });
      return list((await r.json()).draft.body);
    };
    const first = await save([fresh('B'), old(a)]);
    expect(keys(first)).toEqual(DONE);
    expect(order(first)).toEqual(['B', 'A']);
    expect(keys(await save([fresh('B', 7), old(a)]))).toEqual(DONE);
  });
  it('a builder week that never went out is saved as it came', async () => {
    const save = (workouts: ParsedWorkout[]) => BUILDER(new Request('http://x', { method: 'PUT', body: JSON.stringify({ body: { workouts } }) }) as never, { params: Promise.resolve({ week: WEEK }) });
    await save([fresh('A', 10)]);
    const r = await save([fresh('B'), fresh('A', 10)]);
    expect(list((await r.json()).draft.body).map((x) => [x.name, x.partIndex, x.dayPlace])).toEqual([['B', undefined, undefined], ['A', undefined, undefined]]);
  });
});

describe('one taken out and another added in the same save', () => {
  const kept = (saved: ParsedWorkout[], sent: ParsedWorkout[], ran: string[]) => list(keepSavedKeys([norm(...saved)], { workouts: sent }, null, new Set(ran)));
  it('only of such a day is it asked who ran', () => {
    const [a, b] = list(norm(fresh('A', 10), fresh('B', 6)));
    const lost = (saved: ParsedWorkout[], sent: ParsedWorkout[]) => lostNumbers([{ workouts: saved }], { workouts: sent });
    expect(lost([a], [fresh('Z', 21)])).toEqual(['day-4-part-1']);
    expect(lost([a, b], [fresh('Z', 21), old(b)])).toEqual(['day-4-part-1']);
    for (const [saved, sent] of [[[a], [old(a)]], [[a], [fresh('B'), old(a)]], [[a, b], [old(b)]], [[a], []], [[], [fresh('Z')]], [[a], [fresh('Z', 21, { partIndex: 1 })]]]) expect(lost(saved, sent)).toEqual([]);
  });
  it('the one that was run keeps its number; not run, the very same object', () => {
    const [a, b] = list(norm(fresh('A', 10), fresh('B', 6)));
    expect(keys(kept([a], [fresh('Z', 21)], ['day-4-part-1']))).toEqual({ Z: 'day-4-part-2-single' });
    expect(keys(kept([a, b], [fresh('Z', 21), old(b)], ['day-4-part-1']))).toEqual({ Z: 'day-4-part-3-main', B: b.workoutKey });
    const week = { workouts: [fresh('Z', 21), old(b)] };
    for (const ran of [[], ['day-4-part-2'], ['day-3-part-1']]) expect(keepSavedKeys([norm(a, b)], week, null, new Set(ran))).toBe(week);
  });
  it.each([
    ['a run is matched to it', () => w.tables.activity_plan_matches.push({ id: 'm', activity_id: 'r', athlete_id: 'a', weekly_plan_id: 'p', workout_key: 'day-4-part-1-single' } as never), 'day-4-part-2-single'],
    ['it was sent and marked done', () => w.tables.workout_deliveries.push({ id: 'd', athlete_id: 'a', plan_id: 'p', workout_key: 'day-4-part-1-single', workout_date: dateOf(DAY), device_confirmed_at: 'x' } as never), 'day-4-part-2-single'],
    ['it was sent only', () => w.tables.workout_deliveries.push({ id: 'd', athlete_id: 'a', plan_id: 'p', workout_key: 'day-4-part-1-single', workout_date: dateOf(DAY), device_confirmed_at: null } as never), 'day-4-part-1-single'],
    ['the run is of another week', () => w.tables.activity_plan_matches.push({ id: 'm', activity_id: 'r', athlete_id: 'a', weekly_plan_id: 'q', workout_key: 'day-4-part-1-single' } as never), 'day-4-part-1-single'],
  ])('saved over the week: %s', async (_n, had, key) => {
    for (const door of ['put', 'post']) {
      for (const t of ['weekly_plans', 'activity_plan_matches', 'workout_deliveries'] as const) (w.tables[t] as unknown[]).length = 0;
      w.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', parsed_workouts: norm(fresh('A', 10)), created_at: '2026-12-19T00:00:00Z' } as never);
      had();
      const parsed = { workouts: [fresh('Z', 21)] };
      if (door === 'put') expect((await PUT(new Request('http://x/api/plans', { method: 'PUT', body: JSON.stringify({ plan_id: 'p', parsed_workouts: parsed }) }) as never)).status).toBe(200);
      else expect((await saveWeekPlanRow(w.client as never, { weekStart: WEEK, parsed, status: 'pushed', by: 'coach', kind: 'pwa', athleteId: null })).error).toBeNull();
      expect(keys(list(w.tables.weekly_plans[0].parsed_workouts))).toEqual({ Z: key });
    }
  });
});

describe('the same save sent again, because its answer was lost', () => {
  let a: ParsedWorkout;
  const versions = () => w.tables.weekly_plan_versions as unknown as Array<{ id: string; state: string; body: unknown; source: { rev?: string } | null; publish_at?: string | null }>;
  const send = async (body: object) => {
    const r = await BUILDER(new Request('http://x', { method: 'PUT', body: JSON.stringify(body) }) as never, { params: Promise.resolve({ week: WEEK }) });
    return { status: r.status, json: await r.json() };
  };
  /** The week is out; `opened` is what the page was opened on. */
  const out = async () => {
    [a] = list(norm(fresh('A', 10)));
    w.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', parsed_workouts: { workouts: [a] }, created_at: '2026-12-19T00:00:00Z' } as never);
    versions().push({ id: 'v1', week_start: WEEK, version: 1, state: 'published', plan_id: 'p', athlete_id: null, body: { workouts: [a] }, source: null, created_by: 'coach', created_at: '2026-12-19T00:00:00Z', published_at: '2026-12-19T00:00:00Z' } as never);
    return draftVersionOf(versions()[0] as never)!;
  };
  const timed = async () => {
    await out();
    (w.tables.feature_enablements as unknown[]).push({ feature: 'coach_plan_deadline', scope_type: 'club', scope_id: '*', enabled: true });
    const at = new Date(Date.now() + 3_600_000).toISOString();
    versions().push({ id: 'v2', week_start: WEEK, version: 2, state: 'scheduled', publish_at: at, publish_opts: {}, plan_id: 'p', athlete_id: null, body: { workouts: [a] }, source: { timedBy: 'coach' }, created_by: 'coach', created_at: '2026-12-20T00:00:00Z' } as never);
    return { at, opened: draftVersionOf(versions()[1] as never)! };
  };
  const KEYS = { A: 'day-4-part-1-single', B: 'day-4-part-2-main' };

  it('a new one with no number before a saved one: the same draft, not "somebody changed it"', async () => {
    const save = { draftVersion: await out(), publishedId: 'v1', body: { workouts: [fresh('B'), a] } };
    const one = await send(save), before = bytes(versions());
    for (let i = 0; i < 2; i++) {
      const again = await send(save);
      expect([again.status, again.json.draft]).toEqual([200, one.json.draft]);
    }
    expect(bytes(versions())).toBe(before);
    expect(keys(list(one.json.draft.body))).toEqual(KEYS);
  });
  it('the same over a draft that stood, and with an important mark the page does not know', async () => {
    (w.tables.weekly_plans as unknown[]).length = 0;
    await out();
    const first = await send({ body: { workouts: [{ ...a, important: true }] } });
    const save = { draftVersion: first.json.draft.draftVersion, publishedId: 'v1', body: { workouts: [fresh('B'), old(a), fresh('C', 3)] } };
    const one = await send(save), again = await send(save);
    expect([one.status, again.status]).toEqual([200, 200]);
    expect(again.json.draft).toEqual(one.json.draft);
  });
  it('somebody else changed it since: still 409, and theirs stays', async () => {
    const save = { draftVersion: await out(), publishedId: 'v1', body: { workouts: [fresh('B'), a] } };
    const one = await send(save);
    for (const theirs of [[fresh('B', 7), a], [a], [fresh('C', 3), fresh('B'), a]]) {
      const now = await send({ body: { workouts: theirs } });
      expect(now.json.draft.draftVersion).not.toBe(one.json.draft.draftVersion);
      const before = bytes(versions());
      expect(await send(save)).toMatchObject({ status: 409, json: { code: 'draft_changed' } });
      expect(bytes(versions())).toBe(before);
    }
  });
  it('another body in the same draft with no hash of its own save: 409', async () => {
    const save = { draftVersion: await out(), publishedId: 'v1', body: { workouts: [fresh('B'), a] } };
    await send(save);
    const v = versions()[1]; // as a writer that keeps the rest of `source`
    v.body = { workouts: [a] }; v.source = { ...v.source, rev: 'another' };
    expect((await send(save)).status).toBe(409);
  });
  it('a timed week with coach_plan_deadline: stays timed with the same content, and a change of somebody else is 409', async () => {
    const { at, opened } = await timed();
    const save = { draftVersion: opened, publishedId: 'v1', keepTiming: true, body: { workouts: [fresh('B'), a] } };
    const one = await send(save), before = bytes(versions());
    expect(one.json.draft).toMatchObject({ state: 'scheduled', publish_at: at });
    expect(keys(list(one.json.draft.body))).toEqual(KEYS);
    const again = await send(save);
    expect([again.status, again.json.draft]).toEqual([200, one.json.draft]);
    expect(bytes(versions())).toBe(before);
    const theirs = await send({ keepTiming: true, body: { workouts: [fresh('B', 7), a] } });
    expect(theirs.json.draft.state).toBe('scheduled');
    expect(await send(save)).toMatchObject({ status: 409, json: { code: 'draft_changed' } });
    expect(versions().at(-1)).toMatchObject({ state: 'scheduled', publish_at: at, source: { rev: theirs.json.draft.source.rev } });
  });
});

it('the watches: the one they have is not told as changed', async () => {
  w.runner('a');
  const [a] = list(norm(fresh('A', 10, { partKind: 'main' })));
  w.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', parsed_workouts: { workouts: [a] }, created_at: '2026-12-19T00:00:00Z' } as never);
  await pushWeekToAthlete({
    supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: [a],
    weekStartDate: WEEK, planId: 'p', paceTarget: false, notify: false, cleanDayOnce: true,
  });
  expect(w.tables.workout_deliveries.map((x) => x.workout_key)).toEqual([a.workoutKey]);
  const told = async (ws: ParsedWorkout[]) => {
    (w.tables.weekly_plans[0] as { parsed_workouts: unknown }).parsed_workouts = norm(...ws);
    return (await planWatchChanges('p', w.client as never)).days.map((d) => d.key);
  };
  expect(await told([a])).toEqual([]);
  const sent = [fresh('B'), old(a)];
  expect(await told(sent)).toContain(a.workoutKey); // as it was: B took the key, and A was behind on every watch
  expect(await told(list(keepSavedKeys([norm(a)], { workouts: sent })))).not.toContain(a.workoutKey);
  expect(keys(list(w.tables.weekly_plans[0].parsed_workouts))).toEqual({ A: a.workoutKey, B: 'day-4-part-2-main' });
});
