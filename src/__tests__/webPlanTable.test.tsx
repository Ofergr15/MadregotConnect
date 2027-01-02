// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { FEATURES } from '@/lib/features/flags';
import { oldPlannerFor, tableFor } from '@/lib/web-admin/planner-door';

/** Question 86, switch `web_plan_table`: the old planner's address opens the week table, and the table has what only the old
 *  page had. Off: both as before. Synthetic data. */

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace }), useSearchParams: () => new URLSearchParams('week=2026-12-20') }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: () => ({ data: undefined, mutate: async () => {} }) }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanVerifyCard', () => ({ PlanVerifyCard: ({ week }: { week: string }) => <p>{`check ${week}`}</p> }));
const { WeekEditor } = await import('@/components/web-admin/WeekEditor');
const { PlannerDoor } = await import('@/components/web-admin/PlannerDoor');
const { resetFeatureCache } = await import('@/lib/features/use-feature');

const w = he.webAdmin.week;
const run = (name: string, dayOfWeek = 0) => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] });
const version = (state: string, ...names: string[]) => ({ id: state, version: 1, state, publish_at: null, body: { workouts: names.map((n) => run(n)) } });
let features: Record<string, boolean>, wide: boolean, stored: { draft: object | null; published: object | null }, oldDraft: boolean, agree: boolean, held: boolean, weekFails: boolean;
let calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }>;
let program: () => Promise<Response>;

beforeEach(() => {
  resetFeatureCache(); replace.mockReset(); calls = [];
  features = { web_plan_table: true, web_admin: true }; wide = true; agree = true; oldDraft = false; held = false; weekFails = false;
  stored = { draft: null, published: null };
  program = async () => Response.json({ workouts: [run('from the file')] });
  window.matchMedia = ((q: string) => ({ matches: wide, media: q })) as never;
  window.confirm = vi.fn(() => agree);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    if (url === '/api/features/me') return Response.json({ features });
    if (url === '/api/plans/sync-from-program' || url === '/api/parse-workout') return program();
    if (url.startsWith('/api/plans?')) return Response.json({ plans: oldDraft ? [{ week_start_date: '2026-12-20', status: 'draft' }] : [] });
    if (url.endsWith('/lock')) return held ? Response.json({ lock: { editorName: 'Somebody' } }, { status: 409 }) : Response.json({});
    if (url.endsWith('/unpublish')) stored = { draft: stored.draft, published: null }; // the real answer: nothing is left of the published week
    if (method === 'GET' && weekFails) return Response.json({}, { status: 500 });
    return Response.json({ week: '2026-12-20', ...stored, push: null, audience: null });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const wrap = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);
const settle = () => act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const table = async () => { wrap(<WeekEditor />); await screen.findByRole('button', { name: w.save }); await settle(); };
const writes = () => calls.filter((c) => c.method !== 'GET' && !c.url.endsWith('/lock'));
const names = () => screen.queryAllByLabelText(w.cols.name).map((i) => (i as HTMLInputElement).value);

it('is off by default', () => expect(FEATURES.web_plan_table.defaultEnabled).toBe(false));

describe('the address of the old planner', () => {
  const wed = new Date('2026-12-23T10:00:00Z'), sat = new Date('2026-12-26T10:00:00Z');
  it.each([
    ['', wed, '2026-12-20'], ['', sat, '2026-12-27'], ['?week=1', wed, '2026-12-27'], ['?week=-2', wed, '2026-12-06'], ['?week=0', sat, '2026-12-20'], ['?week=x', wed, '2026-12-20'],
  ])('%s opens the table on the week the old page would show', (search, now, week) => {
    expect(tableFor(search, now)).toBe(`/madregot-admin/workouts?week=${week}`);
  });
  it('asked for from the table, the old page opens on the same week and stays', () => {
    const back = oldPlannerFor('2026-12-27', wed);
    expect(back).toBe('/dashboard/plan/new?week=1&old=1');
    expect(tableFor(back.slice(back.indexOf('?')), wed)).toBeNull();
  });
  it.each([
    ['on', {}, true, 1], ['the switch is off', { web_plan_table: false }, true, 0], ['the panel is closed to this person', { web_admin: false }, true, 0], ['a narrow screen', {}, false, 0],
  ])('%s', async (_n, over, isWide, times) => {
    Object.assign(features, over); wide = isWide;
    wrap(<PlannerDoor><p>old page</p></PlannerDoor>);
    expect(screen.getByText('old page')).toBeTruthy(); // never waits for the answer
    await settle();
    expect(replace).toHaveBeenCalledTimes(times);
  });
});

describe('the table with the switch on', () => {
  it('reads the file of the week that is open, saves nothing by itself, and a save keeps what was read', async () => {
    await table();
    fireEvent.click(screen.getByRole('button', { name: w.source.program }));
    await waitFor(() => expect(names()).toEqual(['from the file']));
    expect(writes()).toEqual([{ url: '/api/plans/sync-from-program', method: 'POST', body: { week_start_date: '2026-12-20' } }]);
    expect(window.confirm).not.toHaveBeenCalled(); // an empty week
    fireEvent.click(screen.getByRole('button', { name: w.save }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]).toMatchObject({ method: 'PUT', body: { body: { workouts: [run('from the file')] } } });
  });
  it('a week that holds something is asked about first; a no reads nothing', async () => {
    stored.draft = version('draft', 'mine'); agree = false;
    await table();
    fireEvent.click(screen.getByRole('button', { name: w.source.program }));
    await settle();
    expect(window.confirm).toHaveBeenCalledWith(w.source.confirm);
    expect([names(), writes()]).toEqual([['mine'], []]);
  });
  it('no file for the week: said in Hebrew, and the table stays', async () => {
    program = async () => Response.json({ error: 'No training program', code: 'no_program' }, { status: 404 });
    stored.draft = version('draft', 'mine');
    await table();
    fireEvent.click(screen.getByRole('button', { name: w.source.program }));
    expect(await screen.findByText(w.source.noProgram)).toBeTruthy();
    expect(names()).toEqual(['mine']);
  });
  it('while it reads nothing can be typed, and stopped it changes nothing', async () => {
    let answer = (_: Response) => {};
    program = () => new Promise((r) => { answer = r; });
    stored.draft = version('draft', 'mine');
    await table();
    fireEvent.click(screen.getByRole('button', { name: w.source.program }));
    await screen.findByText(w.source.reading);
    expect((screen.getByLabelText(w.cols.name) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: w.source.stop }));
    answer(Response.json({ workouts: [run('late')] }));
    await waitFor(() => expect((screen.getByLabelText(w.cols.name) as HTMLInputElement).disabled).toBe(false));
    expect(names()).toEqual(['mine']);
  });
  it('a file of a kind that is not read is refused before it leaves', async () => {
    await table();
    fireEvent.change(screen.getByLabelText(w.source.file, { selector: 'input' }), { target: { files: [new File(['x'], 'a.heic', { type: 'image/heic' })] } });
    expect(await screen.findByText(he.planner.file.heic)).toBeTruthy();
    expect(writes()).toEqual([]);
  });
  it('a week that is out: checked against its file, and taken down only after a yes', async () => {
    stored.published = version('published', 'out'); agree = false;
    await table();
    expect(screen.getByText('check 2026-12-20')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: w.takeDown }));
    await settle();
    expect(writes()).toEqual([]);
    agree = true;
    fireEvent.click(screen.getByRole('button', { name: w.takeDown }));
    await waitFor(() => expect(writes().map((c) => c.url)).toEqual(['/api/plan-builder/weeks/2026-12-20/unpublish']));
  });
  it('taken down, its rows stay in the table as not saved, and a save writes them', async () => {
    stored.published = version('published', 'out'); oldDraft = true;
    await table();
    fireEvent.click(screen.getByRole('button', { name: w.takeDown }));
    expect(await screen.findByText(w.takenDownRows)).toBeTruthy();
    await settle();
    expect(names()).toEqual(['out']);
    expect(screen.queryByRole('link', { name: w.oldDraftOpen })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: w.save }));
    await waitFor(() => expect(writes().at(-1)).toMatchObject({ method: 'PUT', body: { body: { workouts: [run('out')] } } }));
  });
  it('what somebody saved while the table was open is shown and asked about before a file is read', async () => {
    await table();
    stored.draft = version('draft', 'theirs'); agree = false;
    fireEvent.click(screen.getByRole('button', { name: w.source.program }));
    await waitFor(() => expect(names()).toEqual(['theirs']));
    expect(window.confirm).toHaveBeenCalledWith(`${w.source.changed}\n${w.source.confirm}`);
    expect(writes()).toEqual([]);
  });
  it('what somebody saved while the file was read is asked about before the save; a no keeps the rows', async () => {
    await table();
    fireEvent.click(screen.getByRole('button', { name: w.source.program }));
    await waitFor(() => expect(names()).toEqual(['from the file']));
    stored.draft = version('draft', 'theirs'); agree = false;
    fireEvent.click(screen.getByRole('button', { name: w.save }));
    await waitFor(() => expect(window.confirm).toHaveBeenCalledWith(w.source.changedSave));
    await settle();
    expect([names(), writes().filter((c) => c.method === 'PUT')]).toEqual([['from the file'], []]);
  });
  it('a week that can not be checked: said, and nothing is read', async () => {
    await table();
    weekFails = true;
    fireEvent.click(screen.getByRole('button', { name: w.source.program }));
    expect(await screen.findByText(w.source.weekNotRead)).toBeTruthy();
    expect(writes()).toEqual([]);
  });
  it('a timed week: the question says that the timing goes', async () => {
    stored.draft = { ...version('scheduled', 'mine'), publish_at: '2026-12-26T17:00:00Z' }; agree = false;
    await table();
    fireEvent.click(screen.getByRole('button', { name: w.source.program }));
    await waitFor(() => expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining(w.source.confirmTimed.split('{at}')[1])));
  });
  it('when the other editor leaves, what they saved is loaded', async () => {
    const beat = vi.spyOn(globalThis, 'setInterval');
    held = true;
    await table();
    const take = beat.mock.calls.find((c) => c[1] === 30_000)![0] as () => Promise<void>;
    beat.mockRestore();
    held = false; stored.draft = version('draft', 'theirs');
    await act(async () => { await take(); });
    await waitFor(() => expect(names()).toEqual(['theirs']));
  });
  it('a draft of the old page is named when the week is empty here, and only then', async () => {
    oldDraft = true;
    await table();
    expect((await screen.findByRole('link', { name: w.oldDraftOpen })).getAttribute('href')).toContain('old=1');
    cleanup();
    stored.draft = version('draft', 'mine');
    await table();
    expect(screen.queryByRole('link', { name: w.oldDraftOpen })).toBeNull();
  });
});

it('off: the table as before', async () => {
  features.web_plan_table = false; oldDraft = true; stored.published = version('published', 'out');
  await table();
  for (const name of [w.source.program, w.source.file, w.takeDown]) expect(screen.queryByRole('button', { name })).toBeNull();
  expect(screen.queryByRole('link', { name: w.oldEditor })).toBeNull();
  expect(screen.queryByText('check 2026-12-20')).toBeNull();
  expect(calls.some((c) => c.url.startsWith('/api/plans'))).toBe(false);
});

it('the notes keep a width of their own on a narrow computer screen: the table scrolls', async () => {
  await table();
  const t = document.querySelector('table')!;
  expect(t.className).toContain('min-w-[62rem]');
  expect(t.parentElement!.className).toContain('overflow-x-auto');
});
