// @vitest-environment happy-dom
/**
 * R125-03, the page: the planner read the week once and every save sent the whole of it, so a page left open
 * wrote an old copy over what somebody else had saved. It now sends the version it holds, says so when it is
 * refused and keeps the edit, and reads the week again on return when nothing here is unsaved. Synthetic data only.
 */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import type { ParsedWorkout } from '@/lib/ai/types';

vi.mock('@/lib/api', () => ({ useApi: () => ({ data: undefined, mutate: async () => {} }), apiHeaders: async () => ({}) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/impersonation', async (orig) => ({ ...(await orig<object>()), useIsSuperUser: () => false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('') }));
// The week as the page holds it, and an edit as the editor confirms one.
vi.mock('@/components/WeekView', () => ({
  WeekView: ({ workouts, onWorkoutChange }: { workouts: ParsedWorkout[]; onWorkoutChange: (i: number, w: ParsedWorkout) => void }) => (
    <div><output data-testid="week">{workouts.map((w) => `${w.dayOfWeek} ${w.name}`).join(', ')}</output>
      {['one', 'two'].map((n, i) => <button key={n} type="button" onClick={() => onWorkoutChange(i, { ...workouts[i], name: n })}>{`edit ${n}`}</button>)}</div>
  ),
}));
vi.mock('@/app/(app)/dashboard/plan/new/PlanVerifyCard', () => ({ PlanVerifyCard: () => null }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanNamesCard', () => ({ PlanNamesCard: () => null }));
const { default: Page } = await import('@/app/(app)/dashboard/plan/new/page');

const run = (dayOfWeek: number, name: string) => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] }) as ParsedWorkout;
const packs = (...names: string[]) => splitIntoGroups({ workouts: names.map((n, i) => run(i * 2, n)) } as never);
let stored: { week: ReturnType<typeof packs>; v: number }, sent: Array<{ weekVersion?: string }>, reads: number, hold: null | Promise<void>, slowRead: null | Promise<void>;
const row = (week: string) => ({ id: 'p', week_start_date: week, status: 'pushed', created_at: '2026-12-01T00:00:00Z', parsed_workouts: structuredClone(stored.week), weekVersion: `v${stored.v}` });
let week = '';

beforeEach(() => {
  stored = { week: packs('sun', 'tue'), v: 1 }; sent = []; reads = 0; hold = null; slowRead = null;
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (url.startsWith('/api/plans?')) { reads += 1; week = new URLSearchParams(url.split('?')[1]).get('week_start_date')!; const now = row(week); await slowRead; return answer(200, { plans: [now] }); }
    if (url === '/api/plans' && init?.method === 'PUT') {
      const body = JSON.parse(init.body!); sent.push(body);
      await hold;
      if (body.weekVersion !== `v${stored.v}`) return answer(409, { code: 'week_changed', days: [2], error: 'server words', weekVersion: `v${stored.v}` });
      stored = { week: body.parsed_workouts, v: stored.v + 1 };
      return answer(200, { plan: row(week) });
    }
    return answer(404, {});
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const open = async () => {
  const ui = render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
  await waitFor(() => expect(ui.getByTestId('week').textContent).toBe('0 sun, 2 tue'));
  return ui;
};
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const theirs = () => { stored = { week: packs('sun', 'theirs'), v: stored.v + 1 }; };
const back = async () => { await act(async () => { window.dispatchEvent(new Event('focus')); }); await settle(); };
const t = he.planner;

describe('the planner, left open while somebody else saves the week', () => {
  it('an edit does not go over theirs: it says so, the edit stays, and theirs is loaded when asked', async () => {
    const ui = await open();
    theirs();
    fireEvent.click(ui.getByText('edit one'));
    await settle();
    expect(stored.week.group1.workouts.map((w) => w.name)).toEqual(['sun', 'theirs']);
    expect(ui.getByRole('alert').textContent).toContain(t.errors.weekChanged.split('(')[0]);
    expect(ui.container.textContent).not.toContain('server words');
    expect(ui.getByTestId('week').textContent).toBe('0 one, 2 tue');
    // A return to the page takes nothing away, and another edit is not slipped through.
    await back();
    fireEvent.click(ui.getByText('edit two'));
    await settle();
    expect(ui.getByTestId('week').textContent).toBe('0 one, 2 two');
    expect(stored.v).toBe(2);

    fireEvent.click(ui.getByText(t.loadChangedWeek));
    await waitFor(() => expect(ui.getByTestId('week').textContent).toBe('0 sun, 2 theirs'));
    expect(ui.queryByRole('alert')).toBeNull();
    fireEvent.click(ui.getByText('edit one'));
    await settle();
    expect(stored.week.group1.workouts.map((w) => w.name)).toEqual(['one', 'theirs']);
    expect(ui.queryByRole('alert')).toBeNull();
  });

  it('an edit confirmed while theirs is being loaded stays on the screen, and still does not go over theirs', async () => {
    const ui = await open();
    theirs();
    fireEvent.click(ui.getByText('edit one'));
    await settle();
    let go = () => {};
    slowRead = new Promise<void>((r) => { go = r; });
    fireEvent.click(ui.getByText(t.loadChangedWeek));
    await settle();
    fireEvent.click(ui.getByText('edit two'));
    await settle();
    go();
    await settle();
    expect(ui.getByTestId('week').textContent).toBe('0 one, 2 two');
    expect(ui.getByRole('alert').textContent).toContain(t.loadChangedWeek);
    fireEvent.click(ui.getByText('edit one'));
    await settle();
    expect(stored.week.group1.workouts.map((w) => w.name)).toEqual(['sun', 'theirs']);
  });

  it('two quick edits are both saved, the second on the first, and none is taken off the screen', async () => {
    const ui = await open();
    let go = () => {};
    hold = new Promise<void>((r) => { go = r; });
    fireEvent.click(ui.getByText('edit one'));
    fireEvent.click(ui.getByText('edit two'));
    await settle();
    go();
    await settle();
    expect(sent.map((b) => b.weekVersion)).toEqual(['v1', 'v2']);
    expect(stored.week.group1.workouts.map((w) => w.name)).toEqual(['one', 'two']);
    expect(ui.getByTestId('week').textContent).toBe('0 one, 2 two');
    expect(ui.queryByRole('alert')).toBeNull();
  });

  it('back on the page with nothing unsaved: theirs is shown, and the next edit is made on it', async () => {
    const ui = await open();
    theirs();
    await back();
    expect(ui.getByTestId('week').textContent).toBe('0 sun, 2 theirs');
    fireEvent.click(ui.getByText('edit one'));
    await settle();
    expect(stored.week.group1.workouts.map((w) => w.name)).toEqual(['one', 'theirs']);
  });

  it('an open edit mode is left alone on return', async () => {
    const ui = await open();
    fireEvent.click(ui.getByLabelText(t.edit));
    theirs();
    const n = reads;
    await back();
    expect(reads).toBe(n);
    expect(ui.getByTestId('week').textContent).toBe('0 sun, 2 tue');
  });
});
