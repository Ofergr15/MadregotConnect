// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/api', () => ({ useApi: () => ({ data: undefined, error: undefined }), apiHeaders: async () => ({}) }));

import { PlansWeekStatusView } from '@/components/academy/PlansWeekStatus';
import type { DispatchRosterEntry } from '@/lib/academy/week-status';

const WEEK = '2026-12-13';

const entry = (athleteId: string, name: string, planWorkouts: number | null): DispatchRosterEntry => ({
  athleteId,
  name,
  hasGarmin: true,
  connection: 'connected' as DispatchRosterEntry['connection'],
  planWorkouts,
});

const show = (locale: 'he' | 'en', roster: DispatchRosterEntry[]) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <PlansWeekStatusView roster={roster} report={{ rows: [] }} weekStart={WEEK} onBuild={() => {}} />
    </NextIntlClientProvider>,
  );

afterEach(() => cleanup());

describe('PlansWeekStatus copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.plansWeekStatus).sort()).toEqual(Object.keys(he.plansWeekStatus).sort());
  });

  it('shows the Hebrew screen unchanged', () => {
    const { container } = show('he', [entry('a1', 'Dana Levi', 0), entry('a2', 'Avi Cohen', 0)]);
    const text = container.textContent ?? '';
    expect(text).toContain('השבוע של האקדמיה');
    expect(text).toContain('2 מתאמנים');
    expect(text).toContain('תוכנית נשלחה והגיעה לשעון');
    expect(text).toContain('נשלחה, לא הגיעה לשעון');
    expect(text).toContain('עוד אין תוכנית');
    expect(text).toContain('לבנות');
    expect(container.querySelector('bdi')?.getAttribute('dir')).toBe('ltr');
  });

  // A week of rest days only never reaches a watch, and a plan that was not read is in no tile.
  it.each([['he', he], ['en', en]] as const)('nothing to fix is not called "reached the watch" (%s)', (locale, words) => {
    const { container } = show(locale, [{ ...entry('a1', 'Dana Levi', 7), sendableWorkouts: 0 }, entry('a2', 'Avi Cohen', null)]);
    expect(container.textContent).toContain(words.plansWeekStatus.allDelivered);
    expect(words.plansWeekStatus.allDelivered).not.toMatch(/watch|everyone|שעון|לכולם/i);
  });

  it('says one trainee in words', () => {
    const { container } = show('he', [entry('a1', 'Dana Levi', 0)]);
    expect(container.textContent).toContain('מתאמן אחד');
  });

  it('speaks English with no Hebrew left on the screen', () => {
    const { container } = show('en', [entry('a1', 'Dana Levi', 0), entry('a2', 'Avi Cohen', 0)]);
    const text = container.textContent ?? '';
    expect(text).toContain("The academy's week");
    expect(text).toContain('2 trainees');
    expect(text).toContain('Plan sent and reached the watch');
    expect(text).toContain('No plan yet');
    expect(text).toContain('Build');
    // Row reasons come from lib/academy/week-status.ts, which is out of this file's scope.
    const chrome = [...container.querySelectorAll('h3, b, button, .grid span')].map((n) => n.textContent).join(' ');
    expect(chrome).not.toMatch(/[\u05d0-\u05ea]/);
  });
});
