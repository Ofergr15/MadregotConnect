// @vitest-environment happy-dom
/**
 * Old request 393: the club's week is timed in the plan builder, and after that a coach saves a week of their own on the
 * website, as a draft. At the hour the timed week takes its place. Whoever saves is asked first; the timed week goes out
 * at its hour whatever was saved; and what it replaced is kept. Real routes, the real clock step and the real page over one
 * in-memory database; nothing is sent. Synthetic data only.
 */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';

const h = vi.hoisted(() => ({ me: '', sent: [] as unknown[] }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: async (...a: unknown[]) => { h.sent.push(a); } }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/run-chat/garmin-clipboard', () => ({ renderGarminClipboardPng: async () => Buffer.from('png') }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class {} }));
vi.mock('@/lib/ai/parser', async (orig) => ({ ...(await orig<object>()), parseWorkoutPlan: vi.fn() }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: h.me, isStaff: true, isSuperUser: false } }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: h.me, isStaff: true, isSuperUser: false, name: 'C' } }) }));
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
vi.mock('@/components/DayByDayReview', () => ({ DayByDayReview: ({ onPublish }: { onPublish: () => void }) => <button type="button" onClick={onPublish}>send it out</button> }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanVerifyCard', () => ({ PlanVerifyCard: () => null }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanNamesCard', () => ({ PlanNamesCard: () => null }));

const builderWeek = await import('@/app/api/plan-builder/weeks/[week]/route');
const publishRoute = await import('@/app/api/plan-builder/weeks/[week]/publish/route');
const plans = await import('@/app/api/plans/route');
const boards = await import('@/app/api/plans/[planId]/clipboards/route');
const { runScheduledPlanPublishes } = await import('@/lib/plan-builder/server');
const { splitGivenPlans } = await import('@/lib/plans/given-plan');
const { default: Page } = await import('@/app/(app)/dashboard/plan/new/page');

const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
const WEEK = '2099-10-18', AT = '2099-10-17T03:00:00.000Z', HOUR = new Date('2099-10-17T03:02:00.000Z');
const ANN = uid(), BEN = uid();
const run = (dayOfWeek: number, name: string, pace = 300) => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace }] }) as ParsedWorkout;
const req = (method: string, body: object) => new Request('http://x/w', { method, body: JSON.stringify(body) }) as never;
const params = { params: Promise.resolve({ week: WEEK }) };
/** A week with another list for each pack. */
const packs = (name: string) => ({ group1: { workouts: [run(0, name, 270)] }, group2: { workouts: [run(0, name, 285)] }, group3: { workouts: [run(0, name, 300), run(2, `${name} 3`)] } });
const versions = () => db.tables.weekly_plan_versions;
const timed = () => versions().find((v) => v.body.workouts?.[0].name === 'timed')!;
const clubRow = () => db.tables.weekly_plans.find((p) => !p.athlete_id)!;
const kept = () => versions().filter((v) => v.source?.kind === 'replaced_unsent');

const annTimes = async (at = AT) => {
  h.me = ANN;
  expect((await builderWeek.PUT(req('PUT', { body: { workouts: [run(0, 'timed')] } }), params)).status).toBe(200);
  expect(await (await publishRoute.POST(req('POST', { mode: 'scheduled', publishAt: at }), params)).json()).toMatchObject({ scheduled: true });
};
/** The website's draft: the first save, or a save over the row that is there. */
const post = async (name: string, more: object = {}) => { h.me = BEN; const r = await plans.POST(req('POST', { coach_id: COACH_ID, week_start_date: WEEK, parsed_workouts: packs(name), status: 'draft', ...more })); return { status: r.status, body: await r.json() }; };
const put = async (name: string, more: object = {}) => { h.me = BEN; const r = await plans.PUT(req('PUT', { plan_id: clubRow().id, parsed_workouts: packs(name), ...more })); return { status: r.status, body: await r.json() }; };
const atTheHour = () => runScheduledPlanPublishes(db.client as never, HOUR);

beforeEach(() => {
  Object.assign(h, { me: '', sent: [] });
  db = createMemoryDb({ schema: SCHEMA, defaults: { weekly_plans: () => ({ id: uid(), created_at: '2099-10-01T00:00:00Z' }), weekly_plan_versions: () => ({ id: uid(), created_at: new Date().toISOString() }) } });
  (db.client as unknown as { rpc: unknown }).rpc = async () => ({ data: true, error: null });
  const coach = { coach_id: COACH_ID, status: 'active', approved: true, is_academy: false, role: 'coach', extra_roles: [], group_id: null };
  db.tables.athletes.push({ ...coach, id: ANN, name: 'Ann' }, { ...coach, id: BEN, name: 'Ben' });
});

describe('at the hour', () => {
  it('the timed week goes out, and every pack of the week it replaced is kept', async () => {
    await annTimes();
    expect((await post('web')).status).toBe(201); // a page that can't ask saves as before
    const was = JSON.parse(JSON.stringify(clubRow().parsed_workouts));
    expect((await atTheHour()).join()).toContain(`planPublish ${WEEK}`);
    expect(clubRow()).toMatchObject({ status: 'pushed' });
    expect(clubRow().parsed_workouts.workouts[0].name).toBe('timed');
    expect(JSON.stringify(versions())).toContain('web 3');
    expect(kept()).toHaveLength(1);
    expect(kept()[0]).toMatchObject({ body: was, week_start: WEEK, plan_id: null, published_at: null });
    expect(h.sent).toEqual([]);
  });

  it('a kept week is no version of the week: not in the plan builder, not a reason to show a draft, and the numbers go on', async () => {
    await annTimes();
    await post('web');
    const row = { ...clubRow() };
    await atTheHour();
    expect(kept()[0].version).toBeLessThan(1);
    expect(JSON.stringify(await (await builderWeek.GET(new Request('http://x/w') as never, params)).json())).not.toContain('web 3');
    // Had the clock been cut after keeping it: the row is still a draft, and nobody may read it as sent.
    db.tables.weekly_plan_versions = kept();
    const split = await splitGivenPlans(db.client as never, [{ ...row, athlete_id: null }] as never);
    expect(split.given).toEqual([]);
  });

  it('is kept once, when the clock was cut after it and runs again', async () => {
    await annTimes();
    await post('web');
    const before = structuredClone(clubRow());
    await atTheHour();
    Object.assign(clubRow(), before);
    Object.assign(timed(), { state: 'scheduled', published_at: null });
    await atTheHour();
    expect(clubRow().parsed_workouts.workouts[0].name).toBe('timed');
    expect(kept()).toHaveLength(1);
  });

  it('nothing is kept when nothing is lost: no row, or the same week', async () => {
    await annTimes();
    await atTheHour();
    expect(clubRow().parsed_workouts.workouts[0].name).toBe('timed');
    expect(kept()).toEqual([]);
  });

  it('the same week, saved on the website too', async () => {
    await annTimes();
    const one = { workouts: [run(0, 'timed')] };
    expect((await post('', { parsed_workouts: { group1: one, group2: one, group3: one }, besideTimed: '' })).status).toBe(201);
    await atTheHour();
    expect(kept()).toEqual([]);
  });

  it('it could not be kept: the timed week goes out all the same', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    await annTimes();
    await post('web');
    const from = db.client.from.bind(db.client);
    (db.client as { from: unknown }).from = (t: string) => {
      const q = from(t as never) as unknown as { insert: (r: { source?: { kind?: string } }) => unknown };
      const insert = q.insert.bind(q);
      q.insert = (r) => { if (r.source?.kind === 'replaced_unsent') throw new Error('down'); return insert(r); };
      return q;
    };
    await atTheHour();
    expect(clubRow()).toMatchObject({ status: 'pushed' });
    expect(clubRow().parsed_workouts.workouts[0].name).toBe('timed');
    expect(kept()).toEqual([]);
    expect(said.mock.calls.flat().join()).toContain('was not kept');
    said.mockRestore();
  });
});

describe('a step that hangs', () => {
  it.each(['weekly_plans', 'weekly_plan_versions'])('the timed week waits for it 5 seconds and goes out; %s', async (table) => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    await annTimes();
    await post('web');
    const { keepReplaced } = await import('@/lib/plan-builder/timed-beside');
    const never = new Proxy({}, { get: (_, k) => (k === 'then' ? () => {} : () => never) }) as object;
    const hung = { ...db.client, from: (t: string) => (t === table ? never : db.client.from(t as never)) };
    vi.useFakeTimers();
    try {
      let done = false;
      const keeping = keepReplaced(hung as never, timed() as never).then(() => { done = true; });
      await vi.advanceTimersByTimeAsync(4_900);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(done).toBe(true);
      await keeping;
    } finally { vi.useRealTimers(); }
    expect(said.mock.calls.flat().join()).toContain('timeout');
    said.mockRestore();
  });

  it('in the clock\'s own run: the insert never answers, and the week is out', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    await annTimes();
    await post('web');
    const from = db.client.from.bind(db.client);
    (db.client as { from: unknown }).from = (t: string) => {
      const q = from(t as never) as unknown as { insert: (r: { source?: { kind?: string } }) => unknown };
      const insert = q.insert.bind(q);
      q.insert = (r) => (r.source?.kind === 'replaced_unsent' ? new Promise(() => {}) : insert(r));
      return q;
    };
    await atTheHour();
    expect(clubRow().status).toBe('pushed');
    expect(clubRow().parsed_workouts.workouts[0].name).toBe('timed');
    said.mockRestore();
  }, 15_000);
});

describe('a publish from the plan page', () => {
  const publish = async () => {
    Object.assign(db.client, { storage: { getBucket: async () => ({ data: {} }), from: () => ({ upload: async () => ({ error: null }), getPublicUrl: (p: string) => ({ data: { publicUrl: `https://x/${p}` } }), list: async () => ({ data: [], error: null }) }) } });
    h.me = BEN;
    const same = { workouts: [run(0, 'web')] };
    expect((await post('', { parsed_workouts: { group1: same, group2: same, group3: same } })).status).toBe(201);
    const r = await boards.POST(req('POST', { action: 'publish' }), { params: Promise.resolve({ planId: clubRow().id }) });
    expect(r.status).toBe(200);
    expect(clubRow().status).toBe('pushed');
  };
  it('leaves the timed week standing, and it replaces what was published: so it is asked about', async () => {
    await annTimes();
    await publish();
    expect(timed().state).toBe('scheduled');
    await atTheHour();
    expect(clubRow().parsed_workouts.workouts[0].name).toBe('timed');
    expect(JSON.stringify(versions())).toContain('"web"');
  });
  it('sent to the watches too, the timing is cancelled by the word of how it ended', async () => {
    await annTimes();
    await publish();
    const r = await plans.PUT(req('PUT', { plan_id: clubRow().id, status: 'pushed', onlyWhileSent: true }));
    expect((await r.json()).timedCancelled).toBe(true);
    expect(timed().state).toBe('draft');
  });
});

describe('the save', () => {
  const asked = { status: 409, body: { code: 'week_timed', publishAt: AT } };

  it('a page that can ask is told the hour and nothing is saved; with the answer it is, and the week stays timed', async () => {
    await annTimes();
    const no = await post('web', { besideTimed: '' });
    expect(no).toMatchObject(asked);
    expect(clubRow()).toBeUndefined();
    expect((await post('web', { besideTimed: no.body.timedKey })).status).toBe(201);
    expect(timed().state).toBe('scheduled');
    // The same for a save over the row that is there.
    expect(await put('later', { besideTimed: '' })).toMatchObject(asked);
    expect(JSON.stringify(clubRow())).not.toContain('later');
    expect((await put('later', { besideTimed: no.body.timedKey })).status).toBe(200);
    expect(JSON.stringify(clubRow())).toContain('later 3');
    expect(timed().state).toBe('scheduled');
    expect(h.sent).toEqual([]);
  });

  it('timed for another hour since: asked again', async () => {
    await annTimes();
    const { body } = await post('web', { besideTimed: '' });
    await annTimes('2099-10-17T05:00:00.000Z');
    expect(await post('web', { besideTimed: body.timedKey })).toMatchObject({ status: 409, body: { publishAt: '2099-10-17T05:00:00.000Z' } });
  });

  it('not asked: nothing timed, an hour that was missed, or a week that goes out with this save', async () => {
    expect((await post('web', { besideTimed: '' })).status).toBe(201);
    await annTimes();
    const at = timed().publish_at;
    timed().publish_at = '2020-01-01T00:00:00.000Z';
    expect((await put('late', { besideTimed: '' })).status).toBe(200);
    timed().publish_at = at;
    expect((await put('sent', { besideTimed: '', status: 'pushed' })).body).toMatchObject({ timedCancelled: true });
  });
});

describe('the page', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0)); });

  it.each([['he', he], ['en', en]] as const)('asks once before a draft is saved; after a no it is quiet, says so and warns on leaving, until save is pressed; %s', async (locale, messages) => {
    const saves: string[] = [];
    const tried: string[] = [];
    let week = '';
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
      const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      const plan = (parsed: unknown) => ({ id: 'p', week_start_date: week, status: 'draft', created_at: '2026-12-01T00:00:00Z', parsed_workouts: parsed, weekVersion: `v${saves.length}` });
      if (url.startsWith('/api/plans?')) { week = new URLSearchParams(url.split('?')[1]).get('week_start_date')!; return answer({ plans: [plan(packs('mine'))] }); }
      if (url === '/api/plans' && init?.method === 'PUT') {
        const b = JSON.parse(init.body!);
        tried.push(b.besideTimed);
        if (b.besideTimed !== 'k') return answer({ error: 'timed', code: 'week_timed', publishAt: AT, timedKey: 'k' }, 409);
        saves.push(b.besideTimed);
        return answer({ plan: plan(b.parsed_workouts) });
      }
      return answer({}, 404);
    });
    const ui = render(<NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
    await waitFor(() => expect(ui.getByTestId('week').textContent).toContain('mine'));
    const m = messages.planner;
    // The sheet leaves the page when its animation ends, and here none runs.
    const asking = () => ui.queryByText(m.timedAskTitle)?.closest('[data-state]')?.getAttribute('data-state') === 'open';
    const edit = async () => { fireEvent.click(ui.getByText('edit')); await settle(); };

    await edit();
    await waitFor(() => expect(asking()).toBe(true));
    expect(document.body.textContent).toContain('06:00'); // Israel's hour, not the browser's
    expect(saves).toEqual([]);
    fireEvent.click(ui.getByText(m.timedAskNo));
    await settle();
    expect(saves).toEqual([]);
    await waitFor(() => expect(asking()).toBe(false));
    const leave = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    const notSaved = () => { expect(ui.getAllByText(m.errors.weekTimed)).toHaveLength(1); expect(leave()).toBe(true); expect(saves).toEqual([]); };
    notSaved();
    for (let i = 0; i < 3; i += 1) {
      await edit();
      expect(asking()).toBe(false);
      notSaved();
    }

    // Pressed by the coach: asked, and a second no leaves it as it was.
    fireEvent.click(ui.getByText(m.saveChanges));
    await waitFor(() => expect(asking()).toBe(true));
    fireEvent.click(ui.getByText(m.timedAskNo));
    await waitFor(() => expect(asking()).toBe(false));
    await settle();
    notSaved();
    fireEvent.click(ui.getByText(m.saveChanges));
    await waitFor(() => expect(asking()).toBe(true));
    fireEvent.click(ui.getByText(m.timedAskYes));
    await waitFor(() => expect(saves).toEqual(['k']));
    await waitFor(() => expect(asking()).toBe(false));
    await settle();
    expect(ui.queryByText(m.errors.weekTimed)).toBeNull();
    expect(leave()).toBe(false);
    await edit(); // and the page saves by itself again
    await waitFor(() => expect(saves).toEqual(['k', 'k']));
    expect(asking()).toBe(false);
    expect(tried).toEqual(['', '', '', 'k', 'k']);
  });

  it.each([['he', he], ['en', en]] as const)('a publish is asked about in its own words, and a no publishes nothing; %s', async (locale, messages) => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
      const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      if (url.startsWith('/api/plans?')) return answer({ plans: [{ id: 'p', week_start_date: new URLSearchParams(url.split('?')[1]).get('week_start_date'), status: 'draft', created_at: '2026-12-01T00:00:00Z', parsed_workouts: packs('mine'), weekVersion: 'v' }] });
      if (url === '/api/plans' && init?.method === 'PUT') return JSON.parse(init.body!).besideTimed === 'k' ? answer({ plan: { id: 'p', weekVersion: 'v' } }) : answer({ code: 'week_timed', publishAt: AT, timedKey: 'k' }, 409);
      if (url.endsWith('/clipboards') && JSON.parse(init!.body!).action === 'publish') { calls.push(url); return answer({ error: 'stop here' }, 500); }
      return answer({}, 404);
    });
    const ui = render(<NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
    await waitFor(() => expect(ui.getByTestId('week').textContent).toContain('mine'));
    const m = messages.planner;
    const words = m.timedAskPublish.split('{when}');
    fireEvent.click(ui.getByText(m.reviewAndPublish));
    fireEvent.click(await ui.findByText('send it out'));
    fireEvent.click(await ui.findByText(m.timedAskPublishNo));
    await waitFor(() => expect(document.body.textContent).toContain(m.errors.weekTimedPublish));
    expect(document.body.textContent).toContain(words[1]);
    expect(document.body.textContent).not.toContain(m.timedAsk.split('{when}')[1]);
    expect(calls).toEqual([]);
    // Nothing was edited, so nothing here is unsaved.
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
    fireEvent.click(ui.getByText('send it out'));
    await settle();
    fireEvent.click(ui.getByText(m.timedAskPublishYes));
    await waitFor(() => expect(calls).toHaveLength(1));
  });

  it('edits made while the question is open, and one no: not asked again for each; another hour is', async () => {
    const { weekSender } = await import('@/lib/plans/week-sender');
    let key = 'k';
    const asked: string[] = [];
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code: 'week_timed', publishAt: AT, timedKey: key }), { status: 409 }));
    const sender = weekSender(undefined, async () => { asked.push(key); return false; });
    const init = { method: 'PUT', body: JSON.stringify({ plan_id: 'p' }) };
    const three = await Promise.all([1, 2, 3].map(() => sender.send(init, { how: 'auto' })));
    expect(three.map((r) => r.stopped)).toEqual([{ why: 'timed' }, { why: 'timed' }, { why: 'timed' }]);
    expect(asked).toEqual(['k']);
    await sender.send(init);
    expect(asked).toEqual(['k', 'k']);
    key = 'later';
    await sender.send(init, { how: 'auto' });
    expect(asked).toEqual(['k', 'k', 'later']);
  });
});
