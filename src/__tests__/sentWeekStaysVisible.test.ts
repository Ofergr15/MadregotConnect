import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { createMemoryDb, uid } from './helpers/memory-db';
import { onMovedClock } from './helpers/moved-clock';

/**
 * A week that was really sent stays on the runner's screens after the coach edits it, whichever
 * door sent it (lib/plans/given-plan.ts). Real routes over one in-memory database: publish the
 * boards / send to the watches, save an edit as a draft, read as the trainee.
 */
const TRAINEE = uid();
const COACH = uid();
const GROUP = uid();
type Who = { athleteId: string; isStaff: boolean; isSuperUser: boolean; email: string; role: string; name: string };
const AS_TRAINEE: Who = { athleteId: TRAINEE, isStaff: false, isSuperUser: false, email: '', role: 'runner', name: 'R' };
const AS_COACH: Who = { athleteId: COACH, isStaff: true, isSuperUser: true, email: '', role: 'coach', name: 'C' };
let who: Who = AS_COACH;

const verified = async () => ({ denied: null, caller: who });
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: () => verified(), requireCallerForAthlete: () => verified(),
}));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()), requireSession: async () => ({ ok: true, user: who }),
}));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/pairing-server')>()),
  mayCoach: async () => true, requireSelfOrTraineeAccess: () => verified(), academyTraineesNotYours: async () => [],
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => {} }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => {} }));
vi.mock('@/lib/run-chat/garmin-clipboard', () => ({ renderGarminClipboardPng: async () => { await midway(); return Buffer.from('png'); } }));
let reached = true;
/** Runs once, while a send is under way. */
let during: (() => Promise<unknown>) | null = null;
/** Runs once, at the first picture uploaded. */
let onUpload: (() => Promise<unknown>) | null = null;
const midway = async () => { const f = during; during = null; await f?.(); };
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async ({ athlete }: { athlete: { id: string; name: string } }) => {
    await midway();
    return { athleteId: athlete.id, athleteName: athlete.name, status: reached ? 'success' : 'failed' };
  },
}));

const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables)
  .map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
let files: string[];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const WEEK = planWeekStartOf();
/** Each version of the week has its own distance: the board names a session by it. */
const METRES: Record<string, number> = { Sent: 9000, Edited: 8100, Draft: 7300, Later: 6200, First: 5400 };
const week = (name: string) => {
  const workouts = Array.from({ length: 7 }, (_, d) => ({
    dayOfWeek: d, name, workoutKey: `k${d}`,
    steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: METRES[name], targetType: 'pace', targetPaceMinPerKm: 330, targetPaceMaxPerKm: 330 }],
  }));
  return { group1: { workouts }, group2: { workouts }, group3: { workouts } };
};
type Row = Record<string, unknown>;
const versions = () => db.tables.weekly_plan_versions as Row[];
const planRow = () => db.tables.weekly_plans[0] as { id: string; status: string };

beforeEach(() => {
  who = AS_COACH; reached = true; during = null; onUpload = null; files = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA });
  Object.assign(db.client, { storage: {
    getBucket: async () => ({ data: {} }),
    from: () => ({
      upload: async (p: string) => { const f = onUpload; onUpload = null; await f?.(); files.push(p); return { error: null }; },
      getPublicUrl: (p: string) => ({ data: { publicUrl: `https://x/${p}` } }),
      list: async (dir: string) => ({ data: files.filter((f) => f.startsWith(`${dir}/`)), error: null }),
    }),
  } });
  const person = { coach_id: COACH_ID, status: 'active', approved: true, garmin_auth: { t: 1 }, created_at: '2025-01-01T00:00:00Z' };
  db.tables.groups.push({ id: GROUP, name: 'Group 1', coach_id: COACH_ID });
  db.tables.athletes.push(
    { ...person, id: TRAINEE, name: 'Runner One', is_academy: true, group_id: GROUP, academy_coach_id: COACH },
    { ...person, id: COACH, name: 'Coach One', is_academy: false, group_id: GROUP },
  );
});

const req = (path: string, method: string, body: Row) => new Request(`http://x/api/${path}`, { method, headers: { authorization: 'Bearer x' }, body: JSON.stringify(body) }) as never;
async function save(body: Row) {
  const { POST } = await import('@/app/api/plans/route');
  expect((await POST(req('plans', 'POST', { coach_id: COACH_ID, week_start_date: WEEK, original_input: '', status: 'draft', ...body }))).status).toBe(201);
  return planRow().id;
}
async function edit(id: string, name = 'Edited') {
  const { PUT } = await import('@/app/api/plans/route');
  expect((await PUT(req('plans', 'PUT', { plan_id: id, parsed_workouts: week(name), status: 'draft' }))).status).toBe(200);
  expect(planRow().status).toBe('draft');
}
async function remove(id: string) {
  const { DELETE } = await import('@/app/api/plans/route');
  expect((await DELETE(req('plans', 'DELETE', { plan_id: id }))).status).toBe(200);
}
async function boards(id: string): Promise<Response> {
  const { POST } = await import('@/app/api/plans/[planId]/clipboards/route');
  return POST(req('plans/x/clipboards', 'POST', { action: 'publish' }), { params: Promise.resolve({ planId: id }) });
}
/** The week changed while its boards were drawn: the coach is told. */
async function boardsStopped(id: string) {
  const res = await boards(id);
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ code: 'week_changed', error: expect.stringContaining('השבוע השתנה בזמן הכנת הלוחות') });
}
async function publishBoards(id: string) {
  const res = await boards(id);
  expect(res.status).toBe(200);
  return (await res.json()).plan as Row;
}
async function sendToWatches(id: string) {
  const { POST } = await import('@/app/api/garmin/push-workouts/route');
  const res = await POST(req('garmin/push-workouts', 'POST', {
    planId: id, weekStartDate: WEEK, wholeWeek: true, batches: [{ workouts: week('Sent').group1.workouts, athleteIds: [TRAINEE, COACH] }],
  }));
  expect(res.status).toBe(200);
}
/** Which version of the week the trainee's own board shows, or null for none. */
async function trainee(): Promise<string | null> {
  who = AS_TRAINEE;
  const { GET } = await import('@/app/api/academy/week-board/route');
  const res = await GET(new Request(`http://x/api/academy/week-board?athleteId=${TRAINEE}&weekStart=${WEEK}`, { headers: { authorization: 'Bearer x' } }));
  expect(res.status).toBe(200);
  who = AS_COACH;
  const [first] = ((await res.json()) as { workouts: Array<{ plannedM: number }> }).workouts;
  return first ? Object.keys(METRES).find((k) => METRES[k] === first.plannedM) ?? 'unknown' : null;
}
const schedule = (name = 'Later') => versions().push({
  id: 'sched', week_start: WEEK, athlete_id: null, version: 1, body: { workouts: week(name).group1.workouts }, state: 'scheduled',
  plan_id: null, publish_at: `${addDaysToDateStr(israelToday(), 1)}T18:00:00Z`, published_at: null, source: {},
});

describe('sent, then edited and saved as a draft', () => {
  it('never sent: the trainee does not see it (the control)', async () => {
    await edit(await save({ parsed_workouts: week('Draft') }));
    expect(await trainee()).toBeNull();
  }, 20_000); // the first one also loads every route

  it('boards published: the version is recorded, and the edited week is still there', async () => {
    const id = await save({ parsed_workouts: week('Sent') });
    expect(await publishBoards(id)).not.toHaveProperty('athlete_id');
    expect(versions()).toMatchObject([{ state: 'published', plan_id: id, week_start: WEEK, source: { kind: 'boards' }, published_by: COACH }]);
    await edit(id);
    expect(await trainee()).toBe('Edited');
  });

  it('sent to the watches: the same; a send that reached nobody records no version', async () => {
    const id = await save({ parsed_workouts: week('Sent') });
    reached = false;
    await sendToWatches(id);
    expect(versions()).toEqual([]);
    reached = true;
    await sendToWatches(id);
    expect(planRow().status).toBe('pushed');
    expect(versions()).toMatchObject([{ state: 'published', plan_id: id, source: { kind: 'watch-send' } }]);
    await sendToWatches(id);
    expect(versions()).toHaveLength(1);
    await edit(id);
    expect(await trainee()).toBe('Edited');
  });

  it('boards published before versions were recorded: their images still say it was sent', async () => {
    const id = await save({ parsed_workouts: week('Sent') });
    await publishBoards(id);
    versions().length = 0;
    await edit(id); // the edit carries no images: only the files are left
    expect(await trainee()).toBe('Edited');
  });

  it('deleted and written again with the same workouts: the version follows the new row', async () => {
    const old = await save({ parsed_workouts: week('Sent'), status: 'pushed' });
    await remove(old);
    const id = await save({ parsed_workouts: week('Sent'), status: 'pushed' });
    expect(id).not.toBe(old);
    expect(versions()).toMatchObject([{ state: 'published', plan_id: id, version: 1 }]);
    await edit(id);
    expect(await trainee()).toBe('Edited');
  });

  it('taken back by the coach: gone, though the watches had it; sent again, back', async () => {
    const id = await save({ parsed_workouts: week('Sent') });
    await publishBoards(id);
    const { unpublish } = await import('@/lib/plan-builder/server');
    expect(await unpublish(db.client as never, WEEK)).toBe(true);
    expect(await trainee()).toBeNull();
    await publishBoards(id);
    await edit(id);
    expect(await trainee()).toBe('Edited');
  });
});

describe('a publish the coach scheduled', () => {
  it.each([['boards', publishBoards], ['watches', sendToWatches]] as Array<[string, (id: string) => Promise<unknown>]>)('%s: stays scheduled, stays a first publish, and the send still counts', async (_n, send) => {
    const id = await save({ parsed_workouts: week('Sent') });
    schedule();
    await send(id);
    await send(id);
    expect(versions()).toHaveLength(2);
    expect(versions()[0]).toMatchObject({ id: 'sched', state: 'scheduled' });
    expect(versions()[0].publish_at).toBeTruthy();
    expect(versions()[1]).toMatchObject({ state: 'superseded', plan_id: id });
    const { publishedFor } = await import('@/lib/plan-builder/server');
    expect(await publishedFor(db.client as never, WEEK)).toBeNull();
    await edit(id);
    expect(await trainee()).toBe('Edited');
  });

  it('with a live version before it, the send replaces that one and the schedule stays', async () => {
    const id = await save({ parsed_workouts: week('First'), status: 'pushed' });
    versions().push({ ...versions()[0], id: 'sched', version: 2, state: 'scheduled', publish_at: '2099-01-01T00:00:00Z' });
    planRow().status = 'draft';
    (db.tables.weekly_plans[0] as Row).parsed_workouts = week('Sent');
    await publishBoards(id);
    expect(versions().map((v) => v.state)).toEqual(['superseded', 'scheduled', 'published']);
  });

  it('a save of new workouts still cancels it, as before', async () => {
    schedule();
    await save({ parsed_workouts: week('Sent'), status: 'pushed' });
    expect(versions()[0]).toMatchObject({ id: 'sched', state: 'draft', publish_at: null });
  });
});

describe('the week changes while it is being sent', () => {
  /** Past the millisecond the send began in. */
  const later = () => new Promise((done) => setTimeout(done, 3));
  const states = () => versions().map((v) => [(v.source as { kind?: string } | null)?.kind ?? 'builder', v.state]);
  const line = () => (db.tables.plan_push_status as Row[]).find((l) => l.athlete_id === TRAINEE)!;
  /** Garmin did not answer for this runner: the clock tries again. */
  const waits = () => { Object.assign(line(), { state: 'backoff', attempts: 1, retry_at: new Date(Date.now() - 1000).toISOString() }); };
  const clockSends = async () => {
    const { runScheduledPlanPublishes } = await import('@/lib/plan-builder/server');
    await runScheduledPlanPublishes(db.client as never);
    expect(line()).toMatchObject({ state: 'sent', error_code: null });
  };
  /** A week made in the plan builder, one list with every pack's pace, and published there. `at`: by the clock. */
  async function builder(name: string, at: { publish_at?: string } = {}) {
    const { publishVersion, defaultOpts } = await import('@/lib/plan-builder/server');
    const workouts = [0, 2].map((dayOfWeek) => ({ dayOfWeek, name, steps: [{
      order: 1, type: 'active', durationType: 'distance', durationValue: METRES[name], targetType: 'pace',
      targetPaceMinPerKm: 300, targetPaceMaxPerKm: 300, group2Pace: { min: 315, max: 315 }, group3Pace: { min: 330, max: 330 },
    }] }));
    const draft = { id: uid(), week_start: WEEK, athlete_id: null, version: versions().length + 1, body: { workouts }, state: at.publish_at ? 'scheduled' : 'draft', plan_id: null, published_at: null, source: null, ...at };
    versions().push(draft);
    await publishVersion(db.client as never, { ...draft } as never, defaultOpts({ notify: false, push: true, overwriteWatch: true }), COACH);
    return draft.id;
  }

  it('edited and saved as sent meanwhile: the older week is not recorded over it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const id = await save({ parsed_workouts: week('First'), status: 'pushed' });
    Object.assign(db.tables.weekly_plans[0] as Row, { parsed_workouts: week('Sent') });
    during = async () => {
      const { PUT } = await import('@/app/api/plans/route');
      expect((await PUT(req('plans', 'PUT', { plan_id: id, parsed_workouts: week('Edited'), status: 'pushed' }))).status).toBe(200);
    };
    await sendToWatches(id);
    expect(states()).toEqual([['pwa', 'superseded'], ['pwa', 'published']]);
    expect(JSON.stringify(versions()[1].body)).toContain('Edited');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no version kept'), id);
    warn.mockRestore();
  });

  it('a first send, edited meanwhile: nothing is recorded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const id = await save({ parsed_workouts: week('Sent') });
    during = () => edit(id);
    await sendToWatches(id);
    expect(versions()).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no version kept'), id);
    warn.mockRestore();
  });

  it.each([['the watches', sendToWatches], ['boards', boardsStopped]] as Array<[string, (id: string) => Promise<unknown>]>)('%s, and a scheduled publish meanwhile: that one stays the live week, and who waits for it still gets it', async (_n, send) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const id = await save({ parsed_workouts: week('First'), status: 'pushed' });
    Object.assign(db.tables.weekly_plans[0] as Row, { parsed_workouts: week('Sent') });
    let timed = '';
    during = async () => { await later(); timed = await builder('Later', { publish_at: new Date().toISOString() }); waits(); };
    await send(id);
    expect(versions().filter((v) => v.state === 'published').map((v) => v.id)).toEqual([timed]);
    expect(versions()).toHaveLength(2);
    await clockSends();
    warn.mockRestore();
  });

  it('a week a coach is publishing at this moment (taken, no publish date yet): the older send is not recorded over it', async () => {
    const id = await save({ parsed_workouts: week('Sent'), status: 'pushed' });
    versions().length = 0;
    during = async () => { versions().push({ id: 'claimed', week_start: WEEK, athlete_id: null, version: 1, body: { workouts: week('Later').group1.workouts }, state: 'published', plan_id: null, published_at: null, source: { rev: 'r' } }); };
    await sendToWatches(id);
    expect(versions().map((v) => [v.id, v.state])).toEqual([['claimed', 'published']]);
  });

  it('boards after a builder publish: the same version, and the runner still waiting gets the week', async () => {
    const live = await builder('Sent');
    waits();
    await publishBoards(planRow().id);
    expect(versions()).toHaveLength(1);
    expect(versions()[0]).toMatchObject({ id: live, state: 'published' });
    await clockSends();
  });

  it.each([['the watches', sendToWatches], ['boards', boardsStopped]] as Array<[string, (id: string) => Promise<unknown>]>)('%s, taken back meanwhile: the send is not recorded as a later one', async (_n, send) => {
    const id = await save({ parsed_workouts: week('Sent'), status: 'pushed' });
    during = async () => { await later(); const { unpublish } = await import('@/lib/plan-builder/server'); expect(await unpublish(db.client as never, WEEK)).toBe(true); };
    await send(id);
    expect(states()).toEqual([['pwa', 'unpublished']]);
  });
});

describe('boards, and the week changes while they are drawn', () => {
  const row = () => db.tables.weekly_plans[0] as Row;
  const name = () => (row().parsed_workouts as ReturnType<typeof week>).group1.workouts[0].name;
  const takeBack = async () => { const { unpublish } = await import('@/lib/plan-builder/server'); expect(await unpublish(db.client as never, WEEK)).toBe(true); };
  const put = async (id: string, body: Row) => { const { PUT } = await import('@/app/api/plans/route'); expect((await PUT(req('plans', 'PUT', { plan_id: id, ...body }))).status).toBe(200); };

  it.each(['draft', 'pushed'])('edited and saved, the week %s: the edit stays, nothing is published or recorded', async (status) => {
    const id = await save({ parsed_workouts: week('Sent'), status });
    during = () => put(id, { parsed_workouts: week('Edited') });
    await boardsStopped(id);
    expect([name(), row().status]).toEqual(['Edited', status]);
    expect(JSON.stringify(row())).not.toContain('clipboardImageUrl');
    expect(JSON.stringify(versions())).not.toContain('"boards"');
    // Made again: on the new week.
    await publishBoards(id);
    expect([name(), row().status]).toEqual(['Edited', 'pushed']);
    expect(JSON.stringify(row())).toContain('clipboardImageUrl');
  });

  it('one pack alone edited: a change too', async () => {
    const id = await save({ parsed_workouts: week('Sent') });
    during = () => put(id, { parsed_workouts: { ...week('Sent'), group3: week('Edited').group3 } });
    await boardsStopped(id);
    expect((row().parsed_workouts as ReturnType<typeof week>).group3.workouts[0].name).toBe('Edited');
  });

  it('taken back: it stays taken back', async () => {
    const id = await save({ parsed_workouts: week('Sent'), status: 'pushed' });
    during = takeBack;
    await boardsStopped(id);
    expect(row().status).toBe('draft');
    expect(await trainee()).toBeNull();
  });

  it('taken back between the check and the write: the same', async () => {
    const id = await save({ parsed_workouts: week('Sent'), status: 'pushed' });
    const from = db.client.from.bind(db.client);
    const spy = vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = from(t as never) as unknown as Record<string, (u: unknown) => unknown>;
      const update = q.update.bind(q);
      if (t === 'weekly_plans') q.update = (u) => { row().status = 'draft'; return update(u); };
      return q;
    }) as never);
    await boardsStopped(id);
    spy.mockRestore();
    expect(row().status).toBe('draft');
  });

  it('deleted: it does not come back', async () => {
    const id = await save({ parsed_workouts: week('Sent') });
    during = () => remove(id);
    await boardsStopped(id);
    expect(db.tables.weekly_plans).toHaveLength(0);
  });

  it('what is no change of the week: the status of a watch send, and another press of the same button', async () => {
    const id = await save({ parsed_workouts: week('Sent'), status: 'pushed' });
    during = () => put(id, { status: 'partial' });
    await publishBoards(id);
    expect([name(), row().status]).toEqual(['Sent', 'pushed']);
    row().parsed_workouts = { workouts: week('Sent').group1.workouts }; // one list for every pack
    during = () => publishBoards(id);
    await publishBoards(id);
    expect(JSON.stringify(row())).toContain('clipboardImageUrl');
  });

  it.each(['week_changed', 'week_busy'])('stopped (%s), a week that was never sent: no picture is uploaded, and it is still nobody\'s but the coach\'s', async (code) => {
    const id = await save({ parsed_workouts: week('Draft') });
    let free = () => {};
    const { CLUB, holdWeeks } = await import('@/lib/plans/week-guard');
    let held: Promise<unknown> = Promise.resolve();
    during = async () => {
      if (code === 'week_changed') await put(id, { parsed_workouts: week('Edited') });
      else await new Promise<void>((began) => { held = holdWeeks(db.client as never, [CLUB], WEEK, () => { began(); return new Promise<void>((done) => { free = done; }); }); });
    };
    const { value: res, ms } = await onMovedClock(() => boards(id));
    expect(ms).toBe(code === 'week_busy' ? 5000 : 0); // a busy week is waited for 5 seconds
    free(); await held;
    expect([res.status, (await res.json()).code]).toEqual([409, code]);
    expect(files).toEqual([]);
    expect(row().status).toBe('draft');
    const { splitGivenPlans } = await import('@/lib/plans/given-plan');
    expect(await splitGivenPlans(db.client as never, [row() as never])).toMatchObject({ given: [], dropped: [{ id }], unread: [] });
    expect(await trainee()).toBeNull();
    // Not stopped: every pack's picture of every session is uploaded, and the send is recorded.
    await publishBoards(id);
    expect(files).toHaveLength(21);
    expect(versions()).toMatchObject([{ state: 'published', plan_id: id, source: { kind: 'boards' } }]);
  });

  it('stopped, a week that has boards: their pictures are not replaced', async () => {
    const id = await save({ parsed_workouts: week('Sent') });
    await publishBoards(id);
    files.length = 0;
    during = () => put(id, { parsed_workouts: week('Edited') });
    await boardsStopped(id);
    expect(files).toEqual([]);
  });

  it('edited while the pictures are uploaded, by a door that takes no turn: the edit stays', async () => {
    const id = await save({ parsed_workouts: week('Sent'), status: 'pushed' });
    onUpload = () => put(id, { parsed_workouts: week('Edited') });
    // The save waits its whole 15 seconds for the publish that holds the week, then goes all the same.
    const { ms } = await onMovedClock(() => boardsStopped(id));
    expect(ms).toBe(15_000);
    expect(name()).toBe('Edited');
  });
});
