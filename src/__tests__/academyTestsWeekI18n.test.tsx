// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { Registry, RegistryRow } from '@/lib/academy/tests';
import type { DispatchRosterEntry } from '@/lib/academy/week-status';

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: () => ({}) }));

import { BuildButton, PlansWeekStatusView, ResendButton } from '@/components/academy/PlansWeekStatus';
import { RecordTest } from '@/components/academy/RecordTest';
import { RegistryList } from '@/components/academy/TestRegistry';

type Locale = 'he' | 'en';
const HEBREW = /[א-ת]/;
const noop = () => {};

const show = (locale: Locale, ui: ReactNode) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      {ui}
    </NextIntlClientProvider>,
  ).container;

/** Everything a person or a screen reader gets: the markup, so labels and placeholders count. */
const markup = (locale: Locale, ui: ReactNode) => show(locale, ui).innerHTML;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const row = (id: string, name: string, over: Partial<RegistryRow> = {}): RegistryRow => ({
  athleteId: id, name, bandNumber: 1, lastTestDate: '2026-12-01', lastTestId: `t-${id}`, lastPaceSec: 280,
  deltaSec: -12, direction: 'improved', ageDays: 16, excludedCount: 0, overdue: false, ...over,
});
const NO_TEST = { lastTestDate: null, lastTestId: null, lastPaceSec: null, deltaSec: null, direction: null, ageDays: null, overdue: true };

const registry = (rows: RegistryRow[]): Registry => ({
  rows,
  summary: { improved: 1, same: 1, regressed: 0, noDelta: 4, overdue: 0, neverTested: 0 },
  byBand: [
    { bandNumber: 1, athletes: 3, averageDeltaSec: -12, direction: 'improved' },
    { bandNumber: null, athletes: 2, averageDeltaSec: null, direction: null },
  ],
});

const FULL = registry([
  row('a', 'Noa Barak'),
  row('b', 'Yoav Cohen', { ageDays: 150, overdue: true }),
  row('c', 'Raz Kedem', NO_TEST),
  row('d', 'Tamar Gold', { ...NO_TEST, excludedCount: 1 }),
  row('e', 'Omer Shani', { ...NO_TEST, excludedCount: 2 }),
  row('f', 'Gal Peled', { deltaSec: null, direction: null }),
]);

function openRegistry(locale: Locale, data = FULL) {
  const c = show(locale, <RegistryList registry={data} onStartRound={noop} onAnalyse={noop} />);
  fireEvent.click(c.querySelector('button[aria-expanded]')!);
  return c.innerHTML;
}

describe('TestRegistry copy', () => {
  it('reads in Hebrew exactly as it did before the strings moved', () => {
    const out = openRegistry('he');
    expect(out).toContain('<span class="font-bold"><bdi dir="ltr">4</bdi> מתאמנים בלי טסט עדכני</span> — בלי טסט אין עדכון ספים, והתוכניות שלהם רצות על נתונים ישנים: ');
    expect(out).toContain('<bdi dir="ltr">6</bdi> מתאמנים<span class="font-normal text-ink-400"> · הטסט האחרון של כל אחד</span>');
    expect(out).toContain('</bdi> · לפני 16 ימים');
    expect(out).toContain('</bdi> · לפני 5 חודשים');
    expect(out).toContain('דבוקה <bdi dir="ltr">1</bdi>');
    expect(out).toContain('<bdi dir="ltr">−12</bdi> שנ׳');
    expect(out).toContain('aria-label="ניתוח הטסט של Noa Barak"');
    for (const s of ['לא נרשם טסט מעולם', 'הטסט היחיד לא נכלל', 'כל הטסטים לא נכללו', 'הטסט נזרק', 'אין טסט', 'בסיס', 'שבץ סבב טסטים']) {
      expect(out).toContain(s);
    }
  });

  it('reads in English with no Hebrew left', () => {
    const out = openRegistry('en');
    expect(out).not.toMatch(HEBREW);
    expect(out).toContain('<bdi dir="ltr">4</bdi> trainees have no up-to-date test');
    expect(out).toContain('16 days ago');
    expect(out).toContain('5 months ago');
  });

  it('counts one trainee in words, and says what an empty roster is missing', () => {
    const one = registry([row('b', 'Yoav Cohen', { overdue: true, ageDays: 1 })]);
    expect(openRegistry('he', one)).toContain('מתאמן אחד בלי טסט עדכני');
    cleanup();
    const out = openRegistry('en', one);
    expect(out).toContain('One trainee has no up-to-date test');
    expect(out).toContain('1 day ago');
    cleanup();
    expect(markup('he', <RegistryList registry={registry([])} />)).toContain('אין אף מתאמן באקדמיה.');
    expect(markup('en', <RegistryList registry={registry([])} />)).not.toMatch(HEBREW);
  });
});

const PEOPLE = [{ athleteId: 'a', name: 'Noa Barak' }, { athleteId: 'b', name: 'Yoav Cohen' }];

function openForm(locale: Locale, over: object = {}) {
  const c = show(locale, <RecordTest athletes={PEOPLE} onSaved={noop} {...over} />);
  fireEvent.click(c.querySelector('button')!);
  return c;
}

describe('RecordTest copy', () => {
  it('reads in Hebrew exactly as it did before the strings moved', () => {
    const c = openForm('he');
    expect(c.innerHTML).toContain('משך הטסט קבוע: <bdi dir="ltr">30:00</bdi>. מודדים את המרחק.');
    expect(c.innerHTML).toContain('placeholder="למשל 168"');
    expect(c.innerHTML).toContain('רישום טסט');
    cleanup();
    expect(openForm('he', { protocol: '2000m' }).innerHTML).toContain('המרחק קבוע: <bdi dir="ltr">2000</bdi> מ׳. מודדים את הזמן.');
    cleanup();
    expect(openForm('he', { selfSubmit: true }).innerHTML).toContain('שליחה לאישור');
  });

  it.each([['30min', false], ['2000m', true], ['other', false]])('reads in English with no Hebrew left (%s)', (protocol, selfSubmit) => {
    const c = openForm('en', { protocol, selfSubmit });
    fireEvent.change(c.querySelector('input[type="date"]')!, { target: { value: '2099-01-01' } });
    const distance = c.querySelector('input[placeholder="6420"]');
    if (distance) fireEvent.change(distance, { target: { value: '6.42' } });
    expect(c.innerHTML).toContain('That date is in the future');
    if (protocol === '30min') expect(c.innerHTML).toContain("This pace doesn't look right");
    expect(c.innerHTML).not.toMatch(HEBREW);
  });

  it.each([
    ['he', false, 'הטסט של <bdi dir="auto">Noa Barak</bdi> נשמר.'],
    ['he', true, 'הטסט של <bdi dir="auto">Noa Barak</bdi> נשלח לאישור המאמן.'],
    ['en', false, 'The test for <bdi dir="auto">Noa Barak</bdi> was saved.'],
    ['en', true, 'The test for <bdi dir="auto">Noa Barak</bdi> was sent to the coach for approval.'],
  ] as const)('names whose test landed (%s, pending %s)', async (locale, pending, line) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ pending }) })));
    const c = openForm(locale, { athletes: PEOPLE.slice(0, 1) });
    fireEvent.change(c.querySelector('input[placeholder="6420"]')!, { target: { value: '6420' } });
    fireEvent.click(Array.from(c.querySelectorAll('button')).pop()!);
    await waitFor(() => expect(c.innerHTML).toContain(line));
  });

  it.each([['he', 'לא הצלחנו לשמור את הטסט'], ['en', "Couldn't save the test"]] as const)('says the save failed (%s)', async (locale, line) => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const c = openForm(locale, { athletes: PEOPLE.slice(0, 1) });
    fireEvent.change(c.querySelector('input[placeholder="6420"]')!, { target: { value: '6420' } });
    fireEvent.click(Array.from(c.querySelectorAll('button')).pop()!);
    await waitFor(() => expect(c.innerHTML).toContain(line));
  });
});

const entry = (id: string, name: string): DispatchRosterEntry => ({
  athleteId: id, name, hasGarmin: false, connection: 'none', planWorkouts: 0,
});
const week = (locale: Locale, roster: DispatchRosterEntry[]) =>
  show(locale, <PlansWeekStatusView roster={roster} report={null} weekStart="2026-12-13" onBuild={noop} />).textContent;

describe('PlansWeekStatus copy', () => {
  it('reads in both languages', () => {
    const two = [entry('a', 'Noa Barak'), entry('b', 'Yoav Cohen')];
    const heText = week('he', two);
    for (const s of ['השבוע של האקדמיה', '2 מתאמנים', 'תוכנית נשלחה והגיעה לשעון', 'נשלחה, לא הגיעה לשעון', 'עוד אין תוכנית', 'לבנות']) {
      expect(heText).toContain(s);
    }
    cleanup();
    const enText = week('en', two);
    for (const s of ["The academy's week", '2 trainees', 'Plan sent and on the watch', "Sent, didn't reach the watch", 'No plan yet', 'Build']) {
      expect(enText).toContain(s);
    }
    cleanup();
    expect(week('he', two.slice(0, 1))).toContain('מתאמן אחד');
  });

  it('the shared buttons have no Hebrew in English', () => {
    expect(markup('en', <><BuildButton onClick={noop} /><ResendButton athleteId="a" weekStart="2026-12-13" /></>)).not.toMatch(HEBREW);
  });

  it.each([
    ['he', { ok: true }, {}, 'נשלח'],
    ['en', { ok: true }, {}, 'Sent'],
    ['he', { ok: false }, { blame: 'reconnect' }, 'Garmin עדיין לא מחובר · שוב'],
    ['en', { ok: false }, { blame: 'reconnect' }, "Garmin still isn't connected · Retry"],
  ] as const)('a resend answers in %s (%o)', async (locale, res, body, line) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ...res, json: async () => body })));
    const c = show(locale, <ResendButton athleteId="a" weekStart="2026-12-13" />);
    fireEvent.click(c.querySelector('button')!);
    await waitFor(() => expect(c.textContent).toBe(line));
  });
});
