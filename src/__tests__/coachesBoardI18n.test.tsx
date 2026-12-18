// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { AcademyMember } from '@/components/academy/types';

const h = vi.hoisted(() => ({ coaches: [] as Array<{ id: string; name: string; avatarUrl: null; trainees: number }> }));

vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (key: string | null) => ({
    data: key === '/api/academy/coaches' ? { coaches: h.coaches } : undefined,
    mutate: vi.fn(),
  }),
}));
vi.mock('@/components/academy/AcademyAdmin', () => ({ CoachesSheet: () => null }));
vi.mock('@/components/academy/ManageMembersSheets', () => ({ AddTraineesToCoachSheet: () => null }));

import { CoachesBoard } from '@/components/academy/CoachesBoard';

const member = (athleteId: string, name: string, coachId: string | null): AcademyMember => ({
  athleteId,
  name,
  avatarUrl: null,
  academyCoachId: coachId,
  academyCoachName: coachId ? 'Dana' : null,
  approved: true,
  status: 'active',
  attention: [],
  plannedCount: 3,
  completedCount: 2,
} as unknown as AcademyMember);

const MEMBERS = [member('t1', 'Noa', 'c1'), member('t2', 'Yoav', 'c1'), member('t3', 'Adi', null)];

function show(locale: 'he' | 'en', coaches = [
  { id: 'c1', name: 'Dana', avatarUrl: null, trainees: 2 },
  { id: 'c2', name: 'Guy', avatarUrl: null, trainees: 0 },
] as typeof h.coaches) {
  h.coaches = coaches;
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <CoachesBoard members={MEMBERS} onSelectMember={() => {}} canManage />
    </NextIntlClientProvider>,
  );
  return document.body.textContent ?? '';
}

describe('CoachesBoard copy', () => {
  afterEach(() => cleanup());

  it('reads in Hebrew exactly as before the strings moved', () => {
    const text = show('he');
    for (const s of ['2 מתוך 8 מקומות', 'פנוי לקבל 8', 'לשבץ אליו', 'להוסיף מתאמן', 'מאמן חדש']) {
      expect(text).toContain(s);
    }
    expect(screen.getByRole('button', { name: 'Dana, 2 מתאמנים' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'לשבץ מתאמן אחד אל Guy' })).toBeTruthy();
  });

  it('keeps the numbers LTR-isolated', () => {
    show('he');
    const bdis = [...document.querySelectorAll('bdi[dir="ltr"]')].map((b) => b.textContent);
    expect(bdis).toEqual(expect.arrayContaining(['2', '8']));
  });

  it('reads in English', () => {
    const text = show('en');
    for (const s of ['2 of 8 spots', 'Free for 8', 'Assign here', 'Add trainee', 'New coach']) {
      expect(text).toContain(s);
    }
    expect(screen.getByRole('button', { name: 'Dana, 2 trainees' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Assign one trainee to Guy' })).toBeTruthy();
  });

  it('shows the empty state in both locales', () => {
    expect(show('he', [])).toContain('עוד אין מאמני אקדמיה.');
    cleanup();
    expect(show('en', [])).toContain('No academy coaches yet.');
  });
});
