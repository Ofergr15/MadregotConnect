// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { CoachPerson, VolumeRow } from '@/lib/coach-space/model';
import type { WeekData } from '@/components/coach-space/shared';

const state = vi.hoisted(() => ({ status: 'draft' as WeekData['plan']['status'], quiet: true }));

vi.mock('next/link', () => ({ default: ({ children, ...p }: { children: React.ReactNode }) => <a {...p}>{children}</a> }));

vi.mock('@/components/coach-space/shared', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/components/coach-space/shared')>();
  const person = (id: string, groupName: string, source: CoachPerson['source']): CoachPerson => ({
    id, name: `Runner ${id}`, role: 'runner', groupName, status: 'active', approved: true, source, lastRunDay: null, lastSeenAt: null,
  });
  const vol = (athleteId: string, squad: string, thisWeekKm: number, lastWeek: number): VolumeRow => ({
    athleteId, name: athleteId, squad, series: [lastWeek, thisWeekKm], thisWeekKm, thisWeekRuns: thisWeekKm > 0 ? 2 : 0, avgKm: 0, peakKm: 0,
  });
  const days: WeekData['days'] = [
    { dayOfWeek: 0, date: '2026-12-13', sessions: [{ name: '10 ק״מ', km: 10, optional: false }], team: true, daySession: null },
    { dayOfWeek: 1, date: '2026-12-14', sessions: [], team: true, daySession: null },
    { dayOfWeek: 2, date: '2026-12-15', sessions: [], team: false, daySession: null },
  ];
  return {
    ...real,
    useOpenRunner: () => () => {},
    usePeople: () => ({ data: { today: '2026-12-15', people: state.quiet ? [person('a', 'SUB 2:30', 'garmin'), person('b', 'SUB 2:35', null)] : [person('a', 'SUB 2:30', 'garmin')] } }),
    useVolume: () => ({ data: { weeks: [], athletes: [vol('a', 'SUB 2:30', 42, 50), vol('b', 'SUB 2:35', 0, 30)] } }),
    useWeek: (weekStart: string) => ({
      weekStart,
      week: { data: { weekStart, plan: { status: state.status, createdAt: null }, days, teamDays: [], workoutHour: 19 } },
      watch: { data: { runners: [{ athleteId: 'a', days: ['ok', 'none', 'none', 'none', 'none', 'none', 'none'] }], noWatch: [], planDays: [0, 1] } },
      planId: 'p1',
    }),
  };
});

import { CoachWeek } from '@/components/coach-space/Week';

async function show(locale: 'he' | 'en') {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <CoachWeek />
      </NextIntlClientProvider>,
    );
  });
  return document.body;
}

describe('CoachWeek copy', () => {
  afterEach(() => { cleanup(); state.status = 'draft'; state.quiet = true; });

  it('renders the same Hebrew as before the strings moved', async () => {
    const body = await show('he');
    const text = body.textContent!;
    expect(text).toContain('השבוע · 13.12–19.12 — טיוטה · עוד לא פורסמה לרצים');
    expect(text).toContain('לפרסם');
    expect(text).toContain('10 ק״מ · קבוצתי');
    expect(text).toContain('פורסם · 1 בשעון');
    expect(text).toContain('לא פורסם');
    expect(text).toContain('מנוחה');
    expect(text).toContain('ק״מ השבוע לפי דבוקה');
    expect(text).toContain('עד עכשיו');
    expect(text).toContain('42 ק״מ · 1 רצים');
    expect(text).toContain('עוד לא רצו השבוע · 1');
    expect(text).toContain('שבוע שעבר: 30 ק״מ · בלי שעון');
    expect(text).toContain('לכרטיס');
    expect(body.querySelector('svg[aria-label]')!.getAttribute('aria-label')).toBe('פורסם');
    expect(body.querySelector('a[aria-label]')!.getAttribute('aria-label')).toBe('לפרסם');
    // the team-only day still reads just "קבוצתי", without a doubled suffix
    const teamOnly = [...body.querySelectorAll('li b')].map((b) => b.textContent);
    expect(teamOnly).toContain('קבוצתי');
    expect(teamOnly).not.toContain('קבוצתי · קבוצתי');
    // numbers stay in their LTR isolates
    expect([...body.querySelectorAll('bdi[dir="ltr"]')].some((b) => b.textContent === '13.12–19.12')).toBe(true);
  });

  it('renders the no-plan banner and the empty quiet list', async () => {
    state.status = 'none';
    state.quiet = false;
    const text = (await show('he')).textContent!;
    expect(text).toContain('עוד אין תוכנית');
    expect(text).toContain('אין תוכנית');
    expect(text).toContain('כולם כבר רצו השבוע');
  });

  it('renders English from the English catalogue', async () => {
    const text = (await show('en')).textContent!;
    expect(text).toContain('This week · 13.12–19.12 — Draft · not yet published to runners');
    expect(text).toContain('Published · 1 on watches');
    expect(text).toContain('42 km · 1 runners');
    expect(text).toContain('Last week: 30 km · No watch');
    expect(text).toContain('Open card');
  });
});
