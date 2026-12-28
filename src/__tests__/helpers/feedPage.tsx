import { createElement } from 'react';
import { act, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { vi } from 'vitest';
import he from '../../../messages/he.json';
import type { FeedItem } from '@/lib/feed/project';

/** The real feed page over a browser of its own: every card around the list is empty, and what the page asks for is written down. */
export const SAVED = 'mc_feed_page_v1';
const EMPTY: Record<string, string[]> = {
  '@/components/FeedCommentSheet': ['FeedCommentSheet'], '@/components/FeedComposer': ['FeedComposer'], '@/components/FeedAvatar': ['FeedAvatar'],
  '@/components/FeedHighlightCard': ['FeedHighlightCard'], '@/components/podium/PodiumCard': ['PodiumCard'], '@/components/GroupRunCard': ['GroupRunCard'],
  '@/components/SquadStandings': ['SquadStandings'], '@/components/UpcomingEvents': ['UpcomingEvents'],
  '@/components/onboarding/SetupNudgeCard': ['SetupNudgeCard'], '@/components/PushDeadBanner': ['PushDeadBanner'],
  '@/components/GarminReauthBanner': ['GarminReauthBanner'], '@/components/feed/WeekSummaryCard': ['WeekSummaryCard'],
  '@/components/feed/QualitySessionRow': ['QualitySessionRow'], '@/components/feed/NextSessionCard': ['NextSessionCard'],
  '@/components/feed/WeekWatchCard': ['WeekWatchCard'], '@/components/feed/PackStrip': ['PackStrip'], '@/components/feed/ComposeFab': ['ComposeFab'],
  '@/components/whats-new/WhatsNewSheet': ['WhatsNewAutoSheet'], '@/components/onboarding/OnboardingTestReset': ['OnboardingTestReset'],
  '@/components/GoalRaceBanner': ['GoalRaceBanner'], '@/components/feed/CelebrationStories': ['CelebrationStories'],
  '@/components/feed/PinnedPosts': ['PinnedFrame'], '@/components/run-together/FeedStrip': ['RunTogetherStrip'],
  '@/components/feed/StaffSessionPhotos': ['StaffSessionPhotos'], '@/components/plan-deadline/PlanDeadlineCard': ['PlanDeadlineCard'],
  '@/components/club-updates/ClubUpdatesCard': ['ClubUpdatesCard'], '@/components/birthday/BirthdayYearCard': ['BirthdayYearCard', 'AnnualStoryCard'],
};

const line = (lat: number) => Array.from({ length: 5 }, (_, i) => ({ lat: lat + i / 100, lng: 34.8 }));

/** A run on the feed. `lat` apart, so that no two are grouped as one run together. */
export function run(id: string, athleteId: string, lat = 32): FeedItem {
  return {
    id, type: 'activity', author: { athleteId, name: id, avatarUrl: null, groupName: null, isStaff: false },
    body: null, media: [], payload: null, occurredAt: '2026-12-28T06:00:00Z', likeCount: 0, commentCount: 0, likedByMe: false,
    likePreview: [], commentPreview: [], canDelete: false,
    activity: {
      id: `act-${id}`, athleteId, garminActivityId: null, activityName: 'ריצה', activityType: 'running', startTime: '2026-12-28T06:00:00Z',
      distance: 10_000, duration: 3000, movingDuration: null, averagePace: 300, averageHr: null, maxHr: null, calories: null,
      elevationGain: null, locationName: null, perceivedRpe: null, perceivedFeel: null, routePreview: line(lat), hasRoute: true,
      paceBands: null, planVerdict: null,
    },
  };
}

export interface Answer { status?: number; body: unknown }
export interface World {
  /** What the page asked for, in order. */
  asked: string[];
  /** Every use of the browser's storage: `get key`, `set key`, `remove key`. */
  storage: string[];
  store: Map<string, string>;
  answer(path: 'features' | 'feed', a: Answer): Promise<void>;
}

export function openBrowser(): World {
  vi.resetModules();
  const store = new Map<string, string>([['athlete_id', 'me']]);
  const w: World = { asked: [], storage: [], store, answer: async () => {} };
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => { w.storage.push(`get ${k}`); return store.get(k) ?? null; },
    setItem: (k: string, v: string) => { w.storage.push(`set ${k}`); store.set(k, v); },
    removeItem: (k: string) => { w.storage.push(`remove ${k}`); store.delete(k); },
  });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  const waiting: Record<string, Array<(r: Response) => void>> = { features: [], feed: [] };
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    w.asked.push(url);
    return new Promise<Response>((ok) => { waiting[url.startsWith('/api/features/me') ? 'features' : 'feed'].push(ok); });
  }));
  w.answer = async (path, a) => {
    await act(async () => {
      for (const ok of waiting[path].splice(0)) ok(new Response(JSON.stringify(a.body), { status: a.status ?? 200 }));
      await new Promise((r) => setTimeout(r, 20));
    });
  };
  for (const [path, names] of Object.entries(EMPTY)) vi.doMock(path, () => Object.fromEntries(names.map((n) => [n, () => null])));
  // One line for each card: whose run, and whether its map is drawn.
  vi.doMock('@/components/FeedCard', () => ({
    FeedCard: ({ item }: { item: FeedItem & { activity: { routeHeld?: true } | null } }) => createElement('p', { 'data-card': item.id },
      `${item.id}:${item.activity?.routeHeld ? 'held' : item.activity?.routePreview?.length ? 'map' : 'none'}`),
  }));
  vi.doMock('next/navigation', () => {
    const router = { push: () => {}, replace: () => {} };
    const params = new URLSearchParams();
    return { useRouter: () => router, useSearchParams: () => params, usePathname: () => '/feed' };
  });
  vi.doMock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}), accessToken: async () => 'tok', invalidateBearerToken: () => {} }));
  vi.doMock('@/lib/api', () => ({ apiHeaders: async () => ({}), useApi: () => ({ data: undefined }) }));
  vi.doMock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }) }));
  vi.doMock('@/lib/nav-items', () => ({ useNavIdentity: () => ({ isOperator: false, isAcademyOnly: false }) }));
  vi.doMock('@/lib/setup/use-cohort', () => ({ useSetupCohort: () => null }));
  vi.doMock('@/lib/quality-session/use-access', () => ({ useQualitySessionAccess: () => false }));
  return w;
}

/** Opens the feed, as the app does: the switches are asked for by the shell, once for the whole page load. */
export async function openFeed() {
  const { loadFeatures } = await import('@/lib/features/use-feature');
  void loadFeatures();
  const { default: FeedPage } = await import('@/app/(app)/feed/page');
  const view = render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><FeedPage /></NextIntlClientProvider>);
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return { ...view, cards: () => [...view.container.querySelectorAll('[data-card]')].map((e) => e.textContent) };
}
