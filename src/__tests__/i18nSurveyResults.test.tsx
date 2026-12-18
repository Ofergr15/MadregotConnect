// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

import { SurveyResultsView, type SurveyResultsData } from '@/components/content/SurveyResults';

/** The staff poll-results screen reads its copy from messages/{he,en}.json under `surveyResults`. */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = (he as unknown as Record<string, Ns>).surveyResults;
const EN = (en as unknown as Record<string, Ns>).surveyResults;

// Synthetic poll and people only.
const DATA: SurveyResultsData = {
  survey: { id: 's1', question: 'Test question', closesAt: '2026-11-18T18:00:00Z', createdAt: '2026-11-10T08:00:00Z', open: true, audience: 'group', pack: '2', multi: false, anonymous: true, postId: 'p1' },
  asked: 4,
  answered: 2,
  options: [{ option: 'Yes', count: 2, people: [] }, { option: 'No', count: 0, people: [] }],
  waiting: [{ pack: '2', people: [{ id: 'a', name: 'Test One', push: true }, { id: 'b', name: 'Test Two', push: false }] }],
  push: { status: 'sent', sent: 3, at: null },
  reminders: [{ id: 'r1', at: '2026-11-17T18:00:00Z', state: 'sent', sent: 2, after: 1 }],
};

function mount(locale: 'he' | 'en') {
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <SurveyResultsView data={DATA} busy={null} note={null} confirmClose={false} onAskClose={() => {}} onRemind={() => {}} onClose={() => {}} onCopy={() => {}} />
    </NextIntlClientProvider>,
  );
  return document.body.textContent ?? '';
}
afterEach(cleanup);

describe('surveyResults copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(HE).sort());
  });

  it('renders the Hebrew as before', () => {
    const s = mount('he');
    for (const w of ['‹ סקרים', 'דבוקה 2', 'נסגר ד׳ 18.11 · 20:00', 'התראה ל-3', 'אנונימי — בלי שמות', 'מוביל', 'עוד לא ענו · 2', 'נשלחה ל-2 · 1 ענו אחריה', 'תזכורת עכשיו ל-2 שלא ענו', '1 מהם מקבלים התראות', 'העתקת השמות', 'הפרסום בפיד ‹']) {
      expect(s).toContain(w);
    }
  });

  it('renders the English copy with no Hebrew left', () => {
    const s = mount('en');
    for (const w of ['‹ Surveys', 'Pack 2', 'Closes Wed 18.11 · 20:00', 'Notified 3', 'Anonymous — no names', 'Leading', 'Not answered yet · 2', 'Sent to 2 · 1 answered after it', 'Remind the 2 who haven', 'Copy the names']) {
      expect(s).toContain(w);
    }
    expect(s).not.toMatch(HEBREW);
  });
});
