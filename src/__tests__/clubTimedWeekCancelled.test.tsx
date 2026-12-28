// @vitest-environment happy-dom
/**
 * Question 19, the club's week: it is up, its next version is timed in the plan builder, and somebody saves the week in the
 * website's planner. That save cancels the timed version. Whoever saves is told in the answer and on the page; the coach
 * who timed it by the notification of question 19 (its own switch, off). Real routes over one in-memory database and the
 * real page; nothing is sent. Synthetic data only.
 */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import type { ParsedWorkout } from '@/lib/ai/types';

const h = vi.hoisted(() => ({ me: '', owner: false, on: true, sent: [] as Array<{ kind: string; to: string[]; url: string }> }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: async (kind: string, to: string[], p: { url: string }) => { h.sent.push({ kind, to: [...to], url: p.url }); } }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async (k: string) => k === 'plan_timed_stopped_notice' && h.on }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {} }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: h.me, isStaff: true, isSuperUser: false } }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: h.me, isStaff: true, isSuperUser: h.owner, name: 'C' } }) }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
// The page.
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: undefined, mutate: async () => {} }), apiHeaders: async () => ({}) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/impersonation', async (orig) => ({ ...(await orig<object>()), useIsSuperUser: () => false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('') }));
vi.mock('@/components/WeekView', () => ({
  WeekView: ({ workouts, onWorkoutChange }: { workouts: ParsedWorkout[]; onWorkoutChange: (i: number, w: ParsedWorkout) => void }) => (
    <div><output data-testid="week">{workouts.map((w) => w.name).join(', ')}</output><button type="button" onClick={() => onWorkoutChange(0, { ...workouts[0], name: 'edited' })}>edit</button></div>
  ),
}));
vi.mock('@/app/(app)/dashboard/plan/new/PlanVerifyCard', () => ({ PlanVerifyCard: () => null }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanNamesCard', () => ({ PlanNamesCard: () => null }));

const builderWeek = await import('@/app/api/plan-builder/weeks/[week]/route');
const publishRoute = await import('@/app/api/plan-builder/weeks/[week]/publish/route');
const plans = await import('@/app/api/plans/route');
const importProgram = await import('@/app/api/plans/import-program/route');
const reimport = await import('@/app/api/plans/reimport/route');
const { parseWorkoutPlan } = await import('@/lib/ai/parser');
const { default: Page } = await import('@/app/(app)/dashboard/plan/new/page');

const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
const WEEK = '2099-10-18', AT = '2099-10-17T03:00:00.000Z';
const ANN = uid(), BEN = uid();
const run = (dayOfWeek: number, name: string) => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] }) as ParsedWorkout;
const req = (method: string, body: object) => new Request('http://x/w', { method, body: JSON.stringify(body) }) as never;
const params = { params: Promise.resolve({ week: WEEK }) };
const versions = () => db.tables.weekly_plan_versions;
const timed = () => versions().find((v) => v.body.workouts[0].name === 'timed')!;
const clubRow = () => db.tables.weekly_plans[0];

const draftBy = async (by: string, name: string) => {
  h.me = by;
  const r = await builderWeek.PUT(req('PUT', { body: { workouts: [run(0, name)] } }), params);
  expect(r.status).toBe(200);
  return (await r.json()).draft as { draftVersion: string };
};
const annTimes = async (named = true) => {
  const d = await draftBy(ANN, 'timed');
  const r = await publishRoute.POST(req('POST', { mode: 'scheduled', publishAt: AT, ...(named ? { draftVersion: d.draftVersion } : {}) }), params);
  expect(await r.json()).toMatchObject({ scheduled: true });
  expect(timed().state).toBe('scheduled');
};
/** A save in the website's planner. */
const webSave = async (by: string, body: object) => {
  h.me = by;
  const r = await plans.PUT(req('PUT', { plan_id: clubRow().id, ...body }));
  expect(r.status).toBe(200);
  return await r.json() as { plan: { id: string }; timedCancelled?: boolean };
};
const words = (name: string) => ({ parsed_workouts: splitIntoGroups({ workouts: [run(0, name)] } as never) });

beforeEach(() => {
  Object.assign(h, { me: '', on: true, sent: [] });
  db = createMemoryDb({ schema: SCHEMA, defaults: { weekly_plans: () => ({ id: uid(), created_at: '2099-10-01T00:00:00Z' }), weekly_plan_versions: () => ({ id: uid(), created_at: new Date().toISOString() }) } });
  (db.client as unknown as { rpc: unknown }).rpc = async () => ({ data: true, error: null });
  const coach = { coach_id: COACH_ID, status: 'active', approved: true, is_academy: false, role: 'coach', extra_roles: [], group_id: null };
  db.tables.athletes.push({ ...coach, id: ANN, name: 'Ann' }, { ...coach, id: BEN, name: 'Ben' });
  db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2099-10-01T00:00:00Z', ...words('up') });
});

describe('the answer to whoever saves', () => {
  it('says it once, and says nothing on a save that cancelled nothing', async () => {
    await annTimes();
    expect((await webSave(BEN, words('new'))).timedCancelled).toBe(true);
    expect(timed()).toMatchObject({ state: 'draft', publish_at: null });
    expect(await webSave(BEN, words('newer'))).not.toHaveProperty('timedCancelled');
  });

  it('says it with the switch off, and to the coach who timed it: it is no notification', async () => {
    h.on = false;
    await annTimes();
    expect((await webSave(ANN, words('new'))).timedCancelled).toBe(true);
    expect(h.sent).toEqual([]);
  });

  it("the website's draft cancels nothing, until it is sent from there", async () => {
    clubRow().status = 'draft';
    await annTimes();
    expect(await webSave(BEN, words('new'))).not.toHaveProperty('timedCancelled');
    expect(timed().state).toBe('scheduled');
    expect((await webSave(BEN, { status: 'pushed' })).timedCancelled).toBe(true);
    expect(timed().state).toBe('draft');
  });
});

describe('the coach who timed it', () => {
  it.each([['with the draft it saw', true], ['by an app that names no draft', false]])('is told once, with the way to the club week; timed %s', async (_n, named) => {
    await annTimes(named);
    await webSave(BEN, words('new'));
    await webSave(BEN, words('newer'));
    expect(h.sent).toEqual([{ kind: 'plan_timed_stopped', to: [ANN], url: `/dashboard/week?week=${WEEK}` }]);
    expect(timed().source).not.toHaveProperty('timedBy');
  });

  it("is told of another coach's save of the timed draft itself: then nothing goes out at that hour", async () => {
    await annTimes();
    await draftBy(BEN, 'ben');
    expect(h.sent.map((s) => s.to)).toEqual([[ANN]]);
  });

  it('is not told of their own save, with the switch off, or when they are no longer active staff', async () => {
    await annTimes();
    await webSave(ANN, words('one'));
    h.on = false;
    await annTimes();
    await webSave(BEN, words('two'));
    h.on = true;
    for (const gone of [{ role: 'runner' }, { role: 'coach', status: 'inactive' }]) {
      Object.assign(db.tables.athletes[0], gone);
      await annTimes();
      await webSave(BEN, words(JSON.stringify(gone)));
      expect(timed().state).toBe('draft');
    }
    expect(h.sent).toEqual([]);
  });
});

describe('the two imports of the program', () => {
  const PROGRAM = '2026-06-28';
  const of = { params: Promise.resolve({ week: PROGRAM }) };
  it.each([['import-program', importProgram, 'imported'], ['reimport', reimport, 'reimported']] as const)('%s says it in its answer, and tells the coach who timed the week only when it was not them', async (_n, route, status) => {
    for (const [by, told] of [[ANN, []], [BEN, [[ANN]]]] as const) {
      db.tables.weekly_plans.length = 0;
      db.tables.weekly_plan_versions.length = 0;
      h.me = ANN;
      await builderWeek.PUT(req('PUT', { body: { workouts: [run(0, 'timed')] } }), of);
      expect((await publishRoute.POST(req('POST', { mode: 'scheduled', publishAt: AT }), of)).status).toBe(200);
      vi.mocked(parseWorkoutPlan).mockResolvedValue({ workouts: [run(0, 'program')] } as never);
      h.me = by;
      h.owner = true; // the two routes are the owner's
      const { results } = await (await route.POST(req('POST', { weekStart: PROGRAM }))).json();
      h.owner = false;
      expect(results[0]).toMatchObject({ status, timedCancelled: true });
      for (const r of results.slice(1)) expect(r).not.toHaveProperty('timedCancelled');
      expect(timed().state).toBe('draft');
      expect(versions().find((v) => v.week_start === PROGRAM && v.state === 'published')!.published_by).toBe(by);
      expect(h.sent.map((s) => s.to)).toEqual(told);
    }
  });
});

describe('the page', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0)); });

  it.each([['he', he], ['en', en]] as const)('says it, and goes on saying it after the next save; %s', async (locale, messages) => {
    let saves = 0;
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
      const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      const plan = (parsed: unknown) => ({ id: 'p', week_start_date: week, status: 'pushed', created_at: '2026-12-01T00:00:00Z', parsed_workouts: parsed, weekVersion: `v${saves}` });
      if (url.startsWith('/api/plans?')) { week = new URLSearchParams(url.split('?')[1]).get('week_start_date')!; return answer({ plans: [plan(words('up').parsed_workouts)] }); }
      if (url === '/api/plans' && init?.method === 'PUT') { saves += 1; return answer({ plan: plan(JSON.parse(init.body!).parsed_workouts), ...(saves === 1 ? { timedCancelled: true } : {}) }); }
      return answer({}, 404);
    });
    let week = '';
    const ui = render(<NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
    await waitFor(() => expect(ui.getByTestId('week').textContent).toBe('up'));
    const line = messages.planner.timedCancelled;
    expect(ui.queryByText(line)).toBeNull();
    for (const n of [1, 2]) {
      fireEvent.click(ui.getByText('edit'));
      await settle();
      expect(saves).toBe(n);
      expect(ui.getByText(line).getAttribute('role')).toBe('status');
    }
  });
});
