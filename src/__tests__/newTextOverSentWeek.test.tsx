// @vitest-environment happy-dom
// The week's file read again over a week its runners already have: the new text is on the coach's screen only, and nothing
// is written until it is saved or published by hand. It used to replace the week and hide it. Synthetic data only.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import type { ParsedWorkout } from '@/lib/ai/types';

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: undefined, mutate: async () => {} }), apiHeaders: async () => ({}) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/impersonation', async (orig) => ({ ...(await orig<object>()), useIsSuperUser: () => false }));
vi.mock('next/navigation', () => ({ useRouter: () => nav, useSearchParams: () => new URLSearchParams('') }));
vi.mock('@/components/WeekView', () => ({
  WeekView: ({ workouts, onWorkoutChange }: { workouts: ParsedWorkout[]; onWorkoutChange: (i: number, w: ParsedWorkout) => void }) => (
    <div><output data-testid="week">{workouts.map((w) => w.name).join(', ')}</output>
      <button type="button" onClick={() => onWorkoutChange(0, { ...workouts[0], name: 'edited' })}>edit</button></div>
  ),
}));
// The review sheet's two buttons that write.
vi.mock('@/components/DayByDayReview', () => ({ DayByDayReview: ({ onPublish }: { onPublish: () => void }) => <button type="button" onClick={onPublish}>publish it</button> }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanVerifyCard', () => ({ PlanVerifyCard: () => null }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanNamesCard', () => ({ PlanNamesCard: () => null }));
// The page is a big one, and the machine may be busy.
vi.setConfig({ testTimeout: 60_000 });
const { default: Page } = await import('@/app/(app)/dashboard/plan/new/page');

const run = (name: string) => ({ dayOfWeek: 0, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] }) as ParsedWorkout;
const packs = (name: string) => splitIntoGroups({ workouts: [run(name)] } as never);
type Put = { plan_id?: string; onlyWhileDraft?: true; status?: string; parsed_workouts?: ReturnType<typeof packs> };
let status: string, puts: Put[], fail: boolean, hold: Promise<void> | null, reading: Promise<void> | null, sentMeanwhile: boolean, changedMeanwhile: boolean;
let first: string | null, boardsStopped: string | null, refused: object | null;
const t = he.planner;

beforeEach(() => {
  first = null; boardsStopped = null; refused = null; status = 'pushed'; puts = []; fail = false; hold = null; reading = null; sentMeanwhile = false; changedMeanwhile = false; nav.push.mockClear(); nav.replace.mockClear();
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    const answer = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code });
    if (url.startsWith('/api/plans?')) { const week = new URLSearchParams(url.split('?')[1]).get('week_start_date')!; first ??= week; return answer(200, { plans: [{ id: week === first ? 'p' : 'q', week_start_date: week, status, created_at: '2026-12-01T00:00:00Z', parsed_workouts: packs(week === first ? 'old' : 'the other week') }] }); }
    if (url === '/api/plans/sync-from-program') { await reading; return answer(200, { workouts: [run('new text')] }); }
    if (url === '/api/plans' && init?.method === 'PUT') { const b = JSON.parse(init.body!) as Put; puts.push(b); await hold; if (refused) return answer(400, refused); if (b.onlyWhileDraft && changedMeanwhile) return answer(409, { code: 'week_changed', error: 'x', days: [0], weekVersion: 'v' }); if (b.onlyWhileDraft && sentMeanwhile) return answer(409, { code: 'week_sent', plan: { id: 'p', week_start_date: first, status: 'pushed', created_at: '2026-12-01T00:00:00Z', parsed_workouts: packs('theirs') } }); return fail ? answer(500, { error: 'down' }) : answer(200, { plan: {} }); }
    if (url === '/api/plans/p/clipboards' && boardsStopped) return answer(409, { error: 'x', code: boardsStopped });
    if (url === '/api/plans/p/clipboards') return answer(200, { plan: { parsed_workouts: packs('published') } });
    return answer(404, {});
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const names = (p?: Put) => p?.parsed_workouts?.group1.workouts.map((w) => w.name);
const buttons = (text: string) => Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.trim() === text);
const press = async (text: string) => { const all = buttons(text); expect(all.length, text).toBeGreaterThan(0); fireEvent.click(all.at(-1)!); await settle(); };
const week = () => document.querySelector('[data-testid="week"]')?.textContent;
// The question comes in a sheet that is loaded when first needed.
const askSync = async () => { const before = buttons(t.sync).length; await press(t.sync); await waitFor(() => expect(buttons(t.sync).length).toBeGreaterThan(before), { timeout: 20_000 }); await press(t.sync); };
const open = async () => {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /><a href="/dashboard/other">other page</a></NextIntlClientProvider>);
  await waitFor(() => expect(week()).toBe('old'), { timeout: 20_000 });
};
const read = async () => { await open(); await askSync(); await waitFor(() => expect(week()).toBe('new text'), { timeout: 20_000 }); await settle(); };
const said = () => document.body.textContent!.includes(t.textNotSaved);
const unloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

describe.each(['pushed', 'partial'])('a %s week', (st) => {
  beforeEach(() => { status = st; });
  it('the new text is on the screen only, an edit of it too, and one line says so', async () => {
    await read();
    await press('edit');
    expect(week()).toBe('edited');
    expect(puts).toEqual([]);
    expect(said()).toBe(true);
  });
  it('saved by hand: the edited text goes, with no status, and then edits are saved at once again', async () => {
    await read();
    await press('edit');
    await press(t.saveChanges);
    expect(puts.map((p) => [names(p), p.status])).toEqual([[['edited'], undefined]]);
    expect(said()).toBe(false);
    expect(unloadAsks()).toBe(false);
    await press('edit');
    expect(puts).toHaveLength(2);
  });
});

describe('until it is saved', () => {
  it('a save that failed leaves it unsaved, and still nothing goes by itself', async () => {
    await read();
    fail = true;
    await press(t.saveChanges);
    expect(said()).toBe(true);
    await press('edit');
    expect(puts).toHaveLength(1);
    expect(week()).toBe('edited');
  });
  it('published: saved first, and the line is gone', async () => {
    await read();
    await press(t.reviewAndPublishShort + t.reviewAndPublish);
    await press('publish it');
    expect(puts.map((p) => [names(p), p.status])).toEqual([[['new text'], undefined]]);
    expect(week()).toBe('published');
    expect(said()).toBe(false);
  });
  it('the save before the publish was refused: the coach reads why, and not the general line; a fault of the server is the general line', async () => {
    const why = 'השבוע לא נשמר: לא ידוע באיזה יום ״tempo״.';
    refused = { error: why, code: 'bad_day' };
    await read();
    await press(t.reviewAndPublishShort + t.reviewAndPublish);
    await press('publish it');
    expect(document.body.textContent).toContain(why);
    expect(document.body.textContent).not.toContain(t.errors.couldNotSaveReviewed);
    expect(week()).toBe('new text');
    refused = null; fail = true;
    await press('publish it');
    expect(document.body.textContent).toContain(t.errors.couldNotSaveReviewed);
    expect(document.body.textContent).not.toContain('down');
  });
  it.each([['week_changed', t.errors.boardsWeekChanged], ['week_busy', t.errors.weekBusy]])('the boards were stopped (%s): the coach is told why, and the week is not shown as published', async (code, words) => {
    boardsStopped = code;
    await read();
    await press(t.reviewAndPublishShort + t.reviewAndPublish);
    await press('publish it');
    expect(document.body.textContent).toContain(words);
    expect(week()).toBe('new text');
  });
  it('an edit of the old week that was still being saved does not bring the old week back', async () => {
    let end: () => void = () => {};
    hold = new Promise((r) => { end = r; });
    await open();
    await press('edit');
    await askSync();
    await waitFor(() => expect(week()).toBe('new text'), { timeout: 20_000 });
    end(); await settle();
    expect(week()).toBe('new text');
    expect(said()).toBe(true);
    expect(puts).toHaveLength(1);
  });
  it('leaving asks: the page closed, a link, another week; "stay" stays', async () => {
    await read();
    expect(unloadAsks()).toBe(true);
    fireEvent.click(document.querySelector('a[href="/dashboard/other"]')!);
    await settle();
    expect(document.body.textContent).toContain(t.leaveText);
    await press(t.leaveTextNo);
    expect(nav.push).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector(`button[aria-label="${t.nextWeek}"]`)!);
    await settle();
    expect(nav.replace).not.toHaveBeenCalled();
    await press(t.leaveTextNo);
    expect(week()).toBe('new text');
    fireEvent.click(document.querySelector('a[href="/dashboard/other"]')!);
    await settle();
    await press(t.leaveTextYes);
    expect(nav.push).toHaveBeenCalledWith('/dashboard/other');
    expect(puts).toEqual([]);
  });
});

it('a draft week: replaced at once, only while it is a draft, as before, and leaving asks nothing', async () => {
  status = 'draft';
  await read();
  expect(puts.map((p) => [names(p), p.status, p.onlyWhileDraft])).toEqual([[['new text'], undefined, true]]);
  expect(said()).toBe(false);
  expect(unloadAsks()).toBe(false);
  await press('edit');
  expect(puts).toHaveLength(2);
});

describe('while the file is being read', () => {
  let end: () => void;
  const reads = async () => { reading = new Promise((r) => { end = r; }); await open(); await askSync(); };
  const next = async () => { fireEvent.click(document.querySelector(`button[aria-label="${t.nextWeek}"]`)!); await waitFor(() => expect(week()).toBe('the other week'), { timeout: 20_000 }); };
  const done = async () => { end(); await settle(); await settle(); };

  it('a draft published meanwhile on this page: the new text is on the screen only', async () => {
    status = 'draft';
    await reads();
    await press(t.reviewAndPublishShort + t.reviewAndPublish);
    await press('publish it');
    expect(puts).toHaveLength(1);
    await done();
    expect(week()).toBe('new text');
    expect(said()).toBe(true);
    await press('edit');
    expect(puts).toHaveLength(1);
  });
  it('published meanwhile from somewhere else: refused by the server, and the new text is on the screen only', async () => {
    status = 'draft'; sentMeanwhile = true;
    await reads(); await done();
    expect(week()).toBe('new text');
    expect(said()).toBe(true);
    await press('edit');
    expect(puts).toHaveLength(1);
  });
  it('a day changed by somebody else while it was being saved: said in the words of every other save, the text stays, and theirs can be loaded', async () => {
    status = 'draft'; changedMeanwhile = true;
    await reads(); await done();
    expect(week()).toBe('new text');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(t.errors.weekChanged.split('(')[0]);
    expect(document.body.textContent).not.toContain(t.errors.failedToSaveDraft);
    await press(t.loadChangedWeek);
    await waitFor(() => expect(week()).toBe('old'), { timeout: 20_000 });
    expect(document.body.textContent).not.toContain(t.errors.weekChanged.split('(')[0]);
  });
  it.each(['pushed', 'draft'])('another week is on the screen when it ends (%s): the text is dropped, that week is not touched, and it is said', async (st) => {
    status = st;
    await reads(); await next(); await done();
    expect(week()).toBe('the other week');
    expect(said()).toBe(false);
    expect(document.body.textContent).toContain(t.errors.weekMoved.split('{week}')[1]);
    expect(puts).toEqual([]);
    await press('edit');
    expect(puts.map((p) => [p.plan_id, names(p)])).toEqual([['q', ['edited']]]);
  });
});

describe('while the new text is being saved', () => {
  it('leaving asks, and an edit made meanwhile stays on the screen as not saved', async () => {
    let end: () => void = () => {};
    await read();
    hold = new Promise((r) => { end = r; });
    await press(t.saveChanges);
    expect(unloadAsks()).toBe(true);
    await press('edit');
    end(); await settle();
    expect(week()).toBe('edited');
    expect(said()).toBe(true);
    expect(puts.map(names)).toEqual([['new text']]);
    await press(t.saveChanges);
    expect(puts.map(names)).toEqual([['new text'], ['edited']]);
    expect(said()).toBe(false);
  });
});
