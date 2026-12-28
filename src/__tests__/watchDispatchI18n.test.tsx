// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { buildDispatchReport, slotKey } from '@/lib/academy/dispatch';
import { DispatchList, WatchDispatch } from '@/components/academy/WatchDispatch';

vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  apiHeaders: async () => ({}),
}));

// Synthetic data only, through the real report builder: every state is on the list.
const DAY = '2026-12-14';
const SENT = '2026-12-13T19:04:00.000Z';
const sent = (athlete_id: string, extra = {}) =>
  ({ athlete_id, workout_date: DAY, status: 'success', created_at: SENT, ...extra });

const report = {
  ...buildDispatchReport({
    athletes: [
      { id: 'ran', name: 'Ran', connection: 'ok' },
      { id: 'blind', name: 'Blind', connection: 'failed' },
      { id: 'unlinked', name: 'Unlinked', connection: 'none' },
      { id: 'freestyle', name: 'Freestyle', connection: 'ok' },
      { id: 'auth', name: 'Auth', connection: 'ok' },
      { id: 'down', name: 'Down', connection: 'ok' },
      { id: 'quiet', name: 'Quiet', connection: 'ok' },
      { id: 'pending', name: 'Pending', connection: 'ok' },
      { id: 'ahead', name: 'Ahead', connection: 'ok' },
      { id: 'never', name: 'Never', connection: 'ok' },
    ],
    deliveries: [
      sent('ran', { device_confirmed_at: '2026-12-14T04:20:00.000Z' }),
      sent('blind'),
      sent('unlinked'),
      sent('freestyle'),
      sent('auth', { status: 'failed', error_message: 'No Garmin auth token' }),
      sent('down', { status: 'failed', error_message: 'Request failed with status code 503' }),
      sent('quiet'),
      sent('pending', { status: 'pending', garmin_workout_id: '881' }),
      sent('ahead', { workout_date: '2026-12-18' }),
    ],
    activityDays: new Set([slotKey('ran', DAY), slotKey('freestyle', DAY)]),
    expected: new Map([['never', [DAY]]]),
    today: '2026-12-16',
  }),
  roster: [
    { athleteId: 'noplan', name: 'No Plan', hasGarmin: true, connection: 'ok' as const, planWorkouts: 0 },
    { athleteId: 'strava', name: 'Strava Only', hasGarmin: false, connection: 'none' as const, planWorkouts: 3 },
  ],
};

async function show(locale: 'he' | 'en', node: React.ReactNode) {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        {node}
      </NextIntlClientProvider>,
    );
  });
  return document.body.textContent!;
}

const list = <DispatchList report={report} weekStart="2026-12-13" onBuild={() => {}} />;

describe('watch dispatch copy', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('renders the Hebrew it rendered before the strings moved', async () => {
    const text = await show('he', list);
    for (const s of [
      'לא נשלח', 'עוד לא ידוע', 'אין לנו נתונים', 'רץ מהאימון', 'נשלח', 'רץ בלי המבנה', 'לא נרשמה ריצה',
      'למתאמן אחד עוד אין תוכנית', 'מתאמן אחד בלי Garmin — התוכנית רק באפליקציה',
      'אצל 4 מתאמנים אין אימון מאושר — ',
      '2 מתאמנים לא מסונכרנים — אי אפשר לדעת אם ביצעו, וזה לא אומר שלא רצו. צריך לחבר מחדש את גרמין: ',
      'החיבור לגרמין נפסק', 'גרמין: No Garmin auth token', 'התקלה בצד שלנו או אצל גרמין',
      'חזר מהשעון ב-06:20', 'נשלח ב-21:04, מחכה ליום האימון',
      'אין חיבור גרמין, אז ביצוע לא יכול לחזור', 'הריצות שלו לא מגיעות אלינו',
    ]) expect(text).toContain(s);
  });

  it('isolates only the digits, never the sentence', async () => {
    await show('he', list);
    const isolated = [...document.querySelectorAll('bdi')].map((e) => e.textContent!);
    expect(isolated).toContain('06:20');
    for (const s of isolated) expect(s).toMatch(/^[\d.:]+$/);
  });

  it('renders English with no Hebrew left over', async () => {
    const text = await show('en', list);
    for (const s of [
      '4 trainees have no confirmed workout', '2 trainees are not syncing', 'Came back from the watch at 06:20',
      'Garmin: No Garmin auth token', 'Not known yet', 'Sent to Garmin',
    ]) expect(text).toContain(s);
    expect(text).not.toMatch(/[\u0590-\u05FF]/);
  });

  it('falls back to translated copy when the load fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const text = await show('en', <WatchDispatch weekStart="2026-12-13" />);
    expect(text).toContain('We could not load the send status');
    expect(text).toContain('Try again');
    expect(text).not.toMatch(/[\u0590-\u05FF]/);
  });
});
