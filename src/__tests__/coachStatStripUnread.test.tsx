// @vitest-environment happy-dom
// The numbers on the coach's home: what was not read is "—" with a retry, never 0 athletes or 0/7.
// Synthetic data only; nothing is sent.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown; error?: unknown }>, retried: [] as string[], opts: {} as Record<string, unknown> }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (k: string | null, o?: unknown) => {
    if (k) h.opts[k] = o;
    const r = (k && h.byKey[k]) || {};
    return { data: undefined, error: undefined, ...r, isLoading: !!k && !('data' in r) && !('error' in r), mutate: async () => { h.retried.push(k!); } };
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const { CoachStatStrip } = await import('@/components/home/CoachStatStrip');
const FAILED = { error: new Error('500') };
const show = async (el: React.ReactElement) => { await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>); }); };
const text = () => document.body.textContent!;
const buttons = () => Array.from(document.querySelectorAll('button'));
const click = async (label: string) => { await act(async () => { fireEvent.click(buttons().find((b) => b.textContent!.includes(label))!); }); };
const retry = () => click(he.loadError.retry);
beforeEach(() => { h.byKey = {}; h.retried = []; h.opts = {}; });
afterEach(cleanup);

const weekly = { weekTotalMin: 40, weekTotalMax: 50, weekDelta: 0, trainingDays: 0 };
const stats = { athleteCount: 0, groupCount: 3, deliverySuccessRate: null };
it('neither was read: no 0 anywhere, and a retry', async () => {
  const onRetry = vi.fn();
  await show(<CoachStatStrip weekly={undefined} stats={undefined} failed onRetry={onRetry} />);
  expect(text()).toContain(he.loadError.partial);
  expect(document.querySelector('section')!.textContent).not.toMatch(/\d/);
  await retry();
  expect(onRetry).toHaveBeenCalledTimes(1);
});
it('only the week was read: its numbers stay', async () => {
  await show(<CoachStatStrip weekly={weekly} stats={undefined} failed onRetry={() => undefined} />);
  expect(text()).toContain('40–50');
  expect(text()).toContain('0/7');
  expect(text()).toContain('— groups');
});
it('one count was not read by the route: only it is a dash, with the note', async () => {
  await show(<CoachStatStrip weekly={weekly} stats={{ athleteCount: null, groupCount: 3, deliverySuccessRate: 90, deliveryCount: 10 }} failed={false} onRetry={() => undefined} />);
  expect(text()).toContain('—Athletes');
  expect(text()).toContain('3 groups');
  expect(text()).toContain('90%');
  expect(text()).toContain(he.loadError.partial);
});
it('a real 0 is still 0, with no note', async () => {
  await show(<CoachStatStrip weekly={weekly} stats={stats} failed={false} onRetry={() => undefined} />);
  expect(text()).toContain('0Athletes');
  expect(text()).toContain('3 groups');
  expect(text()).not.toContain(he.loadError.partial);
});
