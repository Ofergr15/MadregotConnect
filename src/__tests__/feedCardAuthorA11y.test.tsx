// @vitest-environment happy-dom
/**
 * The run card's tap target names whose run it is (VoiceOver parity with native, whose
 * feed card label carries the author). The author row is its own link, so a screen
 * reader moving by buttons used to hear the run and never the runner. The visible run
 * name still comes first (WCAG 2.5.3 "label in name").
 */
import { cleanup, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { FeedItem } from '@/lib/feed/project';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/dashboard' }));
vi.mock('@/lib/feed-client', () => ({ toggleLike: vi.fn() }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: undefined, error: undefined, mutate: vi.fn() }), apiHeaders: async () => ({}) }));
const flags = { quiet: false };
vi.mock('@/lib/features/use-feature', () => ({
  useFeature: (k: string) => (k === 'web_feed_quiet' ? flags.quiet : false),
  useFeatureState: () => false,
}));

const { FeedCard } = await import('@/components/FeedCard');
afterEach(() => { cleanup(); flags.quiet = false; });

const item = (name: string | null): FeedItem => ({
  id: 'item-1', type: 'activity', createdAt: '2026-12-20T05:00:00Z', likedByMe: false, likeCount: 0, likePreview: [], commentPreview: [],
  author: { athleteId: 'ath-1', name, avatarUrl: null, groupName: 'Group 1' },
  activity: {
    id: 'act-1', athleteId: 'ath-1', activityName: 'Long Run', startTime: '2026-12-20T05:00:00Z', distance: 16000, duration: 4800,
    activityType: 'running', averageHr: null, maxHr: null, calories: null, elevationGain: null, locationName: null, routePreview: null,
  },
} as unknown as FeedItem);

const card = (locale: 'he' | 'en', it: FeedItem) => render(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
    <FeedCard item={it} commentCount={0} onComment={() => {}} />
  </NextIntlClientProvider>,
);

/** The accessible name of the run's tap target: aria-label, else its text. */
const nameOf = (c: HTMLElement) => {
  const el = [...c.querySelectorAll('[role="button"]')].find((b) => /Long Run|ריצה ארוכה/.test(b.textContent || '') || /Long Run/.test(b.getAttribute('aria-label') || '')) as HTMLElement;
  expect(el).toBeTruthy();
  return el.getAttribute('aria-label') ?? (el.textContent || '');
};

describe('feed run card: the author is in the tap target name', () => {
  it('he: the full card', () => {
    const v = card('he', item('Noa Levi'));
    const n = nameOf(v.container);
    expect(n).toContain(he.feed.cardBy.replace('{name}', 'Noa Levi'));
    expect(n.indexOf('Noa Levi')).toBeGreaterThan(0); // after the visible run name
  });

  it('en: the full card', () => {
    const v = card('en', item('Noa Levi'));
    expect(nameOf(v.container)).toContain('by Noa Levi');
  });

  it('the quiet card: title first, then the author, then the hint', () => {
    flags.quiet = true;
    const v = card('en', item('Noa Levi'));
    const label = [...v.container.querySelectorAll('[role="button"][aria-label]')].map((b) => b.getAttribute('aria-label') || '').find((l) => l.includes('Noa'));
    expect(label).toBeTruthy();
    expect(label!.startsWith('Long Run')).toBe(true);
    expect(label).toContain(`by Noa Levi · ${en.feed.viewDetails}`);
  });

  it('no name, no dangling "by"', () => {
    const v = card('en', item(null));
    expect(nameOf(v.container)).not.toMatch(/\bby\b/);
  });

  it('he/en parity, gender-neutral Hebrew', () => {
    expect(he.feed.cardBy).toContain('{name}');
    expect(en.feed.cardBy).toContain('{name}');
    expect(he.feed.cardBy).not.toMatch(/\/ת|\/ה/);
  });
});
