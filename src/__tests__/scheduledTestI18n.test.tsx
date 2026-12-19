// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { ScheduledTest } from '@/components/academy/ScheduledTest';
import { reminderPromise, type TestInvitation } from '@/lib/academy/testInvite';

const NOW = '2026-12-16T06:00:00.000Z'; // Wed 08:00 Israel

const BASE: TestInvitation = {
  id: 'inv-1',
  athleteId: 'a1',
  protocol: '30min',
  proposedSlots: ['2026-12-18T05:00:00.000Z', '2026-12-19T05:00:00.000Z'],
  status: 'proposed',
};

const CASES: Record<string, TestInvitation> = {
  awaiting: BASE,
  confirmed: { ...BASE, status: 'confirmed', confirmedSlot: '2026-12-18T05:00:00.000Z' },
  today: { ...BASE, status: 'confirmed', confirmedSlot: '2026-12-16T05:00:00.000Z' },
  overdue: { ...BASE, status: 'confirmed', confirmedSlot: '2026-12-14T05:00:00.000Z' },
  other: { ...BASE, status: 'other', requestedNote: 'shifts until the 20th' },
  expired: { ...BASE, proposedSlots: ['2026-12-10T05:00:00.000Z'] },
};

const show = (locale: 'he' | 'en', invitation: TestInvitation, extra: { watch?: boolean; coachName?: string | null } = {}) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <ScheduledTest
        invitation={invitation}
        now={NOW}
        watchConnected={extra.watch ?? true}
        coachName={extra.coachName ?? null}
        onConfirm={() => {}}
        onAskOther={() => {}}
      />
    </NextIntlClientProvider>,
  );

afterEach(() => cleanup());

describe('ScheduledTest copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.scheduledTest).sort()).toEqual(Object.keys(he.scheduledTest).sort());
  });

  it('shows the Hebrew screen unchanged while awaiting an answer', () => {
    const { container } = show('he', CASES.awaiting);
    const text = container.textContent ?? '';
    expect(text).toContain('טסט');
    expect(text).toContain('נקודת הפתיחה שלך באקדמיה');
    expect(text).toContain('איך מבצעים: ');
    expect(text).toContain('השעון שלך מחובר — האימון ייכנס לבד ואין מה למלא ידנית.');
    expect(text).toContain('הזמנים שהוצעו');
    expect(text).toContain('אישרתי — ');
    expect(text).toContain('אף אחד מהזמנים לא מסתדר?');
    expect(text).toContain('המאמן שלך מנתח את הטסט, קובע לך ספים וקצבים, משבץ אותך לדבוקה וכותב את התוכנית הראשונה. תקבל סיכום כתוב.');
  });

  it('names the coach by first name', () => {
    const { container } = show('he', CASES.awaiting, { coachName: 'Roi Cohen' });
    expect(container.textContent).toContain('Roi מנתח את הטסט');
  });

  it('says there is no watch', () => {
    const { container } = show('he', CASES.awaiting, { watch: false });
    expect(container.textContent).toContain('אין שעון מחובר, אז אחרי הטסט תצטרך להזין את המרחק והזמן כאן בעצמך.');
  });

  it('confirmed and today', () => {
    expect(show('he', CASES.confirmed).container.textContent).toContain('צריך לשנות את הזמן?');
    cleanup();
    const today = show('he', CASES.today).container.textContent ?? '';
    expect(today).toContain('הטסט שלך היום');
    expect(today).toContain('זכור: הקצב שאתה פותח בו קובע אם הטסט שווה משהו. אם תפתח מהר מדי תצטרך להאט, והמספר שיצא יהיה נמוך מהיכולת האמיתית שלך.');
  });

  it('overdue keeps the slot in an LTR bdi and reads as one sentence', () => {
    const { container } = show('he', CASES.overdue);
    const text = container.textContent ?? '';
    expect(text).toContain('הזמן שנקבע עבר');
    expect(text).toMatch(/הטסט נקבע ל.+ ולא נרשם\. אם ביצעת אותו, אפשר להזין את המרחק והזמן למטה\. אם לא יצא, בקש זמן חדש ונקבע מחדש — אין בעיה\./);
    expect(text).toContain('בקש זמן חדש');
    const note = [...container.querySelectorAll('p')].find((p) => p.textContent?.startsWith('הטסט נקבע ל'));
    expect(note?.querySelector('bdi')?.getAttribute('dir')).toBe('ltr');
  });

  it('other-requested quotes the note, expired offers new times', () => {
    const other = show('he', CASES.other).container.textContent ?? '';
    expect(other).toContain('ביקשת זמן אחר');
    expect(other).toContain('הבקשה שלך נשלחה למאמן והוא יציע זמנים חדשים. עד אז אין מה לעשות — הטסט לא נחשב כמשהו שפספסת. מה שכתבת: “shifts until the 20th”');
    cleanup();
    const expired = show('he', CASES.expired).container.textContent ?? '';
    expect(expired).toContain('הזמנים שהוצעו עברו');
    expect(expired).toContain('הזמנים שהוצעו לך כבר עברו. בקש זמנים חדשים ונקבע את הטסט מחדש.');
    expect(expired).toContain('בקש זמנים חדשים');
  });

  it('speaks English', () => {
    const { container } = show('en', CASES.overdue);
    const text = container.textContent ?? '';
    expect(text).toContain('Your starting point in the academy');
    expect(text).toContain('The scheduled time has passed');
    expect(text).toMatch(/The test was set for .+ and wasn't recorded\. If you ran it/);
    expect(text).toContain('Ask for a new time');
    expect(text).toContain('Your coach analyses the test');
  });

  it('names the slot in Israel time, for the chip and the confirm button', () => {
    const text = show('he', CASES.awaiting).container.textContent ?? '';
    expect(text).toContain('יום ו׳ · 07:00');
    expect(text).toContain('אישרתי — יום ו׳');
    cleanup();
    const english = show('en', CASES.awaiting).container.textContent ?? '';
    expect(english).toContain('Fri · 07:00');
    expect(english).toContain('Confirmed — Fri');
  });

  it('names the protocol and how to run it', () => {
    const timed = show('he', CASES.awaiting).container.textContent ?? '';
    expect(timed).toContain('טסט 30 דקות');
    // Going out too hard makes the test useless, and the trainee cannot see it happening.
    expect(timed).toContain('לא לפתוח חזק');
    cleanup();
    const track = show('he', { ...BASE, protocol: '2000m' }).container.textContent ?? '';
    expect(track).toContain('טסט 2000 מטר');
    expect(track).toContain('2000 מטר בכל הכוח');
    expect(track).not.toContain('30 דקות ריצה רצופה');
    cleanup();
    expect(show('he', { ...BASE, protocol: 'cooper' }).container.textContent).toContain('טסט cooper');
    cleanup();
    expect(show('en', { ...BASE, protocol: '2000m' }).container.textContent).toContain('2000 m test');
  });

  it('promises the two reminders with the dual, as the staff sheets word it', () => {
    expect(show('he', CASES.confirmed).container.textContent).toContain(reminderPromise());
    cleanup();
    expect(show('en', CASES.confirmed).container.textContent)
      .toContain("You'll get a reminder 12 hours before, and another if the test isn't done 2 days after.");
  });

  it('has no Hebrew left under en, in any state or protocol', () => {
    for (const invite of Object.values(CASES)) {
      for (const protocol of ['30min', '2000m', 'cooper']) {
        const { container } = show('en', { ...invite, protocol }, { watch: false });
        expect(container.textContent).not.toMatch(/[\u0590-\u05FF]/);
        cleanup();
      }
    }
  });
});
