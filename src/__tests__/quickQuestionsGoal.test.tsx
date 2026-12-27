// @vitest-environment happy-dom
// The four questions' goal row: the sheet saves the whole goal, so it opens only on one that was read.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const retry = vi.fn(async () => {});
// One object, as SWR hands back: a new one each render would restart the form's effect.
const ANSWERS = { availableDays: [], weeklyKm: null, limitations: null, answered: false, suggestedWeeklyKm: null };
let goal: { data?: unknown; error?: unknown } = {};
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), useApi: (key: string | null) => (key?.includes('/academy/goal')
  ? { ...goal, mutate: retry }
  : { data: ANSWERS, mutate: async () => {} }) }));
const send = vi.fn();
// The sheet's own animation and portal are not what is tested.
vi.mock('@/components/ui', async (orig) => ({ ...(await orig<object>()), Sheet: (p: { open: boolean; children: React.ReactNode }) => (p.open ? <div>{p.children}</div> : null) }));
vi.mock('@/components/academy/completion/shared', () => ({ sendJson: (...a: unknown[]) => send(...a) }));
let sheet: { open: boolean; error?: string | null; onDone: (g: unknown) => void } | null = null;
vi.mock('@/components/academy/completion/GoalSheet', () => ({ goalSummary: (g: { targetRace: string | null }) => g.targetRace, GoalSheet: (p: typeof sheet) => { sheet = p; return null; } }));
const { QuickQuestionsCard } = await import('@/components/academy/QuickQuestionsCard');

const t = he.academyQuickQuestions;
const draw = () => {
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><QuickQuestionsCard athleteId="t1" /></NextIntlClientProvider>);
  fireEvent.click(screen.getByText(t.title));
};
beforeEach(() => { goal = {}; sheet = null; retry.mockClear(); send.mockReset(); });
afterEach(cleanup);

it('a goal that did not load: says so and tries again, no empty form', () => {
  goal = { error: new Error('500') };
  draw();
  fireEvent.click(screen.getByText(t.goalUnread));
  expect(sheet?.open).toBe(false);
  expect(retry).toHaveBeenCalledTimes(1);
});

it('still loading: the row waits', () => {
  draw();
  fireEvent.click(screen.getByText(t.goalPick));
  expect(sheet?.open).toBe(false);
});

it('a save that failed is said, and the sheet stays open', async () => {
  goal = { data: { goal: { goalType: 'full', targetRace: 'Race A', targetRaceDate: null, goalTimeSec: null } } };
  draw();
  fireEvent.click(screen.getByText('Race A'));
  expect(sheet?.open).toBe(true);
  send.mockRejectedValue(new Error('500'));
  sheet!.onDone({});
  await waitFor(() => expect(sheet?.error).toBe(t.saveFailed));
  expect(sheet?.open).toBe(true);
});
