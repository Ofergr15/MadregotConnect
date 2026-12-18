// @vitest-environment happy-dom
import type { ReactNode } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const h = vi.hoisted(() => ({
  celebrations: undefined as unknown,
  week: null as unknown,
  year: null as unknown,
  me: 'me',
}));

vi.mock('@/lib/api', () => ({
  apiFetcher: vi.fn(),
  useApi: (key: string | null) => ({
    data: key === '/api/feed/celebrations' ? h.celebrations
      : key === '/api/week-story' ? { story: h.week }
      : key?.startsWith('/api/birthday-year') ? { story: h.year }
      : undefined,
  }),
}));
vi.mock('swr', () => ({ preload: vi.fn() }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => h.me }));
vi.mock('@/lib/nav-items', () => ({ useNavIdentity: () => ({ isAdminAccount: false }) }));
vi.mock('@/lib/feed-client', () => ({ toggleLike: vi.fn() }));
vi.mock('@/components/ui', () => ({ Sheet: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('@/components/FeedLikesSheet', () => ({ FeedLikesSheet: () => null }));
vi.mock('@/components/FeedAvatar', () => ({ FeedAvatar: () => <span /> }));
vi.mock('@/components/FeedBodyText', () => ({ FeedBodyText: ({ body }: { body: string }) => <>{body}</> }));
vi.mock('@/components/birthday/YearStory', () => ({ YearStory: () => null }));
vi.mock('@/components/week-story/WeekStory', () => ({ WeekStory: () => null }));

import { CelebrationStories } from '@/components/feed/CelebrationStories';

const liker = (athleteId: string, name: string) => ({ athleteId, name, avatarUrl: null });
function entry(likeCount: number, likePreview: ReturnType<typeof liker>[], commentCount = 0) {
  return {
    item: { id: `i${likeCount}`, body: 'מזל טוב לדנה', likedByMe: false, likeCount, likePreview, commentCount },
    celebration: { type: 'birthday', honorees: ['dana'], video: 'https://example.com/v' },
    honorees: [{ id: 'dana', name: 'דנה כהן', avatarUrl: null }],
  };
}

function show(locale: 'he' | 'en') {
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <CelebrationStories onComment={() => {}} />
    </NextIntlClientProvider>,
  );
  return document.body.textContent ?? '';
}

function full() {
  h.celebrations = {
    today: '2026-12-18',
    entries: [entry(5, [liker('a', 'יוסי לוי'), liker('b', 'רונית בר')])],
    club: [
      { id: 'photos-1', title: 'T1', text: '', href: '/dashboard/photos', label: null },
      { id: 'm2', title: 'T2', text: '', href: null },
    ],
  };
  h.week = { window: { weekEnd: '2026-12-19' }, numbers: { km: 42.34 } };
  h.year = { athleteId: 'dana', name: 'דנה' };
}

describe('CelebrationStories copy', () => {
  afterEach(() => cleanup());

  it('reads in Hebrew exactly as before the strings moved', () => {
    full();
    const text = show('he');
    for (const s of ['🎉 חוגגים השבוע', 'מדרגות', 'השבוע שלך', '42.3 ק״מ', 'לצפייה בסרטון', '🎬 השנה של דנה בריצה',
      'יוסי, רונית ועוד 3 אהבו', 'לכתוב ברכה', 'לתמונות ›', 'סגירה']) {
      expect(text).toContain(s);
    }
    expect(document.querySelector('[aria-label="הודעה ממדרגות"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="השבוע שלך"]')).not.toBeNull();
    // The circle's label falls back to "הודעה" when the first message has none.
    expect(text).toContain('הודעה');
  });

  it('the other branches, in Hebrew', () => {
    h.celebrations = {
      today: '2026-12-18',
      entries: [entry(0, []), entry(2, [liker('a', 'יוסי לוי'), liker('b', 'רונית בר')], 4)],
      club: [{ id: 'm1', title: 'T', text: '', href: '/x', label: 'L' }],
    };
    h.week = null;
    h.year = { athleteId: 'me', name: 'אני' };
    const text = show('he');
    for (const s of ['מזל טוב', 'יוסי, רונית אהבו', '🎬 השנה שלך בריצה', 'לפתוח ›']) expect(text).toContain(s);
    cleanup();

    h.celebrations = { today: '2026-12-18', entries: [], club: [] };
    h.week = { window: { weekEnd: '2026-12-19' }, numbers: { km: 10 } };
    expect(show('he')).toContain('🏃 השבוע שלך מוכן');
  });

  it('reads in English', () => {
    full();
    const text = show('en');
    for (const s of ['🎉 Celebrating this week', 'Madregot', 'Your week', '42.3 km', 'Watch the video', "דנה's year in running",
      'and 3 more liked this', 'Write a greeting', 'To the photos ›', 'Close']) {
      expect(text).toContain(s);
    }
    expect(document.querySelector('[aria-label="Message from Madregot"]')).not.toBeNull();
  });
});
