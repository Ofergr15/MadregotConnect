// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/api', () => ({ useApi: () => ({ data: undefined, error: undefined }), apiHeaders: async () => ({}) }));

import { DispatchList } from '@/components/academy/WatchDispatch';
import { buildDispatchReport, slotKey, type DeliveryRow, type DispatchAthlete } from '@/lib/academy/dispatch';
import type { DispatchRosterEntry } from '@/lib/academy/week-status';

const TODAY = '2026-12-17';
const PAST = '2026-12-15';
const SENT = '2026-12-13T18:04:00.000Z'; // 20:04 Israel
const BACK = '2026-12-15T04:20:00.000Z'; // 06:20 Israel

const ATHLETES: DispatchAthlete[] = [
  { id: 'ran', name: 'Dor Alon', connection: 'ok' },
  { id: 'blind', name: 'Tal Regev', connection: 'failed' },
  { id: 'freestyle', name: 'Noa Ben Ari', connection: 'ok' },
  { id: 'failed', name: 'Uri Gal', connection: 'ok' },
  { id: 'down', name: 'Maya Kfir', connection: 'ok' },
  { id: 'pending', name: 'Avi Barak', connection: 'ok' },
  { id: 'ahead', name: 'Tamar Gold', connection: 'ok' },
  { id: 'quiet', name: 'Yuval Shapira', connection: 'ok' },
];

const DELIVERIES: DeliveryRow[] = [
  { athlete_id: 'ran', workout_date: PAST, status: 'success', created_at: SENT, device_confirmed_at: BACK },
  { athlete_id: 'blind', workout_date: PAST, status: 'success', created_at: SENT },
  { athlete_id: 'freestyle', workout_date: PAST, status: 'success', created_at: SENT },
  { athlete_id: 'failed', workout_date: PAST, status: 'failed', created_at: SENT, error_message: 'No Garmin auth token' },
  { athlete_id: 'down', workout_date: PAST, status: 'failed', created_at: SENT, error_message: 'Request failed with status code 503' },
  { athlete_id: 'pending', workout_date: PAST, status: 'pending', created_at: SENT, garmin_workout_id: '881' },
  { athlete_id: 'ahead', workout_date: '2026-12-18', status: 'success', created_at: SENT },
  { athlete_id: 'quiet', workout_date: PAST, status: 'success', created_at: SENT },
];

const report = buildDispatchReport({
  athletes: ATHLETES,
  deliveries: DELIVERIES,
  activityDays: new Set([slotKey('ran', PAST), slotKey('freestyle', PAST)]),
  expected: new Map([['quiet', ['2026-12-14']]]),
  today: TODAY,
});

const roster: DispatchRosterEntry[] = [
  { athleteId: 'new1', name: 'Lior Paz', hasGarmin: true, connection: 'ok' as DispatchRosterEntry['connection'], planWorkouts: 0 },
  { athleteId: 'new2', name: 'Gil Ron', hasGarmin: true, connection: 'ok' as DispatchRosterEntry['connection'], planWorkouts: 0 },
  { athleteId: 'app1', name: 'Rina Tal', hasGarmin: false, connection: 'none' as DispatchRosterEntry['connection'], planWorkouts: 3 },
];

const show = (locale: 'he' | 'en', r = { ...report, roster }) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <DispatchList report={r} onBuild={() => {}} />
    </NextIntlClientProvider>,
  );

afterEach(() => cleanup());

describe('WatchDispatch copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.watchDispatch).sort()).toEqual(Object.keys(he.watchDispatch).sort());
  });

  it('shows the Hebrew screen unchanged', () => {
    const { container } = show('he');
    const text = container.textContent ?? '';
    for (const s of [
      'נשלחו לגרמין', 'רצו מהאימון', 'בלי אימון מאושר',
      'מתאמנים אין אימון מאושר',
      'ל־2 מתאמנים עוד אין תוכנית',
      'מתאמן אחד בלי Garmin — התוכנית רק באפליקציה',
      'מתאמן אחד לא מסונכרנים — אי אפשר לדעת אם ביצעו, וזה לא אומר שלא רצו. צריך לחבר מחדש את גרמין: Tal Regev',
      'לא נשלח', 'לא אושר', 'אין לנו נתונים', 'רץ מהאימון', 'מחכה בגרמין', 'רץ בלי המבנה', 'לא נרשמה ריצה',
      'חזר מהשעון ב-06:20',
      'נשלח ב-20:04, מחכה ליום האימון',
      'גרמין: No Garmin auth token',
      'גרמין קיבל אבל לא אישר — כדאי לדחוף שוב',
      'התוכנית ביקשה אימון ביום הזה ולא נדחף אף פעם',
      'רץ באותו יום, אבל לא התחיל מהאימון בשעון',
    ]) expect(text).toContain(s);
    expect(container.querySelector('b')?.textContent).toBe('אי אפשר לדעת');
    for (const n of container.querySelectorAll('bdi')) expect(n.getAttribute('dir')).toBe('ltr');
  });

  it('shows the all-clear and empty states', () => {
    const clear = show('he', { ...report, rows: report.rows.filter(r => r.state === 'ran_from_it'), needsAttention: [], roster: [] });
    expect(clear.container.textContent).toContain('כל האימונים יצאו. אין מה לתקן.');
    cleanup();
    const empty = show('he', { ...report, rows: [], needsAttention: [], roster: [] });
    expect(empty.container.textContent).toContain('לא נדחפו אימונים בשבוע הזה.');
  });

  it('speaks English with no Hebrew left on the screen', () => {
    const { container } = show('en');
    const text = container.textContent ?? '';
    expect(text).toContain('Sent to Garmin');
    expect(text).toContain("2 trainees don't have a plan yet");
    expect(text).toContain('Came back from the watch at 06:20');
    expect(text).toContain('Garmin: No Garmin auth token');
    expect(text).not.toMatch(/[\u05d0-\u05ea]/);
  });
});
