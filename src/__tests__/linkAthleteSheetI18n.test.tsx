// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

// A plain stand-in so the title the sheet is handed is visible in the DOM.
vi.mock('@/components/ui', () => ({
  SaveFailed: () => null,
  Sheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) => (open ? <div><h2>{title}</h2>{children}</div> : null),
}));

import { LinkAthleteSheet } from '@/components/academy/LinkAthleteSheet';

type Locale = 'he' | 'en';
type Props = React.ComponentProps<typeof LinkAthleteSheet>;
const html = () => document.body.innerHTML;
const text = () => document.body.textContent ?? '';
const HEBREW = /[א-ת]/;
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(label))!;

const candidate = { id: 'c1', name: 'Noa', email: 'noa@example.com' };
const athletes = [
  { id: 'a1', name: 'Noa Levi', email: 'noa@example.com' },
  { id: 'a2', name: 'Dana Cohen', email: null },
];

async function mount(locale: Locale, over: Partial<Props> = {}) {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <LinkAthleteSheet open onOpenChange={() => {}} candidate={candidate} athletes={athletes} onLink={() => {}} {...over} />
      </NextIntlClientProvider>,
    );
  });
}

async function search(q: string) {
  await act(async () => { fireEvent.change(document.querySelector('input')!, { target: { value: q } }); });
}

describe('LinkAthleteSheet copy', () => {
  afterEach(cleanup);

  it('reads the suggestion list, search and confirm bar in Hebrew as before', async () => {
    await mount('he');
    for (const s of [
      '<h2>חיבור לחשבון · Noa</h2>',
      'ההצעות למטה לפי אימייל, טלפון, שם (גם בין עברית לאנגלית) ותאריך הרשמה. תמיד רק הצעה.',
      '>התאמה<',
      'או חיפוש בשם או באימייל',
    ]) expect(html()).toContain(s);

    await search('Dana');
    expect(html()).toContain('אין אימייל');
    await search('zzz');
    expect(html()).toContain('אין ספורטאי בשם הזה');

    await act(async () => { fireEvent.click(button('Noa Levi')); });
    expect(text()).toContain('לחבר את Noa לחשבון Noa Levi?');
    expect(html()).toContain('<span class="font-bold">Noa</span>');
    expect(html()).toContain('<bdi dir="ltr" class="font-bold">Noa Levi</bdi>');
    for (const s of [
      'התשובות מהטופס עוברות לחשבון שלו',
      'האפליקציה שלו לא משתנה: לשונית האקדמיה נפתחת לו רק ב"קבלה"',
      '>חיבור<',
      'ביטול',
    ]) expect(text().includes(s) || html().includes(s)).toBe(true);
    expect(text()).not.toContain('החשבון החדש שנפתח מהטופס יימחק');
  });

  it('a refused link says why, beside the button that was pressed', async () => {
    await mount('he', { problem: 'החשבון הזה הוסר מהמועדון.' });
    await act(async () => { fireEvent.click(button('Noa Levi')); });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('החשבון הזה הוסר מהמועדון.');
  });

  it('reads the form-made account, the taken row and the busy labels in Hebrew', async () => {
    await mount('he', {
      candidate: { ...candidate, athleteId: 'f1' },
      linkedAthlete: { id: 'f1', name: 'Noa', onboardingStatus: 'academy_pending' },
      takenBy: { a1: 'c2' },
    });
    expect(text()).toContain('כרגע: חשבון חדש שנפתח מהטופס');
    expect(text()).toContain('אם הוא כבר רץ אצלנו, בחרו את החשבון שלו. הטופס, השלבים וההערות יעברו אליו.');
    expect(text()).toContain('מחובר למועמד אחר');
  });

  it('reads the pinned account, unlink and the load failure in Hebrew', async () => {
    await mount('he', { linkedAthlete: { id: 'a1', name: 'Noa Levi', email: 'noa@example.com' }, onUnlink: () => {}, busy: true });
    expect(text()).toContain('מכאן הטסט, הרמה והתוכנית נקראים מהחשבון הזה. כל השלבים שכבר בוצעו נשארים על הכרטיס.');
    expect(text()).toContain('מבטל…');
    cleanup();
    await mount('he', { loadFailed: true });
    expect(text()).toContain('רשימת הספורטאים לא נטענה. נסו לסגור ולפתוח שוב.');
    cleanup();
    await mount('he', { athletes: [] });
    expect(text()).toContain('חיפוש בשם או באימייל');
    expect(text()).toContain('אין הצעה אוטומטית. אם עוד לא הייתה הרשמה לאפליקציה — אין למה לחבר, וזה שלב 4 במשפך.');
  });

  it('has no Hebrew of its own left in English', async () => {
    // Hebrew-free inputs, and no suggestion rows: a suggestion's reason line comes from
    // lib/academy/link.ts, which is not part of this component's copy.
    await mount('en', { candidate: { id: 'c1', name: 'Yael' }, athletes: [athletes[1]] });
    expect(text()).toContain('Link to an account · Yael');
    expect(text()).toContain('No automatic suggestion.');
    await search('Dana');
    expect(text()).toContain('No email');
    await act(async () => { fireEvent.click(button('Dana Cohen')); });
    expect(text()).toContain('Link Yael to the account Dana Cohen?');
    expect(text()).toContain('Their app does not change: the academy tab opens for them only on "Accept"');
    expect(text()).not.toMatch(HEBREW);
  });
});
