import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { effortFromPace, toLibrarySteps, type BookStep } from '@/lib/academy/book-steps';
import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * B-04: taking a trainee's week back keeps its workouts in the row. The next single day a coach sent was
 * merged into them and the row was marked as sent, so the whole withdrawn week was the trainee's plan again.
 */

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-10-11T06:00:00+03:00'));
afterAll(() => { vi.useRealTimers(); });
const WEEK = '2026-10-11';

const sent = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (o: { athlete: { id: string }; plannedWorkouts: ParsedWorkout[] }) => {
    sent.push(...o.plannedWorkouts.map((w) => w.name));
    return { athleteId: o.athlete.id, athleteName: '', status: 'success' };
  },
}));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => { throw new Error('no Stream in tests'); } }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }) }));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyPlanSaved: async () => {}, notifyMissedWeek: async () => {}, notifyPaceUpdate: async () => {} }));
vi.mock('@/lib/academy/pairing-server', () => ({
  requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'coach', isSuperUser: false }, pair: null }),
  visibleTraineeIds: async () => visible,
}));
let db: ReturnType<typeof createMemoryDb>;
let versionsDown = false;
let visible: Set<string> | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({
  from: (t: string) => { if (t === 'weekly_plan_versions' && versionsDown) throw new Error('down'); return db.client.from(t); },
}) }));

const dayPlan = await import('@/app/api/academy/day-plan/route');
const { buildCoachTools } = await import('@/lib/academy/coach-tools-build');
const copyWeek = await import('@/app/api/academy/copy-week/route');
const { takenBackIds } = await import('@/lib/plans/given-plan');
const { publishVersion, saveDraft, unpublish, weekState, writeIndividualWeek } = await import('@/lib/plan-builder/server');
const { saveWeekPlanRow } = await import('@/lib/plans/save-week');
const { applyPaceAdjust } = await import('@/lib/academy/coach-tools');
const { reresolveFuturePlans } = await import('@/lib/academy/coach-tools-server');
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));

const A = uid();
const B = uid();
const run = (dayOfWeek: number, name: string) => ({
  dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }],
}) as ParsedWorkout;
const model: BookStep[] = [{ kind: 'reps', count: 5, work: { measure: 'distance', value: 1000 }, effort: effortFromPace(245, 270), rest: { length: { measure: 'time', value: 120 }, mode: 'jog' } }];
const send = async (recipients: string[]) => {
  const r = await dayPlan.POST(new Request('http://x/api/academy/day-plan', { method: 'POST', body: JSON.stringify({ date: '2026-10-13', recipients, workout: { name: 'new', notes: null, steps: toLibrarySteps(model) } }) }));
  return { status: r.status, results: ((await r.json()).results ?? []) as Array<{ status: string; reason?: string }> };
};
const row = (id: string | null) => db.tables.weekly_plans.find((r) => r.athlete_id === id)!;
const names = (id: string) => (row(id).parsed_workouts.workouts as ParsedWorkout[]).map((w) => `${w.dayOfWeek} ${w.name}`);
/** A published week, with its version. */
const plan = (athlete_id: string | null, workouts: ParsedWorkout[], status = 'pushed', week = WEEK) => {
  const id = uid();
  db.tables.weekly_plans.push({ id, coach_id: COACH_ID, athlete_id, week_start_date: week, original_input: '', parsed_workouts: { workouts }, status, created_at: '2026-10-01T00:00:00Z' });
  if (status === 'pushed') db.tables.weekly_plan_versions.push({ id: uid(), week_start: week, athlete_id, version: 1, body: { workouts }, state: 'published', plan_id: id, publish_at: null, published_at: '2026-10-09T10:00:00Z', source: null, created_at: '2026-10-09T10:00:00Z' });
};

beforeEach(() => {
  sent.length = 0; versionsDown = false; visible = null;
  db = createMemoryDb({
    schema: SCHEMA,
    defaults: { weekly_plan_versions: () => ({ id: uid() }) },
    unique: { weekly_plan_versions: [['week_start', 'athlete_id', 'version']] },
  });
  for (const id of [A, B]) {
    db.tables.athletes.push({ id, coach_id: COACH_ID, name: id, group_id: null, status: 'active', approved: true, is_academy: true, garmin_auth: { t: 1 }, has_garmin: true });
    db.tables.academy_tests.push({ id: uid(), athlete_id: id, test_date: '2026-09-01', protocol: '30min', duration_sec: 1800, distance_m: 6667, excluded_reason: null, status: 'approved' });
  }
});

describe('a single day sent after the week was taken back', () => {
  it('is the only day of the plan', async () => {
    plan(A, [run(0, 'old'), run(4, 'old')]);
    expect(await unpublish(db.client as never, WEEK, A)).toBe(true);
    expect((await send([A])).results).toEqual([expect.objectContaining({ status: 'sent' })]);
    expect(names(A)).toEqual(['2 new']);
    expect(sent).toEqual(['new']);
  });

  it('added to a day: it does not take the key of a workout of that week that was sent', async () => {
    plan(A, [{ ...run(2, 'old'), partIndex: 1 }, { ...run(2, 'old too'), partIndex: 2 }]);
    db.tables.workout_deliveries.push({ id: uid(), athlete_id: A, plan_id: row(A).id, workout_date: '2026-10-13', workout_key: 'day-2-part-2-main', status: 'success' });
    db.tables.athletes.push({ id: 'coach', coach_id: COACH_ID, name: 'coach', role: 'coach', status: 'active' });
    db.tables.feature_enablements.push({ id: uid(), feature: 'watch_second_workout', scope_type: 'athlete', scope_id: 'coach', enabled: true });
    await unpublish(db.client as never, WEEK, A);
    const r = await dayPlan.POST(new Request('http://x/api/academy/day-plan', { method: 'POST', body: JSON.stringify({ date: '2026-10-13', recipients: [A], mode: 'add', workout: { name: 'new', notes: null, steps: toLibrarySteps(model) } }) }));
    expect(r.status).toBe(200);
    expect(names(A)).toEqual(['2 new']);
    expect(row(A).parsed_workouts.workouts[0].partIndex).toBe(3);
  });

  it('goes to another trainee whose withdrawn week had a workout that day', async () => {
    plan(A, [run(0, 'mine')]);
    plan(B, [run(2, 'old'), run(4, 'old')]);
    await unpublish(db.client as never, WEEK, B);
    expect((await send([A, B])).results.map((r) => r.status)).toEqual(['sent', 'sent']);
    expect(names(B)).toEqual(['2 new']);
    expect(names(A)).toEqual(['0 mine', '2 new']);
  });

  it('a second day joins the first one, not the withdrawn week', async () => {
    plan(A, [run(4, 'old')]);
    await unpublish(db.client as never, WEEK, A);
    await send([A]);
    row(A).parsed_workouts.workouts.push(run(5, 'second'));
    await send([A]);
    expect(names(A)).toEqual(['2 new', '5 second']);
  });
});

describe('a week copied into the one that was taken back', () => {
  const LAST = '2026-10-04';
  const copy = async (over: object = {}) => {
    const r = await copyWeek.POST(new Request('http://x/api/academy/copy-week', { method: 'POST', body: JSON.stringify({ sourceAthleteId: B, sourceWeek: LAST, weeks: 1, recipients: [A], mode: 'same', send: true, ...over }) }));
    return { status: r.status, results: (await r.json()).results as Array<{ status: string }> };
  };
  const seen = async () => {
    const r = await copyWeek.GET(new Request(`http://x/api/academy/copy-week?athleteId=${B}&weekStart=${LAST}`));
    const c = (await r.json()).candidates.find((x: { id: string }) => x.id === A);
    return { versions: { [A]: c.weekVersions }, existing: c.existing[WEEK] ?? 0 };
  };
  beforeEach(async () => {
    visible = new Set([A, B]);
    plan(B, [run(3, 'copied')], 'pushed', LAST);
    plan(A, [run(0, 'old'), run(3, 'old')]);
    await unpublish(db.client as never, WEEK, A);
  });

  it('counts it as empty, and the check of what changed goes by the same week', async () => {
    const { versions, existing } = await seen();
    expect([existing, versions[A][WEEK]]).toEqual([0, '']);
    expect((await copy({ weekVersions: versions })).results).toEqual([expect.objectContaining({ status: 'sent' })]);
    expect(names(A)).toEqual(['3 copied']);
  });

  it('saved without sending it is their plan, as in a week that was empty, and the next day joins it', async () => {
    expect((await copy({ send: false })).results).toEqual([expect.objectContaining({ status: 'saved' })]);
    expect(row(A).status).not.toBe('draft');
    expect((await takenBackIds(db.client as never, [row(A)] as never)).size).toBe(0);
    await send([A]);
    expect(names(A)).toEqual(['2 new', '3 copied']);
  });
});

it('taken back between the read and the save: none of its days comes back with the one that is saved', async () => {
  const old = [run(0, 'old'), run(4, 'old')];
  plan(A, old);
  await unpublish(db.client as never, WEEK, A);
  const w = { athleteId: A, weekStart: WEEK, parsed: { workouts: [...old, run(2, 'new')] } as never, status: 'partial', from: old };
  const saved = await writeIndividualWeek(db.client as never, { ...w, takenBackIsEmpty: { hadWeek: true } });
  expect(saved.error).toBeNull();
  expect(names(A)).toEqual(['2 new']);
});

describe('the coach tools', () => {
  const LAST = '2026-10-04';
  const NEXT = '2026-10-18';
  const tools = () => buildCoachTools(db.client as never, [A, B], { write: false });

  it('list a next week that was taken back as empty', async () => {
    for (const id of [A, B]) { plan(id, [run(2, 'now')]); plan(id, [run(2, 'next')], 'pushed', NEXT); }
    expect((await tools()).emptyNext).toBeNull();
    await unpublish(db.client as never, NEXT, A);
    expect((await tools()).emptyNext?.trainees.map((t) => t.id)).toEqual([A]);
  });

  it('the lighter week is made from the missed week, not from the one that was taken back', async () => {
    plan(A, [run(1, 'missed'), run(3, 'missed')], 'pushed', LAST);
    const without = (await tools()).missed[0];
    expect(without).toMatchObject({ athleteId: A, targetWeek: WEEK });
    plan(A, [run(1, 'old'), run(2, 'old'), run(3, 'old'), run(4, 'old')]);
    expect((await tools()).missed[0].lightKm).not.toBe(without.lightKm);
    await unpublish(db.client as never, WEEK, A);
    expect((await tools()).missed[0]).toMatchObject({ lightKm: without.lightKm, targetKm: without.targetKm });
  });
});

describe('what is not a week taken back', () => {
  it('a draft that was never sent keeps its other days', async () => {
    plan(A, [run(0, 'draft'), run(4, 'draft')], 'draft');
    await send([A]);
    expect(names(A)).toEqual(['0 draft', '2 new', '4 draft']);
  });

  it('when it cannot be known, nothing is saved or sent', async () => {
    plan(A, [run(4, 'old')]);
    await unpublish(db.client as never, WEEK, A);
    versionsDown = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await send([A])).status).toBe(500);
    expect(names(A)).toEqual(['4 old']);
    expect(sent).toEqual([]);
  });
});

// The coach repairs a week they took back, and sends one day before the rest is ready. Their work is not lost.
const newRun = (d: number, name = 'mine') => run(d, name);
const takeBack = async (opts: { old?: boolean } = {}) => {
  expect(await unpublish(db.client as never, WEEK, A)).toBe(true);
  // A take-back from before the mark was kept.
  if (opts.old) for (const v of db.tables.weekly_plan_versions) if (v.source) delete v.source.takenBackWeek;
};

describe('a draft in the builder', () => {
  const OLD = [run(0, 'old'), run(2, 'old'), run(4, 'old')];
  const state = () => weekState(db.client as never, WEEK, 'coach', A);
  const draft = (saw: string | undefined, ...w: ParsedWorkout[]) => saveDraft(db.client as never, WEEK, { workouts: w } as never, 'coach', A, saw);
  const publish = (d: Awaited<ReturnType<typeof draft>>) => publishVersion(db.client as never, d, { notify: false, push: false, overwriteWatch: false }, 'coach');
  beforeEach(() => plan(A, OLD));

  it.each([['', false], [' (taken back before the mark was kept)', true]])('begun before the day was sent: every one of its days is published%s', async (_n, old) => {
    await takeBack({ old });
    const d = await draft((await state()).weekVersion, OLD[0], OLD[1], newRun(3), OLD[2]);
    await send([A]);
    expect(names(A)).toEqual(['2 new']);
    await publish(d);
    expect(names(A)).toEqual(['0 old', '2 new', '3 mine', '4 old']);
  });

  it('a page that was open before the day was sent, and saves after it', async () => {
    await takeBack();
    const saw = (await state()).weekVersion;
    await send([A]);
    await publish(await draft(saw, OLD[0], OLD[1], newRun(4)));
    expect(names(A)).toEqual(['0 old', '2 new', '4 mine']);
  });

  it('begun before the week was taken back', async () => {
    const d = await draft((await state()).weekVersion, OLD[0], OLD[1], newRun(4));
    await takeBack();
    await send([A]);
    await publish(d);
    expect(names(A)).toEqual(['0 old', '2 new', '4 mine']);
  });

  it('the day that was sent is in the draft too, otherwise: it stops, and says which', async () => {
    await takeBack();
    const d = await draft((await state()).weekVersion, OLD[0], newRun(2), OLD[2]);
    await send([A]);
    await expect(publish(d)).rejects.toMatchObject({ code: 'week_changed', week: { days: [2] } });
    // The coach was told: the next publish is their choice, and the other days are there.
    await publish(db.tables.weekly_plan_versions.find((v) => v.id === d.id) as never);
    expect(names(A)).toEqual(['0 old', '2 mine', '4 old']);
  });

  it('a day that was sent again and then taken out by another coach stays out', async () => {
    await takeBack();
    const write = (workouts: ParsedWorkout[]) => writeIndividualWeek(db.client as never, { athleteId: A, weekStart: WEEK, parsed: { workouts } as never, status: 'pushed', takenBackIsEmpty: { hadWeek: false } });
    await write([newRun(1), newRun(4)]);
    const d = await draft((await state()).weekVersion, newRun(1, 'edited'), newRun(4));
    await write([newRun(1)]);
    await publish(d);
    expect(names(A)).toEqual(['1 edited']);
  });

  it('the withdrawn week can not be noted: nothing is saved', async () => {
    await takeBack();
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => {
      const q = from(t);
      if (t === 'weekly_plan_versions') q.update = () => { throw new Error('down'); };
      return q;
    }) as never;
    await send([A]);
    expect(names(A)).toEqual(['0 old', '2 old', '4 old']);
    expect(sent).toEqual([]);
  });
});

describe('a draft saved in the web planner', () => {
  const compose = async (...workouts: ParsedWorkout[]) => {
    const r = await saveWeekPlanRow(db.client as never, { weekStart: WEEK, parsed: { workouts }, status: 'draft', athleteId: A, by: 'coach', kind: 'pwa' });
    expect(r.error).toBeNull();
  };

  it.each([['', false], [' (taken back before the mark was kept)', true]])('its days stay when one day is sent%s', async (_n, old) => {
    plan(A, [run(0, 'old'), run(4, 'old')]);
    await takeBack({ old });
    await compose(newRun(1), newRun(5));
    expect((await send([A])).results).toEqual([expect.objectContaining({ status: 'sent' })]);
    expect(names(A)).toEqual(['1 mine', '2 new', '5 mine']);
    expect(sent).toEqual(['new']);
  });

  it('a week that was a draft there when it was taken back: that edit is not what was taken back', async () => {
    plan(A, [run(0, 'old')]);
    await compose(run(0, 'old'), newRun(5));
    await takeBack();
    await send([A]);
    expect(names(A)).toEqual(['0 old', '2 new', '5 mine']);
  });
});

describe('new paces for a week that was taken back', () => {
  const T = 270;
  const paced = (d: number) => ({ dayOfWeek: d, name: 'old', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMin: 260, targetPaceMax: 265 }] }) as unknown as ParsedWorkout;
  const target = { reps: -5, tempo: -5, easy: -5 } as never;
  const reprice = () => reresolveFuturePlans(db.client as never, { athleteId: A, fromWeek: WEEK, thresholdSec: T, target });

  it.each([['', false], [' (taken back before the mark was kept)', true]])('it is still taken back%s', async (_n, old) => {
    plan(A, [paced(4)]);
    await takeBack({ old });
    const before = JSON.stringify(row(A).parsed_workouts);
    expect(applyPaceAdjust(paced(4), T, target)).not.toEqual(paced(4));
    await reprice();
    expect(JSON.stringify(row(A).parsed_workouts)).not.toBe(before);
    expect(row(A).status).toBe('draft');
    await send([A]);
    expect(names(A)).toEqual(['2 new']);
  });
});
