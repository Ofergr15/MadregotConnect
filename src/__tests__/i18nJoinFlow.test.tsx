// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { JoinFlow } from '@/components/join/JoinFlow';

/**
 * The join flow (components/join/JoinFlow) moved to next-intl under `join.flow`.
 * Hebrew renders exactly as the hardcoded copy did, including the bidi-isolated
 * numbers; English carries no Hebrew on any step.
 */

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));

const HEBREW = /[֐-׿]/;
const GROUPS = [
  { id: 'g1', name: 'Sub 2:50', index: 0 },
  { id: 'g2', name: 'Sub 3:10', index: 1 },
  { id: 'g3', name: 'Sub 3:30', index: 2 },
];

beforeEach(() => {
  // Each test is a tab of its own: the form keeps what was typed in one.
  sessionStorage.clear();
  window.history.replaceState(null, '');
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve({
    json: () => Promise.resolve(String(url).includes('/api/public/groups') ? { groups: GROUPS } : { features: {} }),
  })));
  vi.stubGlobal('scrollTo', () => {});
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

type Locale = 'he' | 'en';
async function mount(locale: Locale, initialPath?: 'club' | 'academy') {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <JoinFlow initialPath={initialPath} />
      </NextIntlClientProvider>,
    );
  });
  return view;
}
const text = () => document.body.textContent ?? '';
const clickText = async (label: string) => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.includes(label));
  if (!b) throw new Error(`no button "${label}"`);
  await act(async () => { fireEvent.click(b); });
};
const type = async (input: Element, value: string) => { await act(async () => { fireEvent.change(input, { target: { value } }); }); };

/** Details → marathon → pack, filled the same way in either locale. */
async function walkToPack(locale: Locale, time: string) {
  const cont = locale === 'he' ? 'המשך' : 'Continue';
  await mount(locale, 'club');
  const inputs = document.querySelectorAll('input');
  await type(inputs[0], 'Dana');
  await type(inputs[1], 'Levi');
  await type(inputs[2], 'dana@example.com');
  await clickText(cont);
  await type(document.querySelector('input')!, time);
  await clickText(cont);
}

describe('JoinFlow i18n', () => {
  it('path step renders the original Hebrew copy', async () => {
    await mount('he');
    const t = text();
    expect(t).toContain('מצטרפים למדרגות 👋');
    expect(t).toContain('מה מתאים לך? אפשר לשנות גם אחר כך');
    expect(t).toContain('המועדון');
    expect(t).toContain('אימוני קבוצה בשלישי ושישי בבוקר');
    expect(t).toContain('עוד מתלבטים?');
  });

  it('details step: track line, English-name note with isolated brands, validation', async () => {
    await mount('he', 'club');
    const t = text();
    expect(t).toContain('המסלול: 🏃 המועדון · שינוי');
    expect(t).toContain('שם פרטי (באנגלית)');
    expect(t).toContain('באנגלית, כדי שנזהה אותך ב־Strava וב־Garmin');
    expect([...document.querySelectorAll('bdi')].map((b) => b.textContent)).toEqual(expect.arrayContaining(['Strava', 'Garmin']));
    expect(t).toContain('חברים במועדון');
    await clickText('המשך');
    expect(document.querySelector('[role=alert]')?.textContent).toBe('שם פרטי ושם משפחה');
  });

  it('pack step: recommendation sentence, pack cards and the academy card in Hebrew', async () => {
    await walkToPack('he', '2:41:20');
    const t = text();
    expect(t).toContain('באיזו דבוקה?');
    expect(t).toContain('המייל שלך: dana@example.com · שינוי');
    expect(t).toContain('לפי 2:41:20 במרתון — דבוקה 1 מתאימה לך');
    expect(t).toContain('דבוקה 1 · מומלץ');
    expect(t).toContain('מרתון מתחת ל־2:50');
    expect(t).toContain('לק״מ');
    expect(t).toContain('קמ״ש');
    expect(t).toContain('האקדמיה בנויה בשבילך');
    expect(t).toContain('עבור למסלול האקדמיה ‹');
    expect(t).toContain('מעניין אותי לשמוע גם על האקדמיה');
  });

  it('a time slower than every pack recommends the academy', async () => {
    await walkToPack('he', '4:10:00');
    expect(text()).toContain('לפי 4:10:00 במרתון — האקדמיה מתאימה לך יותר');
  });

  it('fallback step names the distances in Hebrew', async () => {
    await mount('he', 'club');
    const inputs = document.querySelectorAll('input');
    await type(inputs[0], 'Dana'); await type(inputs[1], 'Levi'); await type(inputs[2], 'dana@example.com');
    await clickText('המשך');
    await clickText('עוד לא רצתי מרתון');
    const t = text();
    expect(t).toContain('ומה הזמן הכי טוב שלך?');
    expect(t).toContain('חצי מרתון');
    expect(t).toContain('אם אין חצי מרתון');
    expect(document.querySelector('input')?.getAttribute('aria-label')).toBe('זמן בחצי מרתון');
  });

  it('English carries no Hebrew on the path, details and pack steps', async () => {
    await mount('en');
    expect(text()).toContain('Joining Madregot 👋');
    expect(text()).not.toMatch(HEBREW);
    cleanup();
    sessionStorage.clear();
    window.history.replaceState(null, '');
    await mount('en', 'club');
    expect(text()).toContain('Track: 🏃 The club · Change');
    expect(text()).not.toMatch(HEBREW);
    cleanup();
    sessionStorage.clear();
    window.history.replaceState(null, '');
    await walkToPack('en', '2:41:20');
    expect(text()).toContain('Based on 2:41:20 (Marathon) — Pack 1 suits you');
    expect(text()).not.toMatch(HEBREW);
  });
});
