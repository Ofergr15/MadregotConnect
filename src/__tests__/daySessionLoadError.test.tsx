// @vitest-environment happy-dom
/**
 * R22 G3 follow-up (ticket 123) — /dashboard/day-session: a failed load is not an empty day.
 *
 * Only a 403 used to be handled; any other failure for the chosen date (500, network,
 * timeout) left `loaded` undefined and the form opened blank, as if that day had no session,
 * so a coach could write over a session the page never read. Now it shows LoadError with a
 * retry, and the form comes back once the date loads. 403 keeps its own "no access" card.
 * Synthetic data only.
 */
import { cleanup, fireEvent, render as rtlRender } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const DATE = '2030-01-15';
const SESSION_KEY = `/api/day-session?date=${DATE}`;
const h = vi.hoisted(() => ({
  byKey: {} as Record<string, { data?: unknown; error?: unknown }>,
  retries: [] as string[],
}));
vi.mock('@/lib/api', () => ({
  useApi: (k: string | null) => ({
    mutate: async () => { if (k) h.retries.push(k); return undefined; },
    ...(k ? h.byKey[k] ?? {} : {}),
  }),
  apiHeaders: async () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer t' }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }) }));

const { default: Page } = await import('@/app/(app)/dashboard/day-session/page');
const render = () =>
  rtlRender(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);

// Open straight on that date's form, the way the coach's push link does.
beforeEach(() => { window.history.replaceState(null, '', `/dashboard/day-session?date=${DATE}`); });
afterEach(() => { cleanup(); h.byKey = {}; h.retries = []; });

describe('day-session: a load error for the chosen date', () => {
  it('a 500 shows LoadError with a retry, not the empty form', () => {
    h.byKey[SESSION_KEY] = { error: Object.assign(new Error('boom'), { status: 500 }) };
    const { getByRole, queryByLabelText, baseElement } = render();
    expect(getByRole('alert').textContent).toContain(he.loadError.title);
    expect(queryByLabelText(he.daySession.workout)).toBeNull();      // no blank workout box
    expect(baseElement.textContent).not.toContain(he.daySession.toNutrition);
    fireEvent.click(getByRole('button', { name: he.loadError.retry }));
    expect(h.retries).toEqual([SESSION_KEY]);
  });

  it('a network error (no status) is the same', () => {
    h.byKey[SESSION_KEY] = { error: new TypeError('Failed to fetch') };
    const { getByRole, queryByLabelText } = render();
    expect(getByRole('button', { name: he.loadError.retry })).toBeTruthy();
    expect(queryByLabelText(he.daySession.workout)).toBeNull();
  });

  it('a 403 keeps its own no-access card', () => {
    h.byKey[SESSION_KEY] = { error: Object.assign(new Error('no'), { status: 403 }) };
    const { baseElement, queryByRole } = render();
    expect(baseElement.textContent).toContain(he.daySession.noAccess);
    expect(queryByRole('button', { name: he.loadError.retry })).toBeNull();
  });

  it('a day that loaded with no session still opens the empty form', () => {
    h.byKey[SESSION_KEY] = { data: { setup: true, session: null } };
    const { getByLabelText, queryByRole } = render();
    expect(getByLabelText(he.daySession.workout)).toBeTruthy();
    expect(queryByRole('button', { name: he.loadError.retry })).toBeNull();
  });
});
