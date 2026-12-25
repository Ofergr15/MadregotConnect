// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../messages/en.json';

/** A read that failed for good: the coach's screens say so with a retry, instead of loading for ever or showing nothing. */

const h = vi.hoisted(() => ({ status: 500, mutate: vi.fn(async () => {}) }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  useApi: () => ({ data: undefined, isLoading: false, error: Object.assign(new Error('x'), { status: h.status }), mutate: h.mutate }),
}));
const { default: TeamVolume } = await import('@/app/(app)/dashboard/team-volume/page');
const { CoachInsights } = await import('@/components/coach-space/Insights');
const { TraineeSetupBanner } = await import('@/components/academy/TraineeSetup');
const open = (ui: ReactNode) => render(<NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);
beforeEach(() => { h.status = 500; h.mutate.mockClear(); });
afterEach(cleanup);

it.each<[string, () => ReactNode]>([
  ['team volume', () => <TeamVolume />],
  ['coach insights', () => <CoachInsights />],
  ["the trainee's setup banner", () => <TraineeSetupBanner athleteId="t1" />],
])('%s: a retry', (_name, ui) => {
  open(ui());
  fireEvent.click(screen.getByRole('button', { name: en.loadError.retry }));
  expect(h.mutate).toHaveBeenCalledTimes(1);
});

it('the setup banner for somebody who is not their coach: still nothing', () => {
  h.status = 404;
  const { container } = open(<TraineeSetupBanner athleteId="t1" />);
  expect(container.textContent).toBe('');
});
