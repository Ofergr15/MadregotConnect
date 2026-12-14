// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { axeIssues, keyboardIssues } from './helpers/a11y';

/** Task 262 — the spectator viewer (#338) for a screen-reader user. */

const NOW = Date.parse('2026-12-06T09:00:00Z');
const api = { current: { data: null as unknown, error: null as unknown } };
vi.mock('@/lib/api', () => ({ useApi: () => api.current }));
vi.mock('@/components/FeedAvatar', () => ({ FeedAvatar: () => null }));
const { default: Page } = await import('@/app/(app)/dashboard/race-live/[eventId]/page');
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const RUNNERS = [
  { athleteId: 'a', name: 'Fresh', avatarUrl: null, bib: null, isSelf: true, state: 'running', splits: [{ point: 'start', elapsedSec: 0 }], lastPoint: '20k', lastSec: 5760, predictedSec: 12_100, lastSplitAt: iso(20 * 60_000), position: { distanceM: 23_400, elapsedSec: 6730, at: iso(40_000) } },
  { athleteId: 'b', name: 'Split', avatarUrl: null, bib: null, isSelf: false, state: 'running', splits: [{ point: 'start', elapsedSec: 0 }], lastPoint: 'half', lastSec: 5400, predictedSec: null, lastSplitAt: iso(4 * 60_000), position: null },
  { athleteId: 'c', name: 'Done', avatarUrl: null, bib: null, isSelf: false, state: 'finished', splits: [], lastPoint: 'finish', lastSec: 11_525, predictedSec: null, lastSplitAt: iso(60_000), position: null },
];

afterEach(() => { cleanup(); vi.useRealTimers(); api.current = { data: null, error: null }; });

async function renderAt(locale: 'he' | 'en', state: { data: unknown; error?: unknown }) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  api.current = { data: state.data, error: state.error ?? null };
  let out!: ReturnType<typeof render>;
  await act(async () => {
    out = render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Europe/Madrid"><Page params={Promise.resolve({ eventId: 'e1' })} /></NextIntlClientProvider>);
  });
  return out;
}

describe('race-live viewer — axe + keyboard', () => {
  it.each(['he', 'en'] as const)('%s: clean, and the predicted finish is read with its label', async (locale) => {
    const { container } = await renderAt(locale, { data: { enabled: true, active: true, runners: RUNNERS } });
    expect(await axeIssues(container)).toEqual([]);
    expect(keyboardIssues(container)).toEqual([]);
    const predicted = (locale === 'he' ? he : en).raceLive.predicted;
    expect(container.querySelector('li[data-kind="position"] .sr-only')?.textContent).toContain(predicted);
  });
});
