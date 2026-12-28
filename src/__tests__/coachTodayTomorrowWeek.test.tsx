// @vitest-environment happy-dom
// R134-02: on a Saturday tomorrow is in the next plan week; a week that was not read is said, never "not published".
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { COACH_ID } from '@/lib/constants';

const h = vi.hoisted(() => ({ byKey: {} as Record<string, { data?: unknown; error?: unknown }>, today: '2026-12-26', mutated: [] as string[] }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  useApi: (k: string | null) => {
    const hit = k ? Object.keys(h.byKey).find((p) => k.startsWith(p)) : undefined;
    return { data: undefined, error: undefined, ...(hit ? h.byKey[hit] : {}), mutate: async () => { h.mutated.push(k!); } };
  },
}));
const { CoachToday } = await import('@/components/coach-space/Today');
const t = he.coachSpaceToday;
const NOW = '2026-12-20', NEXT = '2026-12-27';
const setup = (w: string) => `/api/week-setup?week=${w}`;
const plansKey = (w: string) => `/api/plans?coach_id=${COACH_ID}&week_start_date=${w}`;
const put = (w: string, date: string, dow: number, status: string) => {
  h.byKey[setup(w)] = { data: { weekStart: w, plan: { status }, teamDays: [dow], days: [{ date, sessions: [{ name: '', km: 8 }], team: true }] } };
  h.byKey[plansKey(w)] = { data: { plans: status === 'none' ? [] : [{ id: `p-${w}`, status }] } };
  h.byKey[`/api/plans/watch-status?planId=p-${w}`] = { data: { planDays: [dow], noWatch: [], runners: [{ athleteId: 'r1', days: Array.from({ length: 7 }, (_, d) => (d === dow && status === 'pushed' ? 'ok' : 'none')) }] } };
};
const show = async () => { await act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><CoachToday /></NextIntlClientProvider>); }); return document.body.textContent!; };
const link = () => Array.from(document.querySelectorAll('a')).find((a) => a.textContent === t.publish);

beforeEach(async () => {
  h.mutated = [];
  h.byKey = { '/api/admin/people': { data: { today: '2026-12-26', people: [] } }, '/api/workout-feedback': { data: { items: [] } }, '/api/attendance': { data: { goingCount: 3 } } };
  put(NOW, '2026-12-26', 6, 'pushed'); put(NEXT, NEXT, 0, 'pushed');
});
afterEach(cleanup);

it('a published Sunday is published all Saturday, with nothing to publish', async () => {
  const text = await show();
  expect(text).toContain('פורסם · נשלח ל־1 שעונים');
  expect(text).toContain('3 אישרו הגעה');
  expect(text).not.toContain(t.tomorrowNotPublished);
  expect(link()).toBeUndefined();
});
it('a Sunday that is a draft is "not published", and the link opens its week', async () => {
  put(NEXT, NEXT, 0, 'draft');
  expect(await show()).toContain(t.tomorrowNotPublished);
  expect(link()?.getAttribute('href')).toBe(`/dashboard/week?week=${NEXT}`);
});
it.each(['the week', 'its plan', 'its watches'])('%s was not read: said, with a retry and no publish', async (what) => {
  const k = what === 'the week' ? setup(NEXT) : what === 'its plan' ? plansKey(NEXT) : `/api/plans/watch-status?planId=p-${NEXT}`;
  h.byKey[k] = { error: new Error('500') };
  const text = await show();
  expect(text.split(t.weekUnread)).toHaveLength(2); // tomorrow only; today's week was read
  expect(text).not.toContain(t.tomorrowNotPublished);
  expect(link()).toBeUndefined();
  await act(async () => { fireEvent.click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent === he.loadError.retry)!); });
  expect(h.mutated.some((m) => m.startsWith(k))).toBe(true);
});
it('still being read: neither failed nor "not published"', async () => {
  delete h.byKey[setup(NEXT)];
  const text = await show();
  expect(text).not.toContain(t.tomorrowNotPublished);
  expect(text).not.toContain(t.weekUnread);
  expect(link()).toBeUndefined();
});
it('this week was not read: today is not called "no session"', async () => {
  h.byKey[setup(NOW)] = { error: new Error('500') };
  const text = await show();
  expect(text).toContain(t.weekUnread);
  expect(text).not.toContain(t.noSession);
  expect(text).toContain('פורסם · נשלח ל־1 שעונים');
});
it('who is coming was not read: said, never "nobody"', async () => {
  h.byKey['/api/attendance'] = { error: new Error('500') };
  const text = await show();
  expect(text).toContain(t.goingUnread);
  expect(text).not.toContain(t.noneGoing);
});
