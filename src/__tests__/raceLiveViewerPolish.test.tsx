// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { ageParts, connection, pointKey, rowUpdatedAt } from '@/lib/race-live/viewerPolish';

/** Task 242: the spectator viewer — he + en, per-row "updated X ago", offline banner. */

describe('viewerPolish', () => {
  it('rowUpdatedAt: newest of position and last split; finished / nothing → null', () => {
    const at = (iso: string) => Date.parse(iso);
    expect(rowUpdatedAt({ state: 'running', position: { at: '2026-12-06T09:00:00Z' }, lastSplitAt: '2026-12-06T09:02:00Z' })).toBe(at('2026-12-06T09:02:00Z'));
    expect(rowUpdatedAt({ state: 'running', position: { at: '2026-12-06T09:05:00Z' }, lastSplitAt: '2026-12-06T09:02:00Z' })).toBe(at('2026-12-06T09:05:00Z'));
    expect(rowUpdatedAt({ state: 'running', position: null, lastSplitAt: 'junk' })).toBeNull();
    expect(rowUpdatedAt({ state: 'finished', position: { at: '2026-12-06T09:05:00Z' } })).toBeNull();
  });
  it('ageParts / pointKey / connection', () => {
    expect(ageParts(59.9)).toEqual({ unit: 'sec', n: 59 });
    expect(ageParts(61)).toEqual({ unit: 'min', n: 1 });
    expect(ageParts(7300)).toEqual({ unit: 'hour', n: 2 });
    expect(ageParts(-5)).toEqual({ unit: 'sec', n: 0 });
    expect(pointKey('half')).toEqual({ word: 'half' });
    expect(pointKey('25k')).toEqual({ code: '25K' });
    expect(connection({ browserOnline: false, fetchFailed: false, hasData: true })).toBe('offline');
    expect(connection({ browserOnline: true, fetchFailed: true, hasData: true })).toBe('failing');
    expect(connection({ browserOnline: true, fetchFailed: true, hasData: false })).toBe('online');
  });
});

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

describe('race-live viewer page', () => {
  it('Hebrew: every row on the course says how fresh it is; a finished row does not', async () => {
    const { container, getAllByTestId } = await renderAt('he', { data: { enabled: true, active: true, runners: RUNNERS } });
    expect(container.textContent).toContain('מעקב חי');
    expect(container.querySelector('[data-kind="position"]')!.textContent).toContain('23.4 ק״מ · 1:52:10');
    expect(container.querySelector('[data-kind="position"]')!.textContent).toContain('עודכן לפני 40 שנ׳');
    expect(container.querySelector('[data-kind="last_split"]')!.textContent).toContain('חצי · 1:30:00');
    expect(container.querySelector('[data-kind="last_split"]')!.textContent).toContain('עודכן לפני 4 דק׳');
    expect(container.querySelector('[data-kind="finished"]')!.textContent).toContain('סיום · 3:12:05');
    expect(getAllByTestId('row-updated')).toHaveLength(2);
    expect(container.textContent).not.toMatch(/[א-ת]\/[א-ת]/); // no gender slashes
  });

  it('English: the same board in English, no Hebrew on the page', async () => {
    const { container } = await renderAt('en', { data: { enabled: true, active: true, runners: RUNNERS } });
    expect(container.textContent).toContain('Live tracking');
    expect(container.textContent).toContain('23.4 km · 1:52:10');
    expect(container.textContent).toContain('Half · 1:30:00');
    expect(container.textContent).toContain('Updated 4 min ago');
    expect(container.textContent).toContain('Finished · 3:12:05');
    expect(container.textContent).not.toMatch(/[֐-׿]/);
  });

  it('offline: a banner, and the last board stays on screen', async () => {
    const { getByTestId, container } = await renderAt('he', { data: { enabled: true, active: true, runners: RUNNERS } });
    await act(async () => { window.dispatchEvent(new Event('offline')); });
    expect(getByTestId('offline-banner').dataset.conn).toBe('offline');
    expect(getByTestId('offline-banner').textContent).toContain('אין חיבור לאינטרנט');
    expect(container.querySelectorAll('li[data-kind]')).toHaveLength(3);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(container.querySelector('[data-testid="offline-banner"]')).toBeNull();
  });

  it('a failed refresh with an older board: "the server isn\'t answering", board kept', async () => {
    const { getByTestId, container } = await renderAt('en', { data: { enabled: true, active: true, runners: RUNNERS }, error: new Error('500') });
    expect(getByTestId('offline-banner').dataset.conn).toBe('failing');
    expect(container.querySelectorAll('li[data-kind]')).toHaveLength(3);
  });
});
