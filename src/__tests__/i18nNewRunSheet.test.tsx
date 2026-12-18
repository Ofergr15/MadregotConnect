// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/**
 * The new-run sheet (components/run-together/NewRunSheet) moved to next-intl under
 * `newRunSheet`. Hebrew renders exactly as the hardcoded copy did; English carries no Hebrew
 * of its own. The run kinds and day names come from lib/runs/meetups and the preview card from
 * ./parts, which are still Hebrew-only, so both are stubbed here.
 */

vi.mock('@/lib/api', () => ({ apiHeaders: async () => ({}) }));
vi.mock('@/lib/leaflet', () => ({ loadLeaflet: () => new Promise(() => {}) }));
vi.mock('@/components/run-together/parts', () => ({
  RunCard: ({ m }: { m: { location: string } }) => <div data-testid="preview">{m.location}</div>,
  packHex: () => '#000',
}));
vi.mock('@/lib/runs/meetups', async (original) => ({
  ...(await original<typeof import('@/lib/runs/meetups')>()),
  KIND_LABEL: { easy: 'K1', long: 'K2', quality: 'K3', recovery: 'K4' },
  dayHeading: () => ({ title: 'D', sub: 'D' }),
}));

import { NewRunSheet } from '@/components/run-together/NewRunSheet';

const HEBREW = /[֐-׿]/;
const SPOT = { name: 'Gordon', lat: 32.08, lng: 34.77 };
const getCurrentPosition = vi.fn();

async function mount(locale: 'he' | 'en', { pack = 2 as number | null, spots = [SPOT] } = {}) {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <NewRunSheet open onClose={() => {}} onPosted={() => {}} spots={spots} today="2026-12-18"
          me={{ id: 'a', name: 'Dana', avatarUrl: null, pack }} myPace="5:10" />
      </NextIntlClientProvider>,
    );
  });
}

const text = () => document.body.textContent ?? '';

/** Every aria-label and placeholder on the sheet. */
const attributes = () => [...document.body.querySelectorAll('[aria-label], [placeholder]')]
  .flatMap((el) => [el.getAttribute('aria-label'), el.getAttribute('placeholder')])
  .filter((v): v is string => v !== null);

async function click(label: string) {
  const btn = [...document.body.querySelectorAll('button')].find((b) => b.textContent === label);
  if (!btn) throw new Error(`no button ${label}`);
  await act(async () => { fireEvent.click(btn); });
}

const alertText = () => document.body.querySelector('[role="alert"]')?.textContent;

function failWith(field?: string) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ field }), { status: 400 })));
}

beforeEach(() => {
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('NewRunSheet i18n', () => {
  it('renders the original Hebrew', async () => {
    await mount('he');
    for (const s of [
      'ריצה חדשה', 'פרסום', 'כך יראו את זה', 'איזו ריצה', 'מתי', 'שעה אחרת…', 'איפה נפגשים', 'איפה שאני',
      'מרחק', '10 ק״מ', 'קצב', 'הקצב הרגיל שלך', 'משהו להוסיף? (לא חובה)', 'מי יקבל התראה',
      'דבוקה 2', 'מי שרץ בקצב שלך', 'כל המועדון', 'כולם יראו בלוח בכל מקרה',
    ]) expect(text()).toContain(s);
    await click('שעה אחרת…');
    await click('איפה שאני');
    expect(text()).toContain('מאתר…');
    expect(attributes()).toEqual(expect.arrayContaining([
      'ריצה חדשה', 'סגירה', 'שעה', 'שם המקום', 'שם המקום — למשל ״הכניסה לפארק, ליד החניה״',
      'הערה', '״קצב נוח, מים בחצי״', 'מרחק +', 'קצב −',
    ]));
  });

  it('renders the Hebrew states with no pack and no place', async () => {
    await mount('he', { pack: null, spots: [] });
    expect(text()).toContain('הדבוקה שלי');
    expect(document.body.querySelector('[data-testid="preview"]')?.textContent).toBe('איפה?');
    await click('פרסום');
    expect(alertText()).toBe('איפה נפגשים? בחרו מקום או סמנו על המפה');
  });

  it.each([
    ['date', 'התאריך לא תקין'],
    ['startTime', 'השעה לא תקינה'],
    ['plannedPace', 'הקצב לא תקין'],
    [undefined, 'לא הצלחנו לפרסם'],
  ])('shows the Hebrew error for a refused %s', async (field, message) => {
    failWith(field);
    await mount('he');
    await click('פרסום');
    expect(alertText()).toBe(message);
  });

  it('shows the Hebrew publishing state', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    await mount('he');
    await click('פרסום');
    expect(text()).toContain('מפרסם…');
  });

  it('renders English with no Hebrew', async () => {
    failWith('date');
    await mount('en');
    for (const s of ['New run', '10 km', 'Pack 2', 'Who gets a notification']) expect(text()).toContain(s);
    await click('Another time…');
    await click('Post');
    expect(alertText()).toBe("That date isn't valid");
    expect(text()).not.toMatch(HEBREW);
    expect(attributes().join(' ')).not.toMatch(HEBREW);
  });
});
