// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { FEATURES } from '@/lib/features/flags';
import { plannerGaps, tableFor } from '@/lib/web-admin/planner-door';

/** 139d-N20: the old planner's draft opens in the week table, the table says what it does not do, and one switch
 *  (`web_old_planner_closed`, off) closes the old page's address. Synthetic data. */

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace }), useSearchParams: () => new URLSearchParams('week=2026-12-20'), usePathname: () => '/x' }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: () => ({ data: undefined, mutate: async () => {} }) }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanVerifyCard', () => ({ PlanVerifyCard: () => null }));
const { WeekEditor } = await import('@/components/web-admin/WeekEditor');
const { PlannerDoor } = await import('@/components/web-admin/PlannerDoor');
const { resetFeatureCache } = await import('@/lib/features/use-feature');

const w = he.webAdmin.week;
const step = (pace: number) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace });
const run = (name: string, pace = 5) => ({ dayOfWeek: 0, name, steps: [step(pace)] });
const packs = (...lists: object[][]) => ({ group1: { workouts: lists[0] }, group2: { workouts: lists[1] }, group3: { workouts: lists[2] } });
const version = (name: string) => ({ id: 'd1', version: 1, state: 'draft', publish_at: null, body: { workouts: [run(name)] } });
let features: Record<string, boolean>, wide: boolean, old: unknown, draft: object | null, agree: boolean, plansFail: boolean;
let calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }>;

beforeEach(() => {
  resetFeatureCache(); replace.mockReset(); calls = [];
  features = { web_plan_table: true, web_admin: true }; wide = true; agree = true; draft = null; plansFail = false;
  old = packs([run('old one')], [run('old one', 5.5)], [run('old one', 6)]);
  window.matchMedia = ((q: string) => ({ matches: wide, media: q })) as never;
  window.confirm = vi.fn(() => agree);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    if (url === '/api/features/me') return Response.json({ features });
    if (url.startsWith('/api/plans?')) return plansFail ? Response.json({}, { status: 500 }) : Response.json({ plans: old ? [{ week_start_date: '2026-12-20', status: 'draft', parsed_workouts: old }] : [] });
    if (url.endsWith('/lock')) return Response.json({});
    return Response.json({ week: '2026-12-20', draft, published: null, push: null, audience: null });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const wrap = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);
const settle = () => act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const table = async () => { wrap(<WeekEditor />); await screen.findByRole('button', { name: w.save }); await settle(); };
const writes = () => calls.filter((c) => c.method !== 'GET' && !c.url.endsWith('/lock'));
const names = () => screen.queryAllByLabelText(w.cols.name).map((i) => (i as HTMLInputElement).value);
const button = (name: string) => screen.queryByRole('button', { name });
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };

describe('the address of the old planner, closed', () => {
  const door = async (search = '') => {
    window.history.replaceState(null, '', `/dashboard/plan/new${search}`);
    wrap(<PlannerDoor><p>old page</p></PlannerDoor>);
    await settle();
  };
  it('is off by default', () => expect(FEATURES.web_old_planner_closed.defaultEnabled).toBe(false));
  it('leads to the same week with ?old=1 too', () => {
    const wed = new Date('2026-12-23T10:00:00Z');
    expect(tableFor('?week=1&old=1', wed, true)).toBe('/madregot-admin/workouts?week=2026-12-27');
    expect(tableFor('?week=1&old=1', wed)).toBeNull();
  });
  it('on a computer it goes to the table', async () => {
    features.web_old_planner_closed = true;
    await door('?week=0&old=1');
    expect(replace).toHaveBeenCalledWith(expect.stringMatching(/^\/madregot-admin\/workouts\?week=/));
  });
  it('off, ?old=1 and a phone open the old page', async () => {
    await door('?week=0&old=1');
    wide = false; cleanup(); await door();
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByText('old page')).toBeTruthy();
  });
  it.each([['web_plan_table'], ['web_admin']])('does nothing for a person without %s', async (key) => {
    features.web_old_planner_closed = true; features[key] = false;
    await door('?old=1');
    wide = false; cleanup(); await door();
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByText('old page')).toBeTruthy();
  });
  it.each([[true, w.closed.textApp], [false, w.closed.text]])('on a phone: a short page, and the app is named only when it builds the week (%s)', async (app, text) => {
    Object.assign(features, { web_old_planner_closed: true, native_mgmt_plan_builder: app }); wide = false;
    await door();
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText('old page')).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('the old draft in the table', () => {
  it('is shown first, then fills the table, and nothing is written until a save', async () => {
    await table();
    await press(w.old.here);
    expect(screen.getByText('old one')).toBeTruthy();
    expect(names()).toEqual([]);
    await press(w.old.fill);
    expect(names()).toEqual(['old one']);
    expect(window.confirm).not.toHaveBeenCalled(); // nothing was there
    expect(writes()).toEqual([]);
    expect(button(w.old.here)).toBeNull(); // it is in the table now
    await press(w.save);
    expect(writes().map((c) => [c.method, c.url])).toEqual([['PUT', '/api/plan-builder/weeks/2026-12-20']]);
    const [saved] = (writes()[0].body as { body: { workouts: Array<{ steps: Array<Record<string, unknown>> }> } }).body.workouts;
    expect(saved.steps[0]).toMatchObject({ targetPaceMinPerKm: 5, group2Pace: { min: 5.5 }, group3Pace: { min: 6 } });
  });
  it('asks before it replaces what is there; a no changes nothing', async () => {
    draft = version('mine'); agree = false;
    await table();
    await press(w.old.here); await press(w.old.fill);
    expect(window.confirm).toHaveBeenCalledWith(w.old.confirm);
    expect([names(), writes(), button(w.old.undo)]).toEqual([['mine'], [], null]);
  });
  it('undo brings back what was typed, as not saved', async () => {
    draft = version('mine');
    await table();
    fireEvent.change(screen.getByLabelText(w.cols.name), { target: { value: 'typed' } });
    await press(w.old.here); await press(w.old.fill);
    expect(names()).toEqual(['old one']);
    await press(w.old.undo);
    expect(names()).toEqual(['typed']);
    expect(screen.getByText(w.unsaved)).toBeTruthy();
    expect([button(w.old.undo), writes()]).toEqual([null, []]);
  });
  it('undo of an untouched table leaves it saved, and what was typed since is asked about', async () => {
    draft = version('mine');
    await table();
    await press(w.old.here); await press(w.old.fill);
    fireEvent.change(screen.getByLabelText(w.cols.name), { target: { value: 'since' } });
    agree = false;
    await press(w.old.undo);
    expect(names()).toEqual(['since']);
    agree = true;
    await press(w.old.undo);
    expect(names()).toEqual(['mine']);
    expect(screen.queryByText(w.unsaved)).toBeNull();
  });
  it('what somebody saved meanwhile is what undo brings back', async () => {
    await table();
    draft = version('theirs');
    await press(w.old.here); await press(w.old.fill);
    expect(window.confirm).toHaveBeenCalledWith(`${w.source.changed}\n${w.old.confirm}`);
    await press(w.old.undo);
    expect(names()).toEqual(['theirs']);
  });
  it('after a save there is nothing to undo', async () => {
    await table();
    await press(w.old.here); await press(w.old.fill); await press(w.save);
    expect(button(w.old.undo)).toBeNull();
  });
  it('packs with different workouts are not opened here, and no pack is lost', async () => {
    old = packs([run('a')], [run('b')], [run('a')]);
    await table();
    expect(screen.getByText(w.old.differ)).toBeTruthy();
    expect(button(w.old.here)).toBeNull();
    expect(screen.getByRole('link', { name: w.oldDraftOpen })).toBeTruthy();
  });
  it('not read: said, and the table stays', async () => {
    await table();
    plansFail = true;
    await press(w.old.here);
    expect(screen.getByText(w.old.unread)).toBeTruthy();
    expect(names()).toEqual([]);
  });
  it('closed: the draft still opens here, and no link leads to the old page', async () => {
    features.web_old_planner_closed = true;
    await table();
    expect(button(w.old.here)).toBeTruthy();
    expect(screen.queryAllByRole('link').filter((a) => a.getAttribute('href')?.includes('plan/new'))).toEqual([]);
    expect(screen.getByRole('button', { name: w.save })).toBeTruthy();
  });
});

describe('what the table does not do', () => {
  it('names the app only for what is switched on there', () => {
    expect(plannerGaps({}, true)).toEqual({ app: [], old: ['boards', 'complex', 'matches'] });
    const on = { native_mgmt_plan_builder: true, native_mgmt_clipboards: true, native_mgmt_match_review: true, native_plan_step_card: true, important_workout_mark: true };
    expect(plannerGaps(on, true)).toEqual({ app: ['boards', 'complex', 'important', 'matches'], old: [] });
    expect(plannerGaps(on, false).app).not.toContain('complex');
    expect(plannerGaps({ ...on, native_mgmt_plan_builder: false }, true).app).toEqual([]);
  });
  it('open: a link to the old page on this week. Closed: said as it is', async () => {
    await table();
    expect(screen.getByRole('link', { name: w.gaps.open }).getAttribute('href')).toContain('old=1');
    cleanup(); resetFeatureCache();
    features.web_old_planner_closed = true;
    await table();
    expect(screen.queryByRole('link', { name: w.gaps.open })).toBeNull();
    expect(screen.getByText(new RegExp(w.gaps.nowhere.split(':')[0]))).toBeTruthy();
  });
  it('without the table switch none of it is there', async () => {
    Object.assign(features, { web_plan_table: false, web_old_planner_closed: true });
    await table();
    expect(screen.queryByRole('note')).toBeNull();
    expect(calls.some((c) => c.url.startsWith('/api/plans'))).toBe(false);
  });
});
