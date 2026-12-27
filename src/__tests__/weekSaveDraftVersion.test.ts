import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * TWO PAGES, ONE DRAFT. PUT weeks/:week wrote over whatever draft stood, so a page opened an hour ago took a colleague's
 * newer save away unseen. With `draftVersion` it writes over the draft that page read, or 409 and nothing; without it, as before.
 */

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async () => ({ status: 'success' }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => ({}), notifyAthletes: async () => undefined }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => undefined }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {}, ParseTimeoutError: class extends Error {} }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'coach', isStaff: true, role: 'coach', roles: ['coach'] } }) }));

const { PUT } = await import('@/app/api/plan-builder/weeks/[week]/route');
const { POST: COPY } = await import('@/app/api/plan-builder/weeks/[week]/copy-last/route');
const W = '2026-12-27';
const body = (name: string) => ({ workouts: [{ dayOfWeek: 1, name, steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'open' }] }] });
const put = async (name: string, more: Record<string, unknown> = {}) => {
  const r = await PUT(new Request(`http://x/api/plan-builder/weeks/${W}`, { method: 'PUT', body: JSON.stringify({ body: body(name), ...more }) }) as never, { params: Promise.resolve({ week: W }) });
  return { status: r.status, body: await r.json() };
};
const rows = () => db.tables.weekly_plan_versions;
const names = () => rows().map((v) => (v.body as ReturnType<typeof body>).workouts[0].name);
/** Runs `act` once, just before the first write of that kind to the versions. */
const justBefore = (kind: 'update' | 'insert', act: () => void) => {
  const from = db.client.from.bind(db.client);
  let done = false;
  db.client.from = (t: string) => {
    const q = from(t);
    if (t !== 'weekly_plan_versions') return q;
    const write = q[kind].bind(q);
    q[kind] = (p: never) => { if (!done) { done = true; act(); } return write(p); };
    return q;
  };
};
const REFUSED = { status: 409, body: { code: 'draft_changed', error: expect.stringMatching(/[א-ת]/) } };

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at'],
    },
    // The club's week only (athlete_id null): migration 198 coalesces it, so two club rows do collide.
    unique: { weekly_plan_versions: [['week_start', 'version']] },
    defaults: { weekly_plan_versions: () => ({ id: uid(), plan_id: null, athlete_id: null, publish_at: null, published_at: null }) },
  });
});

describe('a save that says which draft it was made on', () => {
  it('goes over that draft, and each answer names the next one', async () => {
    const a = await put('A', { draftVersion: 'none' });
    const b = await put('B', { draftVersion: a.body.draft.draftVersion });
    const c = await put('C', { draftVersion: b.body.draft.draftVersion });
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(names()).toEqual(['C']);
  });

  it('is refused over a newer save, and that one stays', async () => {
    const a = await put('A');
    await put('colleague');
    expect(await put('mine', { draftVersion: a.body.draft.draftVersion })).toMatchObject(REFUSED);
    expect(names()).toEqual(['colleague']);
  });

  it('is refused when it read no draft and one is there now', async () => {
    await put('colleague');
    expect(await put('mine', { draftVersion: 'none' })).toMatchObject(REFUSED);
    expect(names()).toEqual(['colleague']);
  });

  it('is refused when the draft was deleted since', async () => {
    const a = await put('A');
    rows().length = 0;
    expect(await put('mine', { draftVersion: a.body.draft.draftVersion })).toMatchObject(REFUSED);
    expect(rows()).toEqual([]);
  });

  it('sent again after a lost answer: the draft that is there, and one row', async () => {
    const a = await put('A');
    const b = await put('B', { draftVersion: a.body.draft.draftVersion });
    expect(await put('B', { draftVersion: a.body.draft.draftVersion })).toEqual(b);
    expect(rows()).toHaveLength(1);
  });

  it('that same week, put on the clock by somebody since: refused, and it stays on the clock', async () => {
    const a = await put('A');
    await put('B', { draftVersion: a.body.draft.draftVersion });
    Object.assign(rows()[0], { state: 'scheduled', publish_at: '2026-12-26T18:00:00Z' });
    expect(await put('B', { draftVersion: a.body.draft.draftVersion })).toMatchObject(REFUSED);
    expect(rows()[0].state).toBe('scheduled');
  });

  it('the draft it read was published as it was: the save begins the next one', async () => {
    const a = await put('A');
    rows()[0].state = 'published';
    expect((await put('B', { draftVersion: a.body.draft.draftVersion })).status).toBe(200);
    expect(rows().map((v) => v.state).sort()).toEqual(['draft', 'published']);
  });

  it('a save that lands between the look and the write: refused', async () => {
    const a = await put('A');
    justBefore('update', () => Object.assign(rows()[0], { body: body('colleague'), source: { rev: 'newer' } }));
    expect(await put('mine', { draftVersion: a.body.draft.draftVersion })).toMatchObject(REFUSED);
    expect(names()).toEqual(['colleague']);
  });

  it('two first saves at once: one draft, the other is refused', async () => {
    justBefore('insert', () => rows().push({ id: uid(), week_start: W, athlete_id: null, plan_id: null, version: 1, state: 'draft', body: body('colleague'), source: { rev: 'x' } }));
    expect(await put('mine', { draftVersion: 'none' })).toMatchObject(REFUSED);
    expect(names()).toEqual(['colleague']);
  });
});

describe('a save that says which published week it read', () => {
  const out = (name: string, version: number) => { const id = uid(); rows().push({ id, week_start: W, athlete_id: null, plan_id: null, version, state: 'published', body: body(name), source: {} }); return id; };
  it('goes when that one is still out', async () => {
    const id = out('out', 1);
    expect((await put('mine', { draftVersion: 'none', publishedId: id })).status).toBe(200);
  });
  it.each(['none', 'older'])('is refused when a newer one is out (it read %s), and nothing is written', async (publishedId) => {
    out('newer', 1);
    expect(await put('mine', { draftVersion: 'none', publishedId })).toMatchObject(REFUSED);
    expect(names()).toEqual(['newer']);
  });
  it('without the field: as before', async () => {
    out('newer', 1);
    expect((await put('mine', { draftVersion: 'none' })).status).toBe(200);
  });
  it('the draft it read is what is out now, or the week was taken down: the save goes', async () => {
    const a = await put('A', { draftVersion: 'none', publishedId: 'none' });
    rows()[0].state = 'published';
    expect((await put('B', { draftVersion: a.body.draft.draftVersion, publishedId: 'none' })).status).toBe(200);
    rows().length = 0;
    expect((await put('C', { draftVersion: 'none', publishedId: 'gone' })).status).toBe(200);
  });
});

it.each([[{}], [{ draftVersion: null }], [{ publishedId: null }], [{ draftVersion: '' }]])('no version sent (%j): over whatever draft stands, as before', async (more) => {
  await put('A');
  await put('colleague');
  expect((await put('mine', more)).status).toBe(200);
  expect(names()).toEqual(['mine']);
});

describe('copy last week', () => {
  const copy = async (more?: Record<string, unknown>) => {
    const r = await COPY(new Request(`http://x/api/plan-builder/weeks/${W}/copy-last`, { method: 'POST', ...(more ? { body: JSON.stringify(more) } : {}) }) as never, { params: Promise.resolve({ week: W }) });
    return { status: r.status, body: await r.json() };
  };
  const here = () => rows().filter((v) => v.week_start === W && v.state === 'draft').map((v) => (v.body as ReturnType<typeof body>).workouts[0].name);
  beforeEach(() => {
    const prev = new Date(`${W}T12:00:00Z`); prev.setUTCDate(prev.getUTCDate() - 7);
    rows().push({ id: uid(), week_start: prev.toISOString().slice(0, 10), athlete_id: null, plan_id: null, version: 1, state: 'published', body: body('last week'), source: {} });
  });
  it('with the version it read: over that draft, and the answer names the next one', async () => {
    const a = await put('A');
    const c = await copy({ draftVersion: a.body.draft.draftVersion, publishedId: 'none' });
    expect([c.status, here()]).toEqual([200, ['last week']]);
    expect((await put('B', { draftVersion: c.body.draft.draftVersion })).status).toBe(200);
  });
  it.each(['none', 'older'])('is refused over a draft it did not read (%s)', async (draftVersion) => {
    await put('colleague');
    expect(await copy({ draftVersion })).toMatchObject(REFUSED);
    expect(here()).toEqual(['colleague']);
  });
  it.each([[undefined], [{}], [{ draftVersion: null }]])('no version, or no body (%j): over whatever stands, as before', async (more) => {
    await put('colleague');
    expect((await copy(more)).status).toBe(200);
    expect(here()).toEqual(['last week']);
  });
});
