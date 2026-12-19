// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { PaceAtHr } from '@/lib/fitness/pace-at-hr';

/**
 * The fitness card "pace at the same heart rate" (components/profile/PaceAtHrCard) moved
 * to next-intl under `profile.paceAtHr`. Hebrew renders exactly as the hardcoded copy did;
 * English carries no Hebrew of its own.
 */

let DATA: PaceAtHr;
vi.mock('@/lib/api', () => ({ useApi: (key: string | null) => ({ data: key?.includes('pace-at-hr') ? DATA : undefined }) }));
vi.mock('@/lib/impersonation', () => ({ useIsSuperUser: () => false, STAFF_ROLES: ['admin', 'coach'] }));

import { PaceAtHrCard } from '@/components/profile/PaceAtHrCard';

const HEBREW = /[֐-׿]/;
const pts = (paces: number[]) => paces.map((p, i) => ({ date: `2026-11-${String(10 + i * 7).padStart(2, '0')}`, km: 20, paceSecPerKm: p }));

function data(delta: number): PaceAtHr {
  return {
    bands: { 140: pts([330, 320, 310]), 145: pts([320, 310, 300]) },
    headline: { band: 140, from: 330, to: 330 - delta },
    runs: [
      // 2026-12-13 is a Sunday, 2026-12-15 a Tuesday.
      { id: 'a', date: '2026-12-13', km: 12.3, kind: 'easy' },
      { id: 'b', date: '2026-12-15', km: 10, kind: 'interval' },
      { id: 'c', date: '2026-12-16', km: 8, kind: 'progressive' },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `x${i}`, date: '2026-12-01', km: 5, kind: 'easy' as const })),
    ],
  };
}

async function mount(locale: 'he' | 'en', delta = 15) {
  DATA = data(delta);
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <PaceAtHrCard athleteId="ath-1" owner />
      </NextIntlClientProvider>,
    );
  });
  return () => document.body.textContent ?? '';
}

function click(label: string) {
  const btn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes(label));
  if (!btn) throw new Error(`no button ${label}`);
  fireEvent.click(btn);
}

afterEach(() => { cleanup(); });

describe('PaceAtHrCard i18n', () => {
  it('renders the original Hebrew card', async () => {
    const text = await mount('he');
    const body = text();
    for (const s of [
      'כושר · קצב באותו דופק', '4 שבועות לכל נקודה', '3 חודשים', 'חודשיים', 'שנה',
      'בדופק 140–145 הקצב היום', '5:15 לק״מ', '(▲ 15 שנ׳ מהר יותר)',
      'לעומת 5:30 לק״מ בתחילת התקופה — אותו דופק', '↑ מהר יותר', 'אילו ריצות נספרו',
      '7 נספרו · 1 אינטרוולים בחוץ', 'ראשון 13.12 · 12.3 ק״מ', 'שלישי 15.12 · 10 ק״מ',
      'קל', 'פרוגרסיב', 'אינטרוולים', 'כל 8 הריצות',
    ]) expect(body).toContain(s);
    expect(document.body.querySelector('svg[aria-label="קצב לפי טווח דופק"]')).not.toBeNull();
    await act(async () => { click('כל 8 הריצות'); });
    expect(text()).toContain('פחות');
  });

  it('renders the slower delta in Hebrew', async () => {
    expect((await mount('he', -7))()).toContain('(▼ 7 שנ׳ לאט יותר)');
  });

  it('renders English with no Hebrew of its own', async () => {
    const text = await mount('en');
    const body = text();
    for (const s of [
      'Fitness · pace at the same heart rate', '3 months', '2 months', '1 year',
      'At heart rate 140–145 your pace today', '5:15 /km', '(▲ 15 s faster)',
      '7 counted · 1 intervals left out', 'Sunday 13.12 · 12.3 km', 'All 8 runs',
    ]) expect(body).toContain(s);
    expect(HEBREW.test(body)).toBe(false);
    await act(async () => { click('All 8 runs'); });
    expect(text()).toContain('Less');
    expect(HEBREW.test(text())).toBe(false);
  });
});
