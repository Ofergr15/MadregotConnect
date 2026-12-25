// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../messages/en.json';

/** R119-02 on the web: "Publish now" when who it reaches was not read. The confirm says so, never "0 active runners". */

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('week=2026-12-20') }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
const { WeekEditor } = await import('@/components/web-admin/WeekEditor');

let reach: object = {};
const calls: string[] = [];
const asked: string[] = [];
beforeEach(() => {
  calls.length = 0; asked.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    return new Response(JSON.stringify({ week: '2026-12-20', published: null, draft: { id: 'v', version: 1, state: 'draft', publish_at: null, body: { workouts: [] } }, push: null, ...reach }), { status: 200 });
  }));
  // The coach says no: nothing is published here.
  window.confirm = (text?: string) => { asked.push(String(text)); return false; };
});
// The stub stays: leaving the page gives the lock back, a moment after the unmount.
afterEach(cleanup);

const publishNow = async () => {
  render(<NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Jerusalem"><WeekEditor /></NextIntlClientProvider>);
  fireEvent.click(await screen.findByRole('button', { name: en.webAdmin.week.publishNow }));
  expect(calls.filter((c) => c.includes('/publish'))).toEqual([]);
  return asked;
};

describe('the publish confirm', () => {
  it('counts read: says them', async () => {
    reach = { audience: { runners: 12, garmin: 7, academy: 3 } };
    expect(await publishNow()).toEqual([expect.stringContaining('12 active runners, 7 connected')]);
  });

  it('counts not read: says that, and no number', async () => {
    reach = { audience: null, audienceUnread: true };
    const said = await publishNow();
    expect(said).toEqual([en.webAdmin.week.publishConfirmUnread]);
    expect(said[0]).not.toMatch(/\d/);
  });
});
