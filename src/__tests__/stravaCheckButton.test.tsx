// @vitest-environment happy-dom
// "בדיקת ההתראות מ־Strava" on the server-errors screen: looks only, one sentence per case, no id and no address.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const h = vi.hoisted(() => ({ check: null as unknown, status: null as unknown, errors: undefined as unknown, calls: [] as unknown[][] }));
vi.mock('@/lib/api', () => ({
  useApi: (url: string) => ({ data: url.startsWith('/api/admin/errors') ? h.errors : undefined }),
  // apiFetcher records the address for ScreenPrefetch, which would ask Strava again without a press.
  apiFetcher: () => { throw new Error('recorded for prefetch'); },
  prefetchApi: async (...a: unknown[]) => {
    h.calls.push(a);
    const v = String(a[0]).includes('webhook-subscribe') ? h.check : h.status;
    if (v instanceof Error) throw v;
    return v;
  },
}));
const { default: Page } = await import('@/app/(app)/dashboard/errors/page');

const NAME = 'בדיקת ההתראות מ־Strava';
const open = () => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><Page /></NextIntlClientProvider>);
const answer = (problem: string) => ({ problem, healthy: problem === 'none', subscriptions: [{ callback_url: 'https://old.test/hook?token=abc' }], expectedCallback: 'https://app.test/hook', diagnosis: 'secret 314159' });
const press = async () => {
  open();
  fireEvent.click(screen.getByRole('button', { name: NAME }));
  await waitFor(() => expect(screen.getByRole('status').textContent).not.toBe(''));
  return screen.getByRole('status').textContent!;
};

beforeEach(() => {
  h.errors = { ready: true, days: [], total: 0, groups: [] };
  h.check = answer('none'); h.status = { stravaNotifications: { state: 'silent' } }; h.calls = [];
});
afterEach(cleanup);

describe('the button', () => {
  it.each([
    ['no_subscription', 'silent', 'noSubscription'],
    ['other_address', 'silent', 'otherAddress'],
    ['setting_missing', 'silent', 'settingMissing'],
    ['setting_mismatch', 'silent', 'settingMismatch'],
    ['none', 'silent', 'silent'],
    ['none', 'ok', 'ok'],
    ['none', 'unknown', 'unknown'],
  ])('%s, %s: its sentence and its next step', async (problem, state, key) => {
    h.check = answer(problem); h.status = { stravaNotifications: { state, events24h: state === 'ok' ? 3 : state === 'silent' ? 0 : null } };
    const text = await press();
    const copy = (he.serverErrors.stravaCheck.cases as Record<string, { what: string; next: string }>)[key];
    expect(text).toContain(copy.what);
    expect(text).toContain(copy.next);
    expect(document.body.textContent).not.toMatch(/314159|token|https?:|old\.test|secret/);
  });

  it('two plain reads and nothing else; one button on the screen', async () => {
    await press();
    expect(h.calls).toEqual([['/api/admin/strava/webhook-subscribe'], ['/api/admin/status']]);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('nothing is asked before the press', () => { open(); expect(h.calls).toEqual([]); });

  it('Strava could not be asked: says so, not a verdict', async () => {
    h.check = new Error('500');
    expect(await press()).toContain(he.serverErrors.stravaCheck.cases.failed.what);
  });

  it('an older server without `problem`: not "all fine"', async () => {
    h.check = { healthy: true };
    expect(await press()).toContain(he.serverErrors.stravaCheck.cases.failed.what);
  });

  it('only the check failed to read the last day: the connection verdict stays', async () => {
    h.status = new Error('500');
    expect(await press()).toContain(he.serverErrors.stravaCheck.cases.unknown.what);
  });

  it('no member connected: does not say that notifications arrived', async () => {
    h.status = { stravaNotifications: { state: 'ok', events24h: 0 } };
    const text = await press();
    expect(text).toContain((he.serverErrors.stravaCheck.cases as Record<string, { what: string }>).nobody?.what ?? 'missing');
    expect(text).not.toContain(he.serverErrors.stravaCheck.cases.ok.what);
  });

  it('not an admin (the errors were refused): no button', () => {
    h.errors = undefined;
    open();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('both languages have every case', () => {
    expect(Object.keys(en.serverErrors.stravaCheck.cases)).toEqual(Object.keys(he.serverErrors.stravaCheck.cases));
  });
});
