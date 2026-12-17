import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { IntakeAnswers, IntakeTags } from '@/components/AcademyRegistrations';
import { HEALTHY_ANSWER, OTHER_ANSWER } from '@/lib/academy/intake-display';

const html = (locale: 'he' | 'en', node: React.ReactNode) => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>,
);

// The answers are in English so that any Hebrew left in the English render is our copy.
const intake = {
  birthDate: '1990-03-12', weight: '58.5', height: '165', city: 'Tel Aviv',
  runningHistory: 'Three runs a week', medicalHistory: 'Old injury', medicalDetails: 'Shin splints',
  hearAbout: 'Friends', shirtSize: 'S', age: '36', strava: 'noa',
};

describe('AcademyRegistrations copy', () => {
  it('the grouped answers, in both languages', () => {
    const node = <IntakeAnswers intake={intake} phone="052-555-1234" email="noa@example.com" />;
    const heOut = html('he', node);
    for (const s of ['>הריצה<', '>רקע בשנה האחרונה<', '>גובה · משקל<', '>תאריך לידה<', '>מקום מגורים<', '>מקור ההגעה<', '>חולצה<', '>נייד<', '>אימייל<', '>עוד<', '>גיל<', '>סטראבה<', '>ללא תשובה<', '>הישגים<']) {
      expect(heOut).toContain(s);
    }
    expect(heOut).toContain('<bdi dir="ltr">165</bdi> ס״מ');
    expect(heOut).toContain('<bdi dir="ltr">58.5</bdi> ק״ג');

    const enOut = html('en', node);
    for (const s of ['>Running<', '>Height · weight<', '<bdi dir="ltr">165</bdi> cm', '>Kit sizes<', '>Not answered<', '>Achievements<']) {
      expect(enOut).toContain(s);
    }
    expect(enOut).not.toMatch(/[֐-׿]/);
  });

  it('still compares the stored answers, not the translated ones', () => {
    const other = { ...intake, hearAbout: OTHER_ANSWER, hearAboutOther: 'A colleague' };
    const out = html('en', <IntakeAnswers intake={other} />);
    expect(out).toContain('A colleague');
    expect(out).not.toContain(OTHER_ANSWER);
    expect(html('en', <IntakeTags intake={intake} />)).toContain('>Medical history<');
    expect(html('en', <IntakeTags intake={{ medicalHistory: HEALTHY_ANSWER }} />)).toBe('');
  });

  it('every key the component names exists in both files', () => {
    const src = readFileSync(join(__dirname, '..', 'components/AcademyRegistrations.tsx'), 'utf8');
    const keys = new Set([
      ...[...src.matchAll(/\bt(?:\.rich)?\('([\w.]+)'/g)].map(m => m[1]),
      ...[...src.matchAll(/'(labels\.\w+)'/g)].map(m => m[1]),
    ]);
    const flat = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [p + k] : flat(v, `${p}${k}.`)));
    expect([...keys].sort()).toEqual(flat(he.academyRegistrations).sort());
    expect([...keys].sort()).toEqual(flat(en.academyRegistrations).sort());
  });
});
