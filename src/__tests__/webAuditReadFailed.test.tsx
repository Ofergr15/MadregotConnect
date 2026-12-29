// @vitest-environment happy-dom
// Backlog 139e: a read that failed is not "nothing here", and it has a "try again".
// A refresh that failed does not take away what is already on the screen. Synthetic data only.
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ answer: {} as { data?: unknown; error?: unknown }, options: [] as unknown[], retries: 0, fetchStatus: 500 }));
// Monday weeks here, as with the switch off; the club's Sunday week is in weekSundayWeb.test.tsx.
vi.mock('@/lib/week-choice-client', async (orig) => ({ ...(await orig<object>()), useWeekPlan: () => false }));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  apiFetcher: async () => ({}),
  preloadApi: () => {},
  useApi: (key: string | null, options?: unknown) => {
    h.options.push(options);
    return { data: undefined, error: undefined, isLoading: false, mutate: async () => { h.retries += 1; }, ...(key ? h.answer : {}) };
  },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
  usePathname: () => '/dashboard',
  useSearchParams: () => new URLSearchParams(''),
}));

const { BadgesGrid } = await import('@/components/BadgesGrid');
const { ChallengesGrid } = await import('@/components/ChallengesGrid');
const { default: CoreRunnersManager } = await import('@/components/CoreRunnersManager');
const { RunsBrowser } = await import('@/components/profile/RunsBrowser');
const { VolumeHistory } = await import('@/components/VolumeHistory');
const { AcademyCompliance } = await import('@/components/AcademyCompliance');
const { default: PodiumAdmin } = await import('@/app/(app)/dashboard/store/podium/admin/page');
const { default: CorePage } = await import('@/app/(app)/dashboard/core/page');
const { default: SurveysPage } = await import('@/app/(app)/dashboard/content/surveys/page');
const { Partners } = await import('@/components/club-numbers/Partners');
const { ThreadInbox } = await import('@/components/academy/ThreadInbox');
const { AcademyTrendChart } = await import('@/components/academy/AcademyTrendChart');

const fail = (status: number) => ({ error: Object.assign(new Error('boom'), { status }) });
const draw = (ui: ReactNode) => render(<NextIntlClientProvider locale="he" timeZone="Asia/Jerusalem" messages={he}>{ui}</NextIntlClientProvider>);
const text = () => document.body.textContent ?? '';
const weeks = [{ weekStart: '2030-01-06', km: 40, runs: 4, isCurrent: true }];

beforeEach(() => {
  h.answer = {}; h.options = []; h.retries = 0; h.fetchStatus = 500;
  vi.stubGlobal('fetch', async () => Response.json({}, { status: h.fetchStatus }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('a first read that failed', () => {
  const screens: Array<[string, () => ReactNode, string]> = [
    ['badges', () => <BadgesGrid athleteId="a1" />, he.profile.noBadgesYet],
    ['challenges', () => <ChallengesGrid athleteId="a1" />, he.profile.noChallengesActive],
    ['core runners', () => <CoreRunnersManager />, he.coreRunnersManager.title],
    ['runs of a week', () => <RunsBrowser athleteId="a1" weeks={weeks} />, he.profile.runsNoneInWeek],
    ['kilometres', () => <VolumeHistory athleteId="a1" />, he.volumeHistory.empty],
    ['academy compliance', () => <AcademyCompliance />, he.academyCompliance.emptyTitle],
    ['the podium round', () => <PodiumAdmin />, he.podiumManage.store],
    ['core perks', () => <CorePage />, he.corePerksPage.coreOnly],
    ['surveys', () => <SurveysPage />, he.contentHub.surveysNone],
    ['partner orders', () => <Partners />, he.clubPartners.emptyTitle],
    ['the academy trend', () => <AcademyTrendChart coachScope={false} />, '0%'],
  ];
  it.each(screens)('%s: says so and offers a retry', (_name, screen, emptyWords) => {
    h.answer = fail(500);
    const ui = draw(screen());
    expect(text()).not.toContain(emptyWords);
    fireEvent.click(ui.getAllByRole('button', { name: he.loadError.retry })[0]);
    expect(h.retries).toBeGreaterThan(0);
  });

  it('core perks: a refusal still says it is for core runners', () => {
    h.answer = fail(403);
    draw(<CorePage />);
    expect(text()).toContain(he.corePerksPage.coreOnly);
  });

  it('the academy chats: "try again" reads again', async () => {
    const ui = draw(<ThreadInbox />);
    await waitFor(() => expect(text()).toContain(he.threadInbox.loadError));
    let reads = 0;
    vi.stubGlobal('fetch', async () => { reads += 1; return Response.json({}, { status: 500 }); });
    fireEvent.click(ui.getByRole('button', { name: he.loadError.retry }));
    await waitFor(() => expect(reads).toBe(1));
  });
});

describe('a refresh that failed', () => {
  it('keeps the badges that were read', () => {
    h.answer = { ...fail(500), data: { badges: [], earnedCount: 0, totalCount: 0 } };
    const ui = draw(<BadgesGrid athleteId="a1" />);
    expect(ui.queryByRole('button', { name: he.loadError.retry })).toBeNull();
    expect(text()).toContain(he.profile.noBadgesYet);
  });
});

describe('another week or period', () => {
  it.each([
    ['runs of a week', () => <RunsBrowser athleteId="a1" weeks={weeks} />],
    ['kilometres', () => <VolumeHistory athleteId="a1" />],
    ['academy compliance', () => <AcademyCompliance />],
  ] as Array<[string, () => ReactNode]>)('%s: never shows the last one under the new heading', (_name, screen) => {
    draw(screen());
    expect(h.options).toContainEqual({ keepPreviousData: false });
  });
});
