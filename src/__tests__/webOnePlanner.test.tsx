// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { groupOf, plannerUrl } from '@/lib/web-admin/one-planner';
import { rowsToWorkouts, withWorkout, workoutsToRows } from '@/lib/web-admin/plan-table';
import type { ParsedWorkout } from '@/lib/ai/types';

/** One planner on the website: the club, a pack, a group of the academy and one trainee in the same table. Synthetic data. */

const push = vi.fn();
const COACH = '00000000-0000-4000-8000-000000000009';
let query = '';
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn() }), useSearchParams: () => new URLSearchParams(query) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
const MEMBER = { athleteId: 'm1', name: 'Trainee One', paceOffsetSec: null, band: { paceProfile: { thresholdPaceSec: 240 } } };
vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: (u: string | null) => ({ data: u === '/api/academy/members' ? { members: [MEMBER] } : undefined, mutate: async () => {} }) }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanVerifyCard', () => ({ PlanVerifyCard: () => null }));
const { WeekEditor } = await import('@/components/web-admin/WeekEditor');
const { resetFeatureCache } = await import('@/lib/features/use-feature');

const w = he.webAdmin.week, W = '2026-12-20';
const run = (name: string, dayOfWeek = 0) => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] }) as unknown as ParsedWorkout;
const group = (over: object = {}) => ({ week: W, to: 'pack:2', name: 'דבוקה 2', rev: null, workouts: [run('club day')], from: 'now', runners: 9, watches: 7, own: false, clubWeek: true, ...over });
let calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }>;
let answer: (method: string, url: string) => Response | null;
let features: Record<string, boolean>, trainee: object, pacesRead: boolean;

beforeEach(() => {
  resetFeatureCache(); push.mockReset(); calls = []; answer = () => null; query = `week=${W}`; pacesRead = true;
  features = { web_plan_table: true, web_admin: true, web_old_planner_closed: true };
  trainee = { draft: null, published: null };
  window.matchMedia = ((q: string) => ({ matches: true, media: q })) as never;
  window.confirm = vi.fn(() => true);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    const special = answer(method, url);
    if (special) return special;
    if (url === '/api/features/me') return Response.json({ features });
    if (url === `/api/plan-builder/group-week?week=${W}`) return Response.json({ packs: [{ to: 'pack:2', pack: 2, runners: 9, own: false }], levels: [{ to: 'level:3', name: 'Level C', trainees: 4 }], coaches: [{ to: `coach:${COACH}`, name: 'Coach', mine: true, trainees: 5 }] });
    if (url.startsWith('/api/plan-builder/group-week')) return Response.json(method === 'PUT' ? group({ rev: 1, from: 'draft', workouts: JSON.parse(init!.body as string).workouts }) : group());
    if (url.startsWith('/api/workouts/library')) return Response.json({ items: [{ id: 'a', name: 'For everybody', group: null, workout: run('For everybody', 3) }, { id: 'b', name: 'Pack one only', group: 1, workout: run('Pack one only') }, { id: 'c', name: 'Pack two only', group: 2, workout: run('Pack two only') }] });
    if (url === '/api/academy/library') return Response.json({ entries: [{ id: 'e', name: 'Threshold run', notes: null, steps: [{ type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'pace', intensity: { fastPct: 100, slowPct: 100 } }] }] });
    if (url === '/api/academy/members') return Response.json({ members: [MEMBER] });
    if (url.startsWith('/api/academy/paces-in-force')) return pacesRead ? Response.json({ paces: { m1: { thresholdSec: null, adjust: {} } } }) : Response.json({}, { status: 500 });
    if (url.startsWith('/api/plans?')) return Response.json({ plans: [] });
    if (url.includes('/lock')) return Response.json({});
    return Response.json({ week: W, ...trainee, push: null, audience: null });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const open = async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><WeekEditor /></NextIntlClientProvider>); await settle(); };
const names = () => screen.queryAllByLabelText(w.cols.name).map((i) => (i as HTMLInputElement).value);
const sent = (method: string) => calls.filter((c) => c.method === method && !c.url.includes('/lock'));
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('the address', () => {
  it('says whom the week is for, and takes nothing else', () => {
    expect(plannerUrl()).toBe('/madregot-admin/workouts');
    expect(plannerUrl({ athleteId: 'm1' }, W)).toBe(`/madregot-admin/workouts?week=${W}&athleteId=m1`);
    expect(plannerUrl({ to: 'pack:2' }, W)).toBe(`/madregot-admin/workouts?week=${W}&to=pack%3A2`);
    expect([groupOf('pack:2'), groupOf('level:12'), groupOf(`coach:${COACH}`)]).toEqual(['pack:2', 'level:12', `coach:${COACH}`]);
    for (const no of ['pack:4', 'coach:x&own=1', '', null]) expect(groupOf(no)).toBeNull();
  });
});

describe('whom the week is for', () => {
  it('offers the club, packs, levels, coaches and trainees, and opens the one that is chosen on the same week', async () => {
    await open();
    const pick = screen.getByLabelText(w.who.label) as HTMLSelectElement;
    expect([...pick.options].map((o) => o.value)).toEqual(['', 'pack:2', 'level:3', `coach:${COACH}`, 'one:m1']);
    fireEvent.change(pick, { target: { value: 'pack:2' } });
    fireEvent.change(pick, { target: { value: 'one:m1' } });
    expect(push.mock.calls.flat()).toEqual([plannerUrl({ to: 'pack:2' }, W), plannerUrl({ athleteId: 'm1' }, W)]);
  });
  it('without the group switch the club and the trainees stay', async () => {
    answer = (_m, url) => (url.startsWith('/api/plan-builder/group-week') ? Response.json({ code: 'feature_off' }, { status: 404 }) : null);
    await open();
    expect([...(screen.getByLabelText(w.who.label) as HTMLSelectElement).options].map((o) => o.value)).toEqual(['', 'one:m1']);
  });
  it('is not there while the old planner is open', async () => {
    features.web_old_planner_closed = false;
    await open();
    expect(screen.queryByLabelText(w.who.label)).toBeNull();
    expect(screen.queryByRole('button', { name: w.book.open })).toBeNull();
  });
  it('asks before it leaves something that was not saved', async () => {
    await open();
    fireEvent.click(button(w.addSession));
    fireEvent.change(screen.getByLabelText(w.who.label), { target: { value: 'pack:2' } });
    await settle();
    expect(push).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getAllByText(w.leaveText).length).toBeGreaterThan(0)); // the sheet's code is loaded when it first opens
  });
});

describe('a pack', () => {
  beforeEach(() => { query = `week=${W}&to=pack:2`; });
  it('shows what it has now, saves a draft and publishes that very draft', async () => {
    await open();
    expect(names()).toEqual(['club day']);
    expect(button(w.group.publish).disabled).toBe(true); // what it has already is nothing to publish
    fireEvent.change(screen.getByLabelText(w.cols.name), { target: { value: 'their own' } });
    fireEvent.click(screen.getByLabelText(w.group.tell));
    fireEvent.click(button(w.group.publish));
    await settle();
    expect(sent('PUT')[0].body).toMatchObject({ week: W, to: 'pack:2', rev: null, workouts: [{ name: 'their own' }] });
    expect(sent('POST')[0].body).toEqual({ week: W, to: 'pack:2', rev: 1, send: true, notify: false });
  });
  it('a no to the question sends nothing and saves nothing', async () => {
    window.confirm = vi.fn(() => false);
    await open();
    fireEvent.change(screen.getByLabelText(w.cols.name), { target: { value: 'their own' } });
    fireEvent.click(button(w.group.publish));
    await settle();
    expect([...sent('PUT'), ...sent('POST')]).toEqual([]);
    expect(names()).toEqual(['their own']);
  });
  it('a draft that was saved in another tab is said, and what was typed stays', async () => {
    answer = (m) => (m === 'PUT' ? Response.json({ code: 'rev_changed', state: group({ rev: 5, workouts: [run('theirs')] }) }, { status: 409 }) : null);
    await open();
    fireEvent.change(screen.getByLabelText(w.cols.name), { target: { value: 'mine' } });
    fireEvent.click(button(w.save));
    await settle();
    expect(names()).toEqual(['mine']);
    answer = () => null;
    fireEvent.click(button(w.conflict.keep));
    await settle();
    expect(sent('PUT')[1].body).toMatchObject({ rev: 5, workouts: [{ name: 'mine' }] });
  });
  it('before the club\'s week is out nothing can be published', async () => {
    answer = (m, url) => (m === 'GET' && url.includes('&to=') ? Response.json(group({ clubWeek: false, from: 'draft', rev: 2 })) : null);
    await open();
    expect(button(w.group.publish).disabled).toBe(true);
    expect(screen.getByText(w.group.no.no_club_week)).toBeTruthy();
  });
});

describe('one trainee', () => {
  beforeEach(() => { query = `week=${W}&athleteId=m1`; });
  const version = (state: string, ...ws: ParsedWorkout[]) => ({ id: state, version: 1, state, publish_at: null, body: { workouts: ws } });
  it('the days that were changed since the week went out are shown, and the save says which week it was begun on', async () => {
    trainee = { draft: null, published: version('published', run('old sunday', 0), run('tuesday', 2)), weekVersion: 'old', daysNow: [{ dayOfWeek: 0, workouts: [run('new sunday', 0)] }], weekVersionNow: 'now' };
    await open();
    expect(names()).toEqual(['new sunday', 'tuesday']);
    fireEvent.change(screen.getAllByLabelText(w.cols.name)[1], { target: { value: 'edited' } });
    fireEvent.click(button(w.save));
    await settle();
    expect(sent('PUT')[0].body).toMatchObject({ weekVersion: 'now', body: { workouts: [{ name: 'new sunday' }, { name: 'edited' }] } });
  });
  it('a week that was only kept by the old page can be saved as it is', async () => {
    trainee = { draft: { ...version('draft', run('kept')), id: null, version: 0 }, published: null, weekVersion: 'kept' };
    await open();
    expect(names()).toEqual(['kept']);
    expect(button(w.save).disabled).toBe(false);
  });
  it('a workout of the book comes with this trainee\'s paces, and with none read it does not come', async () => {
    await open();
    fireEvent.click(button(w.book.open));
    await settle();
    const book = screen.getByRole('region', { name: w.book.title });
    fireEvent.change(within(book).getByLabelText(w.book.day), { target: { value: '3' } });
    pacesRead = false;
    fireEvent.click(within(book).getByRole('button', { name: 'Threshold run' }));
    await settle();
    expect(names()).toEqual([]);
    expect(screen.getByText(w.book.notPriced)).toBeTruthy();
    pacesRead = true;
    fireEvent.click(within(book).getByRole('button', { name: 'Threshold run' }));
    await settle();
    expect(names()).toEqual(['Threshold run']);
    expect((screen.getByLabelText(w.cols.day) as HTMLSelectElement).value).toBe('3');
    expect((screen.getByLabelText(w.cols.pace) as HTMLInputElement).value).toContain('4:00');
  });
});

describe('the book in the club\'s week', () => {
  const offered = async () => { await open(); fireEvent.click(button(w.book.open)); await settle(); return within(screen.getByRole('region', { name: w.book.title })).queryAllByRole('listitem').map((l) => l.textContent); };
  it('one pack\'s own paces are never offered to everybody', async () => expect(await offered()).toEqual(['For everybody']));
  it('a pack is offered its own too', async () => { query = `week=${W}&to=pack:2`; expect(await offered()).toEqual(['For everybody', 'Pack two only']); });
  it('goes in on its day, and is stored as it came', () => {
    const week = [run('sun', 0), run('fri', 5)], picked = { ...run('book', 2), steps: [{ order: 1, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: 3, repeatSteps: [run('x').steps[0], run('x').steps[0], run('x').steps[0]] }] } as unknown as ParsedWorkout;
    const next = withWorkout(workoutsToRows(week), week, picked);
    const out = rowsToWorkouts(next.rows, next.original);
    expect(out.map((x) => x.name)).toEqual(['sun', 'book', 'fri']);
    expect(out[1]).toBe(picked);
  });
});
