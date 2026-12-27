// @vitest-environment happy-dom
// R134-04: a day that went to an earlier Garmin account is a plain line on the coach's screens, in both languages.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { buildDispatchReport } from '@/lib/academy/dispatch';
import { EARLIER_ACCOUNT } from '@/lib/garmin/earlier-account';
import { DispatchList } from '@/components/academy/WatchDispatch';
import { PlanWatchTrack } from '@/components/plans/PlanWatchTrack';
import { PlanDetail } from '@/components/PlanDetail';

vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const DAY = '2026-12-14';
const failed = { athlete_id: 'x', workout_date: DAY, status: 'failed' as const, created_at: '2026-12-13T19:04:00.000Z', error_message: EARLIER_ACCOUNT, garmin_workout_id: '881' };
const show = async (locale: 'he' | 'en', node: React.ReactNode) => {
  await act(async () => {
    render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
  });
};

it.each([['he', 'נשלח לחשבון גרמין קודם'], ['en', 'Sent to an earlier Garmin account']] as const)('%s', async (locale, line) => {
  const report = buildDispatchReport({
    athletes: [{ id: 'x', name: 'Runner', connection: 'ok' }], deliveries: [failed], activityDays: new Set<string>(), today: DAY,
  });
  await show(locale, <DispatchList report={{ ...report, roster: [] }} weekStart="2026-12-13" onBuild={() => {}} />);
  expect(document.body.textContent).toContain(line);
  expect(document.body.textContent).not.toContain(EARLIER_ACCOUNT);
  cleanup();

  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ plan: {}, deliveries: [{ ...failed, id: 'd', athlete_name: 'Runner', device_confirmed_at: null }] })));
  await show(locale, <PlanDetail planId="p" weekStartDate="2026-12-13" />);
  await act(async () => { fireEvent.click(document.querySelector('button')!); });
  expect(document.body.textContent).toContain(line);
  expect(document.body.textContent).not.toContain(EARLIER_ACCOUNT);
  cleanup();

  const runner = { athleteId: 'x', name: 'Runner', pack: 0 as const, days: Array(7).fill('failed'), state: 'failed' as const, error: EARLIER_ACCOUNT, ok: 0, total: 7, at: null };
  await show(locale, <PlanWatchTrack data={{ runners: [runner], noWatch: [], notSent: [], planDays: [0], delivered: false, given: true }} pushing={false} busy={false} onRetry={() => {}} />);
  expect(document.body.textContent).toContain(line);
  expect(document.body.textContent).not.toContain(EARLIER_ACCOUNT);
});
