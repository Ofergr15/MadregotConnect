import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { STAGES } from '@/lib/academy/funnel';

const api = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: api.data }) }));

import { AcademyIntakeList } from '@/components/admin/AcademyIntakeList';

const NOW = new Date('2026-12-16T12:00:00Z');
const daysBack = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

const applicant = (id: string, days: number) => ({ id, name: `Runner ${id}`, email: `${id}@example.com`, createdAt: daysBack(days) });
const candidate = (id: string, days: number, over: object = {}) => ({
  id: `c-${id}`, athleteId: id, name: `Runner ${id}`, createdAt: daysBack(days), archivedAt: null, source: null, ...over,
});
const event = (id: string, stage: string, days: number) => ({ candidateId: `c-${id}`, stage, completedAt: daysBack(days) });

const APPLICANTS = [applicant('a', 0), applicant('b', 1), applicant('c', 9), applicant('d', 5)];

const html = (locale: 'he' | 'en') =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <AcademyIntakeList applicants={APPLICANTS} />
    </NextIntlClientProvider>,
  );

describe('AcademyIntakeList copy', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    api.data = {
      candidates: [
        candidate('a', 0, { invitedAt: daysBack(1) }),
        candidate('b', 1, { source: 'instagram' }),
        candidate('c', 9),
      ],
      events: [
        event('a', 'form', 0),
        event('b', 'form', 1), event('b', 'intro_call', 1),
        event('c', 'form', 9), event('c', 'intro_call', 9), event('c', 'characterization', 9),
      ],
    };
  });
  afterEach(() => vi.useRealTimers());

  it('reads in Hebrew exactly as it did before the strings moved', () => {
    const out = html('he');
    for (const text of [
      '>בתהליך האקדמיה (4)</h3>',
      'לא מחכים לאישור שלך, אלא לשלב הבא. הגישה לאפליקציה נפתחת מתוך האקדמיה, אחרי השיחות.',
      '>מילא טופס היום</p>', '>מילא טופס אתמול</p>', '>מילא טופס לפני 9 ימים</p>',
      '>נרשם דרך: טופס האקדמיה</p>',
      '>נרשם דרך: טופס האקדמיה · הזמנה אישית</p>',
      '>נרשם דרך: טופס האקדמיה · מאינסטגרם</p>',
      '>נרשם דרך: טופס האקדמיה · קישור לטופס</p>',
      '>לאקדמיה<', '>בתהליך האקדמיה</span>', '>ממתין לשיחת היכרות</span>',
      '>תקוע 9 ימים</span>', '>אחראי: מנהל</span>', '>אחראי: מאמן</span>', '>אחראי: המתאמן</span>',
    ]) expect(out).toContain(text);
  });

  it('reads in English with no Hebrew left', () => {
    const out = html('en');
    expect(out).not.toMatch(/[א-ת]/);
    for (const text of [
      '>In the academy process (4)</h3>', '>Filled in the form 9 days ago</p>',
      '>Signed up via: Academy form · From Instagram</p>', '>Waiting for intro call</span>',
      '>Stuck for 9 days</span>', '>Owner: Manager</span>',
    ]) expect(out).toContain(text);
  });

  it('names every stage with the words the academy board uses', () => {
    const waiting = Object.fromEntries(STAGES.map((s) => [s.key, s.waiting]));
    expect(he.academyIntake.waiting).toEqual(waiting);
    expect(Object.keys(en.academyIntake.waiting)).toEqual(Object.keys(waiting));
  });
});
