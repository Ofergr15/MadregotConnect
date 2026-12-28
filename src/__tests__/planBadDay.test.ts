import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * A WORKOUT WHOSE DAY IS NO DAY OF THE WEEK. The runners' pages left it out and the coach's review did not list it, so it was
 * gone with nobody told. Read from a file it is now asked about; saved, it stands on a day with the question in its name; and it is
 * not published until the coach chose the day and took the question out.
 */

let db: ReturnType<typeof createMemoryDb>;
let answer = '';
const sent: string[] = [];
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { stream: () => ({ on: () => undefined, finalMessage: async () => ({ content: [{ type: 'text', text: answer }] }) }) };
  },
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async () => { sent.push('watch'); return { status: 'success' }; } }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => ({}), notifyAthletes: async () => undefined }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => undefined }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => ({ ok: true, user: { isStaff: true, isSuperUser: true, athleteId: 'coach', role: 'coach' } }),
}));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), academyTraineesNotYours: async () => [] }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'coach', isStaff: true, role: 'coach', roles: ['coach'] } }) }));

const { parseWorkoutPlan } = await import('@/lib/ai/parser');
const { annotatePlan, stripAnnotations } = await import('@/lib/plan-builder/provenance');
const { ASK_DAY, askedDayBody, asksForDay, badDayBody, openable, settleDays } = await import('@/lib/plans/bad-day');
const { copyLastWeek } = await import('@/lib/plan-builder/server');
const route = await import('@/app/api/plan-builder/weeks/[week]/route');
const publish = await import('@/app/api/plan-builder/weeks/[week]/publish/route');

const plans = await import('@/app/api/plans/route');
const boards = await import('@/app/api/plans/[planId]/clipboards/route');

const W = '2026-12-27';
const NEXT = '2027-01-03';
type W1 = { dayOfWeek: number; name: string; dayUnsure?: true; steps: Array<{ flags?: string[] }> };
const run = (dayOfWeek: unknown, name: string) => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'no_target' }] }) as unknown as W1;
const params = { params: Promise.resolve({ week: W }) };
const call = async (h: (r: never, p: never) => Promise<Response>, method: string, b?: unknown) => {
  const r = await h(new Request(`http://x/api/plan-builder/weeks/${W}`, { method, body: b ? JSON.stringify(b) : undefined }) as never, params as never);
  return { status: r.status, body: await r.json() };
};
const put = (workouts: unknown[], more = {}) => call(route.PUT as never, 'PUT', { body: { workouts }, ...more });
const look = () => call(route.GET as never, 'GET');
const tap = (b = {}) => call(publish.POST as never, 'POST', { mode: 'now', push: false, notify: false, ...b });
const store = (state: string, workouts: unknown[], more = {}) => {
  const row = { id: uid(), week_start: W, version: 1, state, body: { workouts }, source: {}, athlete_id: null, plan_id: null, publish_at: null, published_at: null, ...more };
  db.tables.weekly_plan_versions.push(row as never);
  return row;
};
const days = (ws: W1[]) => ws.map((w) => [w.dayOfWeek, w.name]);

beforeEach(() => {
  sent.length = 0;
  db = createMemoryDb({
    schema: {
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at'],
      plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
      athletes: ['id', 'name', 'status', 'garmin_auth', 'has_garmin', 'is_academy', 'group_id', 'notification_prefs'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      workout_deliveries: ['id', 'plan_id', 'athlete_id', 'status'],
    },
    defaults: { weekly_plan_versions: () => ({ id: uid(), plan_id: null, athlete_id: null, publish_at: null, published_at: null }) },
  });
});

describe('the reading', () => {
  const read = async (...ws: unknown[]) => {
    answer = JSON.stringify({ workouts: ws });
    return parseWorkoutPlan({ imageBase64: 'JVBERi0xLjQK', imageMediaType: 'application/pdf' });
  };

  it.each([7, -1, 2.5, null, 'Sunday'])('day %s: every workout is there, on a free day, and the coach is asked', async (bad) => {
    const plan = await read(run(0, 'easy'), run(bad, 'tempo'), run(2, 'long'));
    expect(plan.workouts).toHaveLength(3);
    expect(days(plan.workouts as never)).toEqual([[0, 'easy'], [1, `tempo · ${ASK_DAY}`], [2, 'long']]);
    const seen = annotatePlan(plan);
    expect(seen.missingDays).toEqual([1, 3, 4, 5, 6]);
    expect(seen.flagCount).toBe(1);
    expect(seen.workouts[1].steps[0].flags).toContain('unread');
    expect(asksForDay(plan.workouts)).toBe(true);
  });

  it('a day written as a text is that day; good days are left as they are', async () => {
    const plan = await read(run('3', 'tempo'), run(6, 'long'));
    expect(days(plan.workouts as never)).toEqual([[3, 'tempo'], [6, 'long']]);
    expect(asksForDay(plan.workouts)).toBe(false);
    const ws = [run(0, 'a'), run(6, 'b')] as never[];
    expect(settleDays(ws)).toBe(ws);
  });

  it('no free day: after the last part of Sunday, so no two workouts of a day have one number', () => {
    const parts = (ws: unknown[]) => (settleDays(ws as never[]) as Array<{ dayOfWeek: number; partIndex?: number }>).filter((w) => w.dayOfWeek === 0).map((w) => w.partIndex);
    const at = (d: unknown, partIndex?: number) => ({ ...run(d, 'x'), partIndex });
    const rest = [1, 2, 3, 4, 5, 6].map((d) => at(d, 1));
    expect(parts([at(0, 1), ...rest, at(7, 1), at(8, 1)])).toEqual([1, 2, 3]);
    expect(parts([at(0, 1), at(0, 4), ...rest, at(7, 1)])).toEqual([1, 4, 5]);
    expect(parts([at(0), ...rest, at(7)])).toEqual([undefined, 2]);
    // Sunday was free for the first of the two.
    expect(parts([...rest, at(7, 2), at(8, 1)])).toEqual([2, 3]);
  });

  it('no free day, two of them, and no name: still nothing is lost', () => {
    const full = [0, 1, 2, 3, 4, 5, 6].map((d) => run(d, `d${d}`));
    expect(days(settleDays([...full, run(7, 'x')] as never[]))[7]).toEqual([0, `x · ${ASK_DAY}`]);
    expect(days(settleDays([run(7, 'a'), run(7, '')] as never[]))).toEqual([[0, `a · ${ASK_DAY}`], [1, ASK_DAY]]);
  });
});

describe('save and publish', () => {
  it.each([7, -1, null])('a save with day %s: saved on a day of its own with the question, again and again, and not published until answered', async (bad) => {
    const asked = [[1, 'easy'], [0, `tempo · ${ASK_DAY}`]];
    const r = await put([run(1, 'easy'), run(bad, 'tempo')]);
    expect(r.status).toBe(200);
    expect(days(r.body.draft.body.workouts)).toEqual(asked);
    expect(r.body.draft.body.workouts[1]).not.toHaveProperty('dayUnsure');
    // The phone still holds what it sent, or the name it was given: the question is there once.
    expect(days((await put([run(1, 'easy'), run(bad, 'tempo')])).body.draft.body.workouts)).toEqual(asked);
    expect(days((await put([run(1, 'easy'), run(bad, `tempo · ${ASK_DAY}`)])).body.draft.body.workouts)).toEqual(asked);

    for (const mode of ['now', 'scheduled']) {
      const no = await tap({ mode, publishAt: new Date(Date.now() + 3_600_000).toISOString() });
      expect(no.status).toBe(400);
      expect(no.body).toMatchObject({ code: 'bad_day', workouts: [{ index: 1, name: `tempo · ${ASK_DAY}`, dayOfWeek: 0 }] });
      expect(no.body.error).toContain('״tempo״');
      expect(no.body.error).toContain(`למחוק מהשם את המילים ״${ASK_DAY}״`);
    }
    // Moved, with the words left in the name: still asked.
    await put([run(1, 'easy'), run(4, `tempo · ${ASK_DAY}`)]);
    expect((await tap()).status).toBe(400);
    expect([sent, db.tables.weekly_plans]).toEqual([[], []]);
    await put([run(1, 'easy'), run(4, 'tempo')]);
    expect((await tap()).status).toBe(200);
  });

  it('a day written as a text is saved as that day', async () => {
    expect(days((await put([run('3', 'tempo')])).body.draft.body.workouts)).toEqual([[3, 'tempo']]);
  });

  it('only those very words stop a week, not a name a coach wrote', () => {
    for (const name of ['לבדוק', 'לבדוק דופק', 'באיזה יום שנוח', 'לבדוק באיזה קצב', 'לבדוק את היום']) {
      expect(badDayBody([run(1, name)], 'publish')).toBeNull();
      expect(askedDayBody({ workouts: [run(1, name)] }, 'publish')).toBeNull();
    }
    expect(badDayBody([run(1, ASK_DAY)], 'publish')!.error).toContain('אימון בלי שם');
  });

  it('the sentence stays under the 200 characters the app shows, however long the names are and however many', () => {
    for (const letter of ['א', 'long ', '🏃']) {
      const many = Array.from({ length: 120 }, (_, i) => run(i % 7, `${letter.repeat(300)}${i} · ${ASK_DAY}`));
      for (const what of ['save', 'publish', 'send'] as const) {
        for (const no of [badDayBody(many, what), askedDayBody({ workouts: many }, what)]) {
          expect(no!.workouts).toHaveLength(120);
          expect(no!.error.length).toBeLessThan(200);
          expect(no!.error).toContain('…״ ועוד 119.');
        }
      }
    }
  });

  it.each(['now', 'scheduled'])('a draft from before, published "%s": 400, and it stays the draft it was', async (mode) => {
    const was = store('draft', [run(1, 'easy'), run(7, 'tempo')]);
    const r = await tap({ mode, publishAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ code: 'bad_day', workouts: [{ index: 1, name: 'tempo', dayOfWeek: 7 }] });
    expect(db.tables.weekly_plan_versions).toEqual([was]);
    expect([sent, db.tables.weekly_plans]).toEqual([[], []]);
  });

  it('a good week is saved as before, with nothing of the question kept', async () => {
    const r = await put([{ ...run(1, 'easy'), dayUnsure: true }]);
    expect(r.status).toBe(200);
    expect(r.body.draft.body.workouts[0]).not.toHaveProperty('dayUnsure');
    expect(badDayBody([run(0, 'a'), run(6, 'b')], 'save')).toBeNull();
    expect(stripAnnotations({ workouts: [run(1, 'a')] } as never).workouts[0].name).toBe('a');
  });
});

describe('a week that was saved with such a workout', () => {
  it.each(['draft', 'published'])('%s: opens with it on a day, is moved, and is saved', async (state) => {
    store(state, [run(0, 'easy'), run(7, 'tempo')]);
    const kept = JSON.stringify(db.tables.weekly_plan_versions);
    const seen = (await look()).body;
    expect(JSON.stringify(db.tables.weekly_plan_versions)).toBe(kept);
    const page = seen[state].body.workouts as W1[];
    expect(days(page)).toEqual([[0, 'easy'], [1, `tempo · ${ASK_DAY}`]]);
    expect(page[1].steps[0].flags).toEqual(['unread']);

    const fixed = page.map((w) => (w.dayUnsure ? { ...w, dayOfWeek: 4, name: 'tempo' } : w));
    // The version it opened on is still the stored one, so the save is not taken for a colleague's.
    const saved = await put(fixed, { draftVersion: seen.draft?.draftVersion ?? 'none' });
    expect(saved.status).toBe(200);
    expect(days(saved.body.draft.body.workouts)).toEqual([[0, 'easy'], [4, 'tempo']]);
    expect(saved.body.draft.body.workouts[1].steps[0]).not.toHaveProperty('flags');
    expect((await tap()).status).toBe(200);
  });

  it('copied to the next week it comes on a day too', async () => {
    store('published', [run(0, 'easy'), run(7, 'tempo')]);
    const copy = await copyLastWeek(db.client as never, NEXT, 'coach');
    expect(days(copy!.body.workouts as never)).toEqual([[0, 'easy'], [1, `tempo · ${ASK_DAY}`]]);
  });

  it('a good week is the very same object', () => {
    const v = { body: { workouts: [run(1, 'a')] } } as never;
    expect(openable(v)).toBe(v);
    expect(openable(null)).toBeNull();
  });
});

describe('the old web planner', () => {
  const asked = `tempo · ${ASK_DAY}`;
  const lists = (name: string) => Object.fromEntries(['group1', 'group2', 'group3'].map((g) => [g, { workouts: [run(1, 'easy'), run(2, name)] }]));
  const api = async (method: 'POST' | 'PUT', b: object) => {
    const r = await plans[method](new Request('http://x/api/plans', { method, body: JSON.stringify(b) }) as never);
    return { status: r.status, body: await r.json() };
  };
  const post = (b: object) => api('POST', { coach_id: COACH_ID, week_start_date: W, ...b });
  const plan = (status: string, name: string) => {
    db.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: null, week_start_date: W, parsed_workouts: lists(name), status } as never);
  };
  const row = () => db.tables.weekly_plans[0] as { status: string; parsed_workouts: { group1: { workouts: W1[] } } };
  const stopped = { code: 'bad_day', workouts: [{ name: asked, dayOfWeek: 2 }] };

  it('POST: a draft is saved, anything that goes to the runners is not', async () => {
    for (const status of ['pushed', 'published', 'partial']) {
      const r = await post({ parsed_workouts: lists(asked), status });
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject(stopped);
      expect(r.body.workouts).toHaveLength(1); // the three packs hold the same workout
    }
    const one = await post({ status: 'pushed', trainees: [{ athlete_id: 'a', parsed_workouts: { workouts: [run(1, 'easy')] } }, { athlete_id: 'b', parsed_workouts: { workouts: [run(2, asked)] } }] });
    expect([one.status, one.body.code]).toEqual([400, 'bad_day']);
    expect(db.tables.weekly_plans).toEqual([]);
    expect((await post({ parsed_workouts: lists(asked), status: 'draft' })).status).toBe(201);
    expect(row().status).toBe('draft');
  });

  it('PUT: a draft keeps the words; it does not go up with them, and a week that is up does not get them', async () => {
    plan('draft', 'x');
    expect((await api('PUT', { plan_id: 'p', parsed_workouts: lists(asked) })).status).toBe(200);
    for (const b of [{ status: 'pushed' }, { status: 'pushed', parsed_workouts: lists(asked) }]) {
      const r = await api('PUT', { plan_id: 'p', ...b });
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject(stopped);
      expect(row().status).toBe('draft');
    }
    expect((await api('PUT', { plan_id: 'p', status: 'pushed', parsed_workouts: lists('tempo') })).status).toBe(200);
    expect(row().status).toBe('pushed');
    expect((await api('PUT', { plan_id: 'p', parsed_workouts: lists(asked) })).body).toMatchObject(stopped);
    expect(row().parsed_workouts.group1.workouts[1].name).toBe('tempo');
    expect((await api('PUT', { plan_id: 'p', parsed_workouts: lists(asked), onlyWhileDraft: true })).body.code).toBe('week_sent');
  });

  it('PUT with a status alone after a send that reached a watch is not refused: the runner would have it on the watch and not in the app', async () => {
    plan('draft', asked);
    db.tables.workout_deliveries.push({ id: uid(), plan_id: 'p', athlete_id: 'a', status: 'success' } as never);
    expect((await api('PUT', { plan_id: 'p', status: 'partial' })).status).toBe(200);
    expect(row().status).toBe('partial');
  });

  it('its publish with the boards: 400, and nothing is drawn or published', async () => {
    plan('draft', asked);
    const r = await boards.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ action: 'publish' }) }), { params: Promise.resolve({ planId: 'p' }) });
    expect([r.status, (await r.json()).code]).toEqual([400, 'bad_day']);
    expect(row().status).toBe('draft');
  });
});
