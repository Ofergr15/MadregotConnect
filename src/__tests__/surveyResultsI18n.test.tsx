// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { SurveyResultsView, type SurveyResultsData } from '@/components/content/SurveyResults';
import { israelLocalToIso } from '@/lib/survey-reminders';

// SurveyResults moved off hardcoded Hebrew (issue #141). Hebrew must read exactly as before;
// English gets its own copy.

const at = (d: string, t: string) => israelLocalToIso(d, t)!;
const DATA: SurveyResultsData = {
  survey: { id: 'x', question: 'Q?', closesAt: at('2026-10-29', '20:00'), createdAt: at('2026-10-20', '18:00'), open: true, audience: 'all', pack: null, multi: false, anonymous: true, postId: 'p' },
  asked: 10, answered: 3,
  options: [
    { option: 'A', people: [{ id: '1', name: 'One' }, { id: '2', name: 'Two' }] },
    { option: 'B', people: [{ id: '3', name: 'Three' }] },
  ],
  waiting: [
    { pack: '1', people: [{ id: 'a', name: 'Eli', push: true }, { id: 'b', name: 'Chen', push: false }] },
    { pack: null, people: [{ id: 'c', name: 'Ori', push: true }] },
  ],
  push: { status: 'sent', sent: 22, at: null },
  reminders: [
    { id: 'r1', at: at('2026-10-22', '20:00'), state: 'sent', sent: 19, after: 4 },
    { id: 'r2', at: at('2026-10-28', '20:00'), state: 'scheduled', sent: 0, after: null },
    { id: 'r3', at: null, state: 'cancelled', sent: 0, after: null },
  ],
};

function show(locale: 'he' | 'en', data = DATA) {
  const { container } = render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <SurveyResultsView data={data} busy={null} note={null} confirmClose={false} onAskClose={() => {}} onRemind={() => {}} onClose={() => {}} onCopy={() => {}} />
    </NextIntlClientProvider>,
  );
  return (container.textContent ?? '').replace(/\s+/g, ' ');
}

afterEach(cleanup);

describe('SurveyResults i18n', () => {
  it('Hebrew renders the same copy as before', () => {
    const text = show('he');
    for (const s of [
      '‹ סקרים', 'סגירה',
      'כל המועדון · נסגר ה׳ 29.10 · 20:00 · התראה ל-22 · אנונימי — בלי שמות',
      'ענו', 'A · מוביל',
      'עוד לא ענו · 3', 'דבוקה 1 · 2', 'Chen · בלי התראות', 'בלי דבוקה · 1',
      'התזכורות של הסקר', 'ה׳ 22.10 · 20:00', 'ד׳ 28.10 · 20:00', 'נשלחה ל-19 · 4 ענו אחריה', 'כרגע תגיע ל-2', 'מתוזמנת', 'בוטלה',
      'תזכורת עכשיו ל-3 שלא ענו', '2 מהם מקבלים התראות · בנוסף למתוזמנות', 'שליחה',
      '1 בלי התראות — אפשר להעתיק את השמות לוואטסאפ של הקבוצה.', 'העתקת השמות', 'הפרסום בפיד ‹',
    ]) expect(text).toContain(s);
  });

  it('Hebrew audience and state variants', () => {
    expect(show('he', { ...DATA, survey: { ...DATA.survey, audience: 'group', pack: null, open: false, anonymous: false } })).toContain('דבוקה · נסגר');
    cleanup();
    expect(show('he', { ...DATA, survey: { ...DATA.survey, audience: 'academy', closesAt: null }, push: { status: 'scheduled', sent: 0, at: null } })).toContain('האקדמיה · פתוח · ההתראה עוד לא יצאה');
    cleanup();
    expect(show('he', { ...DATA, waiting: [] })).toContain('כולם ענו 🎉');
  });

  it('English has no Hebrew left from this component', () => {
    const text = show('en');
    expect(text).toContain('The whole club · Closes Thu 29.10 · 20:00 · notified 22 · Anonymous — no names');
    expect(text).toContain('Not answered yet · 3');
    expect(text).toContain('Sent to 19 · 4 answered after it');
    expect(text).not.toMatch(/[\u0590-\u05FF]/);
  });
});
