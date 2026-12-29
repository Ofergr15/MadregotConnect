import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

// The board's rows, as /api/academy/candidates would answer them.
const API = {
  candidates: [
    // Matched by id; ten days with no event, so stuck on the trainee's first step.
    { id: 'c1', name: 'Dana Levi', athleteId: 'a1', source: 'instagram', createdAt: ago(10 * DAY + 3_600_000) },
    // Matched by email; personally invited, filled the form, waiting on the manager's call.
    { id: 'c2', name: 'Noa Cohen', email: 'NOA@x.io', invitedAt: ago(2 * DAY), createdAt: ago(DAY + 3_600_000) },
    // Came through the plain form link.
    { id: 'c4', name: 'Yael Bar', athleteId: 'a4', createdAt: ago(3 * DAY + 3_600_000) },
  ],
  events: [{ candidateId: 'c2', stage: 'form', occurredAt: ago(60_000) }],
};

vi.mock('@/lib/api', () => ({ useApi: () => ({ data: API }) }));

const { AcademyIntakeList } = await import('@/components/admin/AcademyIntakeList');

const APPLICANTS = [
  { id: 'a1', name: 'Dana Levi', email: 'dana@x.io' },
  { id: 'a2', name: 'Noa Cohen', email: 'noa@x.io' },
  { id: 'a3', name: 'Tom Ra', email: 'tom@x.io', createdAt: new Date().toISOString() },
  { id: 'a4', name: 'Yael Bar', email: 'yael@x.io' },
];

const html = (locale: 'he' | 'en') => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
    <AcademyIntakeList applicants={APPLICANTS} />
  </NextIntlClientProvider>,
);

describe('AcademyIntakeList copy', () => {
  it('reads in Hebrew exactly as it did before', () => {
    const out = html('he');
    for (const s of [
      'בתהליך האקדמיה (4)',
      'לא מחכים לאישור שלך, אלא לשלב הבא. הגישה לאפליקציה נפתחת מתוך האקדמיה, אחרי השיחות.',
      'מילא טופס היום', 'מילא טופס אתמול', 'מילא טופס לפני 3 ימים', 'מילא טופס לפני 10 ימים',
      'הרשמה דרך: טופס האקדמיה · מאינסטגרם', 'הרשמה דרך: טופס האקדמיה · הזמנה אישית',
      'הרשמה דרך: טופס האקדמיה · קישור לטופס', 'הרשמה דרך: טופס האקדמיה<',
      '>בתהליך האקדמיה<', 'אחראי: המתאמן', 'אחראי: מנהל', '>לאקדמיה<',
    ]) {
      expect(out).toContain(s);
    }
    expect(out).toMatch(/תקוע \d+ ימים/);
  });

  it('reads in English, with only the funnel library’s stage names left in Hebrew', () => {
    const out = html('en');
    for (const s of [
      'In the academy intake (4)', 'App access opens from the academy',
      'Filled the form today', 'Filled the form yesterday', 'Filled the form 3 days ago',
      'Signed up via: Academy form · from Instagram', 'Signed up via: Academy form · personal invite',
      'Signed up via: Academy form · form link', 'Signed up via: Academy form<',
      '>In the academy intake<', 'Owner: The trainee', 'Owner: Manager', 'To the academy',
    ]) {
      expect(out).toContain(s);
    }
    expect(out).toMatch(/Stuck \d+ days/);
    // STAGES[].waiting comes from lib/academy/funnel and is out of this file's scope.
    const stageNames = /ממתין ל[^<]*/g;
    expect(out.replace(stageNames, '')).not.toMatch(/[֐-׿]/);
  });

  it('every key the component names exists in both files, and nothing else', () => {
    const src = readFileSync(join(__dirname, '..', 'components/admin/AcademyIntakeList.tsx'), 'utf8');
    const keys = new Set([
      ...[...src.matchAll(/\bt\('(\w+)'/g)].map(m => m[1]),
      // Built through the OWNER_KEY lookup table rather than a literal t('…') call.
      ...[...src.matchAll(/'(owner\w+)'/g)].map(m => m[1]),
    ]);
    const sorted = (o: object) => Object.keys(o).sort();
    expect([...keys].sort()).toEqual(sorted(he.academyIntakeList));
    expect([...keys].sort()).toEqual(sorted(en.academyIntakeList));
  });

  it('keeps the namespace in alphabetical order', () => {
    for (const ns of [he.academyIntakeList, en.academyIntakeList]) {
      expect(Object.keys(ns)).toEqual(Object.keys(ns).sort());
    }
  });
});
