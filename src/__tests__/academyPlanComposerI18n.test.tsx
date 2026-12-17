import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const api = vi.hoisted(() => ({ value: {} as { data?: unknown } }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), useApi: () => api.value }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/dashboard',
  useSearchParams: () => new URLSearchParams(),
}));

import { AcademyPlanComposer } from '@/components/AcademyPlanComposer';
import { CoachPulse } from '@/components/CoachPulse';
import { PersonalRecords } from '@/components/PersonalRecords';
import { ZONE_LABEL } from '@/components/academy/libraryText';

const HEBREW = /[א-ת]/;

function html(locale: 'he' | 'en', node: ReactElement) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      {node}
    </NextIntlClientProvider>,
  );
}
const text = (markup: string) => markup.replace(/<[^>]+>/g, '');

describe('AcademyPlanComposer copy', () => {
  const board = <AcademyPlanComposer athletes={[{ id: 'a1', name: 'Rut Levi' }]} initialAthleteId="a1" />;

  it('reads in Hebrew exactly as it did before the strings moved', () => {
    const out = html('he', board);
    for (const s of ['אל מי שולחים', '(אין גרמין)', 'aria-label="שבוע קודם"', 'א׳', 'ש׳', 'מנוחה / אין אימון', 'בנייה', 'בחירה', 'שליחה אל Rut']) {
      expect(out).toContain(s);
    }
    expect(text(out)).toContain('0 אימונים · מתאמן אחד');
    expect(text(out)).toContain('ל־Rut Levi אין גרמין מחובר — התוכנית תישמר באפליקציה, אך לא תישלח לשעון.');
  });

  it('reads in English with no Hebrew left, board and empty state', () => {
    const out = html('en', board);
    expect(out).toContain('Send to Rut');
    expect(text(out)).toContain('0 workouts · 1 trainee');
    expect(out).not.toMatch(HEBREW);
    expect(html('en', <AcademyPlanComposer athletes={[]} />)).not.toMatch(HEBREW);
  });

  it('keeps the counts, units and default name as they were', () => {
    const t = createTranslator({ locale: 'he', messages: he, namespace: 'academyPlanComposer' });
    expect(t('workoutsCount', { count: 1 })).toBe('אימון אחד');
    expect(t('workoutsCount', { count: 3 })).toBe('3 אימונים');
    expect(t('km', { km: '6.0' })).toBe('6.0 ק"מ');
    expect(t('minutes', { minutes: 20 })).toBe("20 דק'");
    expect(t('ofThreshold', { percent: 102 })).toBe('102% מהסף');
    expect(t('defaultWorkoutName', { day: t('dayFull6') })).toBe('אימון שבת');
  });

  it('keeps the volume sentence word for word', () => {
    const t = createTranslator({ locale: 'he', messages: he, namespace: 'academyPlanComposer' });
    const out = t.markup('volumeJump', { planned: t('atLeast', { km: 42 }), percent: 40, current: 30, num: (c) => `[${c}]` });
    expect(out).toBe('השבוע הזה הוא [לפחות 42] ק״מ, [40%] יותר מ[30] ק״מ שאמר שהוא רץ היום.');
  });

  it('names an effort with the same words the book uses', () => {
    const copy = he.academyPlanComposer as Record<string, string>;
    for (const [zone, label] of Object.entries(ZONE_LABEL)) expect(copy[`zone_${zone}`]).toBe(label);
  });
});

describe('CoachPulse copy', () => {
  beforeEach(() => {
    const who = { avatarUrl: null, squad: null, squadColor: null, when: '2026-12-10' };
    api.value = {
      data: {
        attention: [
          { ...who, athleteId: 'a', name: 'Dan', reasons: ['pain'], painTimes: 2, painDetail: 'x' },
          { ...who, athleteId: 'b', name: 'Gil', reasons: ['pain'], painTimes: 1, painDetail: null },
          { ...who, athleteId: 'c', name: 'Noa', reasons: ['wants'], painTimes: 0, painDetail: null },
          { ...who, athleteId: 'd', name: 'Tal', reasons: ['hard'], painTimes: 0, painDetail: null },
        ],
        celebrate: [{ ...who, athleteId: 'e', name: 'Ron', kind: 'pr', label: '5K', seconds: 1200 }],
      },
    };
  });

  it('reads in Hebrew as before', () => {
    const out = text(html('he', <CoachPulse />));
    for (const s of ['דופק המאמן', '14 ימים', 'דורש תשומת לב', 'כאב ×2 · x', 'בקשת משוב', 'אימון קשה מאוד', 'לחגוג 🎉', 'שיא חדש · 5K']) {
      expect(out).toContain(s);
    }
  });

  it('reads in English with no Hebrew left', () => {
    const out = html('en', <CoachPulse />);
    expect(text(out)).toContain('Pain ×2 · x');
    expect(out).not.toMatch(HEBREW);
  });
});

describe('PersonalRecords copy', () => {
  beforeEach(() => {
    api.value = {
      data: {
        distanceBests: [
          { key: 'hm', label: '21.1K', meters: 21097, seconds: 5000, date: '2026-12-05T22:30:00Z', activityName: null, sourceMeters: 21500 },
          { key: '5k', label: '5K', meters: 5000, seconds: 1200, date: null, activityName: null, fromSegment: true },
        ],
        longestRun: { meters: 32100, km: 32.1, date: null, activityName: null },
        bestMonth: { year: 2026, month: 10, km: 1234.5 },
      },
    };
  });

  it('reads in Hebrew as before, with the numbers still isolated', () => {
    const out = html('he', <PersonalRecords athleteId="a" />);
    expect(out).toMatch(/לפי המדידה בשעון: <bdi dir="ltr">21\.50<\/bdi> ק״מ ב-<bdi dir="ltr">[\d:]+<\/bdi>/);
    for (const s of ['שיאים אישיים', 'הקטע המהיר ביותר בתוך ריצה ארוכה יותר', '32.1 ק״מ', 'נובמבר 2026', '1234.5 ק״מ', '5 בדצמ']) {
      expect(text(out)).toContain(s);
    }
  });

  it('reads in English with no Hebrew left', () => {
    const out = html('en', <PersonalRecords athleteId="a" />);
    expect(text(out)).toContain('November 2026');
    expect(text(out)).toContain('5 Dec 26');
    expect(out).not.toMatch(HEBREW);
  });
});
