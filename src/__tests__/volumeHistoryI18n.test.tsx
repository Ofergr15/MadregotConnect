// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const api = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
// Monday weeks here, as with the switch off; the club's Sunday week is in weekSundayWeb.test.tsx.
vi.mock('@/lib/week-choice-client', async (orig) => ({ ...(await orig<object>()), useWeekPlan: () => false }));
vi.mock('@/lib/api', () => ({
  useApi: (url: string | null) => ({ data: url ? api.data[url] : undefined }),
}));

import { VolumeHistory } from '@/components/VolumeHistory';

const base = '/api/athletes/volume-history?athleteId=a1&';
const week = (weekStart: string, km: number, target?: { min: number; max: number }) => ({ weekStart, km, runs: km > 0 ? 3 : 0, durationSec: 0, target });

function screen(locale: 'he' | 'en') {
  api.data = {
    [`${base}weeks=12`]: {
      series: [week('2026-11-30', 40.5, { min: 40, max: 50 }), week('2026-12-07', 52)],
      weeksReturned: 12, peakKm: 52, avgKm: 46.3,
    },
    [`${base}granularity=month&periods=12`]: {
      series: [{ weekStart: '2026-11-01', km: 180, runs: 14, durationSec: 0 }, { weekStart: '2026-12-01', km: 90, runs: 7, durationSec: 0 }],
      weeksReturned: 12, peakKm: 180, avgKm: 135,
    },
  };
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <VolumeHistory athleteId="a1" />
    </NextIntlClientProvider>,
  );
}
const text = () => document.body.textContent ?? '';
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(label))!;

describe('VolumeHistory copy', () => {
  afterEach(() => cleanup());

  it('reads in Hebrew exactly as before the strings moved', () => {
    screen('he');
    for (const s of ['נפח שבועי', '+11.5 ק״מ', 'שבועות', 'חודשים', 'שנים', 'שיא: 52 ק״מ', 'ממוצע: 46.3 ק״מ',
      'ק״מ לשבוע (שני–ראשון), 12 שבועות אחרונים', 'הירוק = טווח היעד של אותו שבוע']) expect(text()).toContain(s);
  });

  it('switches to the monthly copy and Hebrew month labels', () => {
    screen('he');
    act(() => { fireEvent.click(button('חודשים')); });
    for (const s of ['נפח חודשי', '-90 ק״מ', 'ק״מ לחודש, 12 חודשים אחרונים', 'נוב', 'דצמ']) expect(text()).toContain(s);
    expect(text()).not.toContain('שני–ראשון');
  });

  it('reads in English', () => {
    screen('en');
    for (const s of ['Weekly volume', '+11.5 km', 'Peak: 52 km', 'Average: 46.3 km', 'km per week (Mon–Sun), last 12 weeks']) expect(text()).toContain(s);
    act(() => { fireEvent.click(button('Months')); });
    for (const s of ['Monthly volume', 'Nov', 'Dec']) expect(text()).toContain(s);
  });

  it('shows the empty state when no period has a run', () => {
    api.data = { [`${base}weeks=12`]: { series: [week('2026-12-07', 0)], weeksReturned: 12, peakKm: 0, avgKm: 0 } };
    render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Jerusalem">
        <VolumeHistory athleteId="a1" />
      </NextIntlClientProvider>,
    );
    expect(text()).toContain('No volume data for this period yet');
  });
});
