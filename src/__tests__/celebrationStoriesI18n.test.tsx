// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { CELEBRATION_TYPES } from '@/lib/feed/celebration';

/**
 * The celebrations row reads its copy from messages/{he,en}.json under
 * `celebrationStories`. Hebrew renders as it did before the move; English has no Hebrew
 * left of its own (greetings and club messages are content, so the fixtures are English).
 */

const { api } = vi.hoisted(() => ({ api: { data: {} as Record<string, unknown>, query: '', error: undefined as unknown, reading: false } }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(api.query) }));
vi.mock('@/lib/api', () => ({
  preloadApi: () => {},
  useApi: (url: string | null) => ({ data: url ? api.data[url] : undefined, error: api.error, isStale: api.reading }),
}));
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => 'me' }));
vi.mock('@/lib/nav-items', () => ({ useNavIdentity: () => ({ isAdminAccount: false }) }));
vi.mock('@/components/ui', () => ({
  Sheet: ({ open, children }: { open: boolean; children?: ReactNode }) => (open ? <div>{children}</div> : null),
}));
vi.mock('@/components/FeedLikesSheet', () => ({ FeedLikesSheet: () => null }));
vi.mock('@/components/FeedAvatar', () => ({ FeedAvatar: () => null }));
vi.mock('@/components/birthday/YearStory', () => ({ YearStory: () => null }));
vi.mock('@/components/week-story/WeekStory', () => ({ WeekStory: () => null }));

import { CelebrationStories } from '@/components/feed/CelebrationStories';

const HEBREW = /[֐-׿]/;
const HE = he.celebrationStories as Record<string, string>;
const EN = en.celebrationStories as Record<string, string>;

const liker = (n: number) => ({ athleteId: `l${n}`, name: `Liker${n} Test`, avatarUrl: null });
const entry = (id: string, type: string, likeCount: number, likers: number) => ({
  item: {
    id, body: 'Well done', likedByMe: false, likeCount, commentCount: 0,
    likePreview: Array.from({ length: likers }, (_, i) => liker(i + 1)),
  },
  celebration: { type, honorees: [id], video: type === 'wedding' ? 'https://example.com/v' : null },
  honorees: [{ id, name: 'Dana Test', avatarUrl: null }],
});
const week = { story: { window: { weekEnd: '2026-12-19' }, numbers: { km: 42.26 } } };
const full = {
  '/api/feed/celebrations': {
    today: '2026-12-19',
    entries: [
      entry('me', 'birthday', 5, 2), entry('b', 'wedding', 2, 2), entry('c', 'baby', 3, 2),
      entry('d', 'achievement', 1, 1), entry('e', 'race', 0, 0), entry('f', 'birthday', 0, 0), entry('g', 'other', 0, 0),
    ],
    club: [
      { id: 'photos-1', title: 'Photos', text: 'From Tuesday', href: '/x' },
      { id: 'n2', title: 'News', text: 'Hello', href: '/y' },
    ],
  },
  '/api/week-story': week,
  '/api/birthday-year?athleteId=me': { story: { athleteId: 'me', name: 'Dana' } },
  '/api/birthday-year?athleteId=f': { story: { athleteId: 'f', name: 'Noa' } },
};

async function mount(locale: 'he' | 'en', data: Record<string, unknown>) {
  api.data = data;
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <CelebrationStories onComment={() => {}} />
      </NextIntlClientProvider>,
    );
  });
}
const tap = (label: string) => act(async () => { fireEvent.click(document.querySelector(`[aria-label="${label}"]`)!); });
const text = () => document.body.textContent ?? '';

afterEach(() => { cleanup(); localStorage.clear(); api.query = ''; api.error = undefined; api.reading = false; });

describe('celebrationStories copy', () => {
  it('keeps he and en in step, with a label for every celebration type', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(HE).sort());
    for (const [type, { label }] of Object.entries(CELEBRATION_TYPES)) {
      expect(HE[`type_${type}`]).toBe(label);
      expect(EN[`type_${type}`]).toBeTruthy();
    }
  });

  it('renders the Hebrew as before', async () => {
    await mount('he', full);
    await tap('הודעה ממדרגות');
    await tap('יום הולדת: Dana Test');
    for (const w of [
      '🎉 חוגגים השבוע', 'מדרגות', 'הודעה', 'השבוע שלך', '42.3 ק״מ', 'חתונה', 'לידה', 'הישג', 'תחרות', 'אחר',
      'לצפייה בסרטון', '🎬 השנה שלך בריצה', '🎬 השנה של Noa בריצה',
      'Liker1, Liker2 ועוד 3 אהבו', 'Liker1, Liker2 אהבו', 'Liker1 ❤️',
      'מזל טוב', 'לכתוב ברכה', 'לתמונות ›', 'לפתוח ›', 'סגירה',
    ]) expect(text()).toContain(w);
  });

  it('renders English with no Hebrew, in text or labels', async () => {
    await mount('en', full);
    await tap('Message from Madregot');
    await tap('Birthday: Dana Test');
    for (const w of [
      '🎉 Celebrating this week', 'Your week', '42.3 km', 'Wedding', 'Watch the video',
      '🎬 Your year of running', '🎬 Noa’s year of running',
      'Liker1, Liker2 and 3 more liked this', 'Liker1, Liker2 and 1 more liked this', 'Liker1, Liker2 liked this',
      'Congrats', 'Write a greeting', 'See photos ›', 'Open ›', 'Close',
    ]) expect(text()).toContain(w);
    expect(document.body.innerHTML).not.toMatch(HEBREW);
  });

  it('says the week is ready when it is the only circle', async () => {
    await mount('he', { '/api/week-story': week });
    expect(text()).toContain('🏃 השבוע שלך מוכן');
    cleanup();
    await mount('en', { '/api/week-story': week });
    expect(text()).toContain('🏃 Your week is ready');
  });

  it('says there is no story when the link comes after it closed, with or without other circles', async () => {
    api.query = 'weekStory=1';
    await mount('he', { '/api/week-story': { story: null } });
    expect(text()).toContain('אין סטורי לשבוע הזה');
    expect(text()).toContain('שבת 12:00 עד ראשון 20:00');
    cleanup();
    await mount('en', { ...full, '/api/week-story': { story: null } });
    expect(text()).toContain('No story for this week');
    expect(text()).toContain('🎉 Celebrating this week');
    expect(document.body.innerHTML).not.toMatch(HEBREW);
  });

  it('keeps a failed read apart, and says nothing while reading, with a story, or without the link', async () => {
    const none = { '/api/week-story': { story: null } };
    const said = () => document.querySelector('[role="status"]')?.textContent ?? null;
    api.query = 'weekStory=1';
    api.error = new Error('500');
    await mount('he', {});
    expect(said()).toContain('לא הצלחנו לטעון את הסטורי');
    cleanup();
    api.error = undefined; api.reading = true;
    await mount('he', none);
    expect(said()).toBeNull();
    cleanup();
    api.reading = false;
    await mount('he', { '/api/week-story': week });
    expect(said()).toBeNull();
    cleanup();
    api.query = '';
    await mount('he', none);
    expect(said()).toBeNull();
  });
});
