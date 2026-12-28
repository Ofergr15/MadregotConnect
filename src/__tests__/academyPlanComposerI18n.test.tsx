import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { AcademyPlanComposer } from '@/components/AcademyPlanComposer';

const html = (locale: 'he' | 'en', node: React.ReactNode) => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>,
);

// English names, so that any Hebrew left in the English render is our copy.
const noa = { id: 'a1', name: 'Noa Levi', hasGarmin: false, band: null, paceOffsetSec: null };
const dan = { id: 'a2', name: 'Dan Cohen', hasGarmin: true, band: null, paceOffsetSec: null };

describe('AcademyPlanComposer copy', () => {
  it('the empty roster, in both languages', () => {
    expect(html('he', <AcademyPlanComposer athletes={[]} />)).toContain('עדיין אין מתאמנים באקדמיה');
    const enOut = html('en', <AcademyPlanComposer athletes={[]} />);
    expect(enOut).toContain('No academy trainees yet');
    expect(enOut).not.toMatch(/[֐-׿]/);
  });

  it('the board, in Hebrew exactly as it read before', () => {
    const out = html('he', <AcademyPlanComposer athletes={[noa]} initialAthleteId="a1" />);
    for (const s of [
      '>אל מי שולחים<', '>(אין גרמין)<', '>שינוי<', '>שבוע<', 'aria-label="השבוע הקודם"', 'aria-label="השבוע הבא"',
      '>א׳<', '>ש׳<', '>מנוחה / אין אימון<', '> בנייה', '> בחירה',
      'ל־Noa Levi אין גרמין מחובר — התוכנית תישמר באפליקציה, אך לא תישלח לשעון.',
      '0 אימונים · מתאמן אחד', 'שליחה אל Noa',
    ]) {
      expect(out).toContain(s);
    }
  });

  it('opens on the week that "what is missing" names: next week from Saturday 20:00 in Israel', () => {
    try {
      const at = (iso: string) => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(iso) }); return html('en', <AcademyPlanComposer athletes={[noa]} initialAthleteId="a1" />); };
      expect(at('2026-12-26T18:00:00Z')).not.toBe(at('2026-12-26T17:59:00Z'));
      expect(at('2026-12-26T18:00:00Z')).toBe(at('2026-12-27T08:00:00Z'));
    } finally { vi.useRealTimers(); }
  });

  it('the board, in English with no Hebrew left', () => {
    const out = html('en', <AcademyPlanComposer athletes={[noa, dan]} initialAthleteId="a1" />);
    for (const s of ['>Send to<', '>(no Garmin)<', '>Sun<', '>Rest / no workout<', '> Build', '> Choose', '0 workouts · one trainee', 'Send to Noa']) {
      expect(out).toContain(s);
    }
    expect(out).not.toMatch(/[֐-׿]/);
  });

  it('every key the component names exists in both files, and nothing else', () => {
    const src = readFileSync(join(__dirname, '..', 'components/AcademyPlanComposer.tsx'), 'utf8');
    const keys = new Set([...src.matchAll(/\bt(?:\.rich|\.raw)?\('(\w+)'/g)].map(m => m[1]));
    const sorted = (o: object) => Object.keys(o).sort();
    expect([...keys].sort()).toEqual(sorted(he.academyPlanComposer));
    expect([...keys].sort()).toEqual(sorted(en.academyPlanComposer));
  });

  it('keeps the namespace in alphabetical order', () => {
    for (const ns of [he.academyPlanComposer, en.academyPlanComposer]) {
      expect(Object.keys(ns)).toEqual(Object.keys(ns).sort());
    }
  });
});
