// @vitest-environment happy-dom
// The week card on somebody else's profile when the server has no plan to show (a trainee with no pack, or a week nobody
// wrote): not "not published yet" and not a day of rest. Synthetic data only.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ plan: {} as { data?: unknown; error?: unknown } }));
const none = () => Array.from({ length: 7 }, () => []);
const stats = { planWeek: { weekStart: '2026-12-20', today: 2, km: 0, runs: 0, seconds: 0, days: Array(7).fill(0), dayRuns: none(), lastWeekSoFar: 0, lastDays: Array(7).fill(0), lastDayRuns: none(), weeks: [], avgKm: 0 } };
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (k: string | null) => ({ data: undefined, error: undefined, mutate: async () => {}, ...(k?.startsWith('/api/plans/week?') ? h.plan : k?.includes('/stats') ? { data: stats } : {}) }),
}));
vi.stubGlobal('fetch', async () => new Response('{}', { status: 200 }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const { MyWeekCard } = await import('@/components/profile/MyWeekCard');

const NONE = { hasPlan: false, hasClubPlan: false, sessions: [], dailyDistances: [] };
const NOT_YET = he.profile.myWeekNoPlan, NOTHING = he.profile.weekNoPlanToShow, REST = he.activities.runType_rest;
const show = async (owner: boolean, academyLane = false) => {
  await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><MyWeekCard athleteId="a1" owner={owner} academyLane={academyLane} /></NextIntlClientProvider>); });
  const card = document.body.textContent!;
  const label = he.profile.weekDayOpen.replace('{day}', he.common.dayNames[1]);
  await act(async () => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label)!); });
  // The open day is drawn after the card, in its sheet, which is loaded on the first tap.
  await waitFor(() => expect(document.body.textContent).toContain(`${he.common.dayNames[1]} · 21.12`));
  return { card, day: document.body.textContent!.split(`${he.common.dayNames[1]} · 21.12`)[1] };
};
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-22T10:00:00+02:00')); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the week card with no plan', () => {
  it('a visitor: there is no plan to show, on the card and in an opened day', async () => {
    h.plan = { data: NONE };
    const { card, day } = await show(false);
    expect(card).toContain(NOTHING);
    expect(card).not.toContain(NOT_YET);
    expect(day).toContain(NOTHING);
    expect(day).not.toContain(REST);
  });
  it.each([['the runner', true, false], ['staff who read the trainee\'s own week', false, true]])('%s: not published yet, and no day of rest', async (_n, owner, lane) => {
    h.plan = { data: NONE };
    const { card, day } = await show(owner, lane);
    expect(card).toContain(NOT_YET);
    expect(day).toContain(NOT_YET);
    expect(day).not.toContain(REST);
  });
  it('not read, or still being read: neither', async () => {
    h.plan = { error: new Error('500') };
    expect((await show(false)).day).toContain(he.trainee.week.error);
    cleanup();
    h.plan = {};
    const { card, day } = await show(false);
    for (const x of [NOT_YET, NOTHING]) expect(card).not.toContain(x);
    expect(day).not.toContain(REST);
  });
  it('a day with nothing in a week that has a plan is a day of rest, as before', async () => {
    h.plan = { data: { ...NONE, hasPlan: true, hasClubPlan: true } };
    expect((await show(false)).day).toContain(REST);
  });
});
