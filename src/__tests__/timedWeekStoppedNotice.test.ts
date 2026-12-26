import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';
import { academyTraineeUrl } from '@/lib/academy/deep-links';
import { FEATURES } from '@/lib/features/flags';
import { planTimedStoppedCopy } from '@/lib/notifications/catalog';

// Question 19: a trainee's week timed for later, stopped by somebody else's change: the coach who timed it is told, once.
// Real routes over one in-memory database; nothing is sent.

vi.useFakeTimers({ toFake: ['Date'] });
afterAll(() => { vi.useRealTimers(); });
const WEEK = '2026-10-18', AT = '2026-10-12T03:00:00.000Z', NOW = '2026-10-11T03:00:00Z';

const h = vi.hoisted(() => ({ me: '', on: true, asked: [] as unknown[][], sent: [] as Array<{ kind: string; to: string[]; p: { url: string; tag: string; copy: (l: string) => { title: string; body: string } } }> }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: async (kind: string, to: string[], p: never) => { h.sent.push({ kind, to: [...to], p }); } }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async (...a: unknown[]) => { h.asked.push(a.slice(0, 2)); return a[0] === 'plan_timed_stopped_notice' && h.on; } }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async () => ({ status: 'success' }) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: h.me, isSuperUser: false }, pair: { isAcademy: true } }) }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));

const week = await import('@/app/api/plan-builder/weeks/[week]/route');
const publishRoute = await import('@/app/api/plan-builder/weeks/[week]/publish/route');
const { runScheduledPlanPublishes, writeIndividualWeek } = await import('@/lib/plan-builder/server');

const T = uid(), ANN = uid(), BEN = uid();
const run = (dayOfWeek: number, name: string): ParsedWorkout => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] } as ParsedWorkout);
const req = (method: string, body: object) => new Request(`http://x/w?athleteId=${T}`, { method, body: JSON.stringify(body) }) as never;
const params = { params: Promise.resolve({ week: WEEK }) };
const save = async (by: string, ...workouts: ParsedWorkout[]) => {
  h.me = by;
  const r = await week.PUT(req('PUT', { body: { workouts } }), params);
  expect(r.status).toBe(200);
  return (await r.json()).draft as { id: string; draftVersion: string };
};
const time = async (by: string, draftVersion?: string) => {
  h.me = by;
  const r = await publishRoute.POST(req('POST', { mode: 'scheduled', publishAt: AT, ...(draftVersion ? { draftVersion } : {}) }), params);
  expect(await r.json()).toMatchObject({ scheduled: true });
};
/** Ann's draft of the week, timed by her. */
const annTimes = async (named = true) => { const d = await save(ANN, run(0, 'sun'), run(2, 'mine')); await time(ANN, named ? d.draftVersion : undefined); return d.id; };
const row = (id: string) => db.tables.weekly_plan_versions.find((v) => v.id === id)!;
/** A re-price of Tuesday: the version stays timed, and the clock meets the change at its hour. */
const reprice = () => writeIndividualWeek(db.client as never, { athleteId: T, weekStart: WEEK, parsed: { workouts: [run(0, 'sun'), run(2, 'theirs')] } as never, status: 'pushed', setStatusOnUpdate: false });
/** A day saved and sent from the academy's day tool. */
const daySaved = (by: string | null, enteredBy?: string) => writeIndividualWeek(db.client as never, { athleteId: T, weekStart: WEEK, parsed: { workouts: [run(0, 'sun'), run(2, 'theirs')] } as never, status: 'pushed', by, enteredBy });
const tick = () => runScheduledPlanPublishes(db.client as never, new Date('2026-10-12T03:05:00Z'));
const person = (id: string) => db.tables.athletes.find((a) => a.id === id)!;

beforeEach(async () => {
  vi.setSystemTime(new Date(NOW));
  Object.assign(h, { me: '', on: true, asked: [], sent: [] });
  db = createMemoryDb({ schema: SCHEMA, defaults: { weekly_plans: () => ({ id: uid(), created_at: '2026-10-01T00:00:00Z' }), weekly_plan_versions: () => ({ id: uid(), created_at: new Date().toISOString() }) } });
  (db.client as unknown as { rpc: unknown }).rpc = async () => ({ data: true, error: null });
  const coach = { coach_id: COACH_ID, status: 'active', approved: true, is_academy: false, role: 'academy_coach', extra_roles: [], group_id: null };
  db.tables.athletes.push(
    { id: T, coach_id: COACH_ID, name: 'Dee', group_id: null, status: 'active', approved: true, is_academy: true, academy_coach_id: ANN, garmin_auth: null },
    { ...coach, id: ANN, name: 'Ann' }, { ...coach, id: BEN, name: 'Ben' });
  await writeIndividualWeek(db.client as never, { athleteId: T, weekStart: WEEK, parsed: { workouts: [run(0, 'sun'), run(2, 'tue')] } as never, status: 'pushed' });
});

describe('stopped, and told once', () => {
  const only = () => { expect(h.sent.map((s) => [s.kind, s.to])).toEqual([['plan_timed_stopped', [ANN]]]); return h.sent[0].p; };

  it.each([['with the draft it saw', true], ['by an app that names no draft', false]])('by the clock at its hour; timed %s', async (_n, named) => {
    const id = await annTimes(named);
    await reprice();
    vi.setSystemTime(new Date('2026-10-12T03:05:00Z'));
    expect(await tick()).toEqual([]);
    expect(await tick()).toEqual([]);
    expect(only().url).toBe(academyTraineeUrl(T));
    expect(row(id)).toMatchObject({ state: 'draft', publish_at: null, body: { workouts: [{ name: 'sun' }, { name: 'mine' }] } });
    expect(row(id).source).not.toHaveProperty('timedBy');
    expect(row(id).source.rev).toBeTruthy();
  });

  it('by a day another coach saved and sent, at that moment', async () => {
    const id = await annTimes();
    await daySaved(BEN);
    only();
    expect(row(id)).toMatchObject({ state: 'draft', publish_at: null });
    vi.setSystemTime(new Date('2026-10-12T03:05:00Z'));
    await tick();
    only();
  });

  it("by another coach's save of the same draft; two saves at once are one notification", async () => {
    await annTimes();
    await Promise.all([save(BEN, run(0, 'sun'), run(2, 'ben')), save(BEN, run(0, 'sun'), run(2, 'ben again'))]);
    await save(BEN, run(0, 'sun'), run(2, 'ben, later'));
    only();
  });

  it('timed again and stopped again is told again', async () => {
    await annTimes();
    await daySaved(BEN);
    await time(ANN);
    await save(BEN, run(2, 'ben'));
    expect(h.sent).toHaveLength(2);
  });
});

describe('nobody is told', () => {
  it('with the switch off, which is how it ships; the week is stopped as before', async () => {
    expect(FEATURES.plan_timed_stopped_notice.defaultEnabled).toBe(false);
    h.on = false;
    const id = await annTimes();
    await daySaved(BEN);
    expect(h.asked).toContainEqual(['plan_timed_stopped_notice', ANN]);
    expect(row(id).state).toBe('draft');
    expect(h.sent).toEqual([]);
  });

  it('when they changed it themselves', async () => {
    await annTimes();
    await daySaved(null, ANN);
    await time(ANN);
    await save(ANN, run(2, 'mine, again'));
    expect(h.sent).toEqual([]);
  });

  it.each([
    ['no longer their coach', () => { person(T).academy_coach_id = BEN; }],
    ['no longer staff', () => { person(ANN).role = 'runner'; }],
    ['no longer active', () => { person(ANN).status = 'inactive'; }],
    ['the trainee left the academy', () => { person(T).is_academy = false; }],
  ])('%s', async (_n, change) => {
    await annTimes();
    change();
    await daySaved(BEN);
    expect(h.sent).toEqual([]);
  });

  it('when it went out: nothing was changed', async () => {
    const id = await annTimes();
    vi.setSystemTime(new Date('2026-10-12T03:05:00Z'));
    expect(await tick()).toHaveLength(1);
    expect(row(id).state).toBe('published');
    expect(h.sent).toEqual([]);
  });

  it('when who timed it is not on record (timed before this)', async () => {
    const id = await annTimes();
    const { timedBy: _b, timedFor: _f, ...rest } = row(id).source;
    row(id).source = rest;
    await daySaved(BEN);
    expect(h.sent).toEqual([]);
  });
});

it('an academy manager who timed it is told, though not one of the coaches', async () => {
  Object.assign(person(BEN), { role: 'academy_manager' });
  const d = await save(BEN, run(2, 'ben'));
  await time(BEN, d.draftVersion);
  await daySaved(ANN);
  expect(h.sent.map((s) => s.to)).toEqual([[BEN]]);
});

it('the words: which week, that it stays a draft and what to do; no trainee, and no dash', () => {
  const he = planTimedStoppedCopy('he', { week: WEEK });
  expect(he).toEqual({ title: 'שבוע שתוזמן לא פורסם', body: 'השבוע של 18.10 נשאר טיוטה, כי נשמר בו בינתיים שינוי אחר. כדאי לפתוח אותו, לבדוק את הימים ולפרסם שוב.' });
  expect(planTimedStoppedCopy('en', { week: WEEK }).body).toContain('18.10');
});
