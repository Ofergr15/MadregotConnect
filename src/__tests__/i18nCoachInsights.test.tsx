// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/** The coach-space Insights screen reads its copy from messages/{he,en}.json under `coachSpaceInsights`. */

const state = vi.hoisted(() => ({
  volume: undefined as unknown,
  cal: undefined as unknown,
}));

vi.mock('@/lib/api', () => ({ useApi: () => ({ data: state.cal }) }));
vi.mock('@/components/club-numbers/charts', () => ({
  Columns: () => null,
  CountColumns: () => null,
  WeekLines: () => null,
  Legend: ({ items }: { items: { label: string }[] }) => <ul>{items.map((i) => <li key={i.label}>{i.label}</li>)}</ul>,
}));
vi.mock('@/components/coach-space/shared', () => ({
  B: ({ children }: { children: ReactNode }) => <b>{children}</b>,
  Card: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  CardHead: ({ title, side }: { title: string; side?: ReactNode }) => <header><h3>{title}</h3>{side}</header>,
  Loading: () => <p>loading</p>,
  ScreenHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
  usePeople: () => ({ data: { today: '2026-12-16' } }),
  useVolume: () => ({ data: state.volume }),
}));

import { CoachInsights } from '@/components/coach-space/Insights';

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = (he as unknown as Record<string, Ns>).coachSpaceInsights;
const EN = (en as unknown as Record<string, Ns>).coachSpaceInsights;

// Synthetic roster only.
const VOLUME = {
  weeks: ['2026-12-07', '2026-12-14'],
  athletes: [
    { id: 'a1', name: 'Test Runner One', group: 'Group 1', series: [40, 0] },
    { id: 'a2', name: 'Test Runner Two', group: 'Group 2', series: [30, 20] },
  ],
};

async function mount(locale: 'he' | 'en') {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <CoachInsights />
      </NextIntlClientProvider>,
    );
  });
}
const text = () => document.body.textContent ?? '';

afterEach(() => {
  cleanup();
  state.volume = undefined;
  state.cal = undefined;
});

describe('CoachInsights i18n', () => {
  it('has the same keys in both locales', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(HE).sort());
  });

  it('renders the Hebrew copy unchanged', async () => {
    state.volume = VOLUME;
    state.cal = { days: {} };
    await mount('he');
    expect(text()).toContain('תובנות');
    expect(text()).toContain('ק״מ לפי דבוקה');
    expect(text()).toContain('90 ק״מ ב־2 שבועות');
    expect(text()).toContain('דבוקה A');
    expect(text()).toContain('מתוך 2');
    expect(text()).toContain('אין אישורי הגעה בעשרת השבועות האחרונים');
  });

  it('renders English with no Hebrew', async () => {
    state.volume = VOLUME;
    state.cal = { days: {} };
    await mount('en');
    expect(text()).toContain('Insights');
    expect(text()).toContain('90 km over 2 weeks');
    expect(text()).toContain('Pack C');
    expect(text()).toContain('Out of 2');
    expect(text()).toContain(EN.rsvpEmpty);
    expect(HEBREW.test(text())).toBe(false);
  });

  it('shows the title while loading', async () => {
    await mount('en');
    expect(text()).toContain('Insights');
    expect(text()).toContain('loading');
  });
});
