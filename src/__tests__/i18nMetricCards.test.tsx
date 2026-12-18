// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { MetricCards, RepsVsTarget, type MetricValues } from '@/components/activity/MetricCards';

/**
 * The run page's metric cards and the reps-vs-target chart read their copy from
 * messages/{he,en}.json under `metricCards`. Hebrew renders as it did before the move;
 * English has no Hebrew left.
 */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = (he as unknown as Record<string, Ns>).metricCards;
const EN = (en as unknown as Record<string, Ns>).metricCards;

const M: MetricValues = {
  vo2: 55, rpe: 5, avgHr: 150, maxHr: 172, hrCeiling: 190, cadence: 178, stride: 1.12,
  moving: 3000, total: 3120, elevation: 40, calories: 650, distanceKm: 10,
};
const LAPS = Array.from({ length: 5 }, (_, i) => ({ distance: 1000, duration: 230 + i * 2 }));
const TARGET = { pace: 232, min: 225, max: 245, meters: 1000, reps: 5 } as const;

async function mount(locale: 'he' | 'en', node: React.ReactNode) {
  await act(async () => {
    render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
  });
}
const text = () => document.body.textContent ?? '';

afterEach(() => cleanup());

describe('metricCards copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(HE).sort());
  });

  it('renders the Hebrew exactly as before', async () => {
    await mount('he', <><MetricCards m={M} /><RepsVsTarget laps={LAPS} target={TARGET} /></>);
    const s = text();
    for (const w of ['מגרמין, מהריצות האחרונות', 'מאמץ', 'כמו שדירגת', 'בינוני', 'דופק', 'מקס׳ 172 · 79% מהמקסימלי',
      'קדנס', 'צעדים לדקה', 'אורך צעד', 'זמן בתנועה', 'מתוך הכל', 'עצירות: ', 'טיפוס', 'כל העליות', 'מסלול כמעט שטוח',
      'קלוריות', 'הערכה של גרמין', 'כ־65 קלוריות לכל ק״מ', 'ממוצע 3:54 · 3/5 ביעד', 'ביעד או מהר', 'איטי מהיעד', 'טווח הדבוקות 3:45–4:05']) {
      expect(s).toContain(w);
    }
    expect(document.querySelector('svg')?.getAttribute('aria-label')).toBe('החזרות מול היעד');
    expect(document.querySelectorAll('bdi[dir="ltr"]').length).toBeGreaterThan(10);
  });

  it('renders English with no Hebrew', async () => {
    await mount('en', <><MetricCards m={{ ...M, rpe: 8, total: 3000, elevation: 200 }} /><RepsVsTarget laps={LAPS} target={TARGET} /></>);
    const s = text();
    for (const w of ['Effort', 'Hard', 'Heart rate', 'Max 172 · 79% of max', 'No stops', 'A route with climbs', 'About 65 calories per km', 'Average 3:54 · 3/5 on target', 'Pack range 3:45–4:05']) {
      expect(s).toContain(w);
    }
    expect(s).not.toMatch(HEBREW);
    expect(document.querySelector('svg')?.getAttribute('aria-label')).toBe('Reps vs target');
  });
});
