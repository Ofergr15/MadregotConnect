// @vitest-environment happy-dom
/**
 * Item 135, the runner's own mark, and the row on the admin's home. The place in the club is the
 * PUBLIC result's: it is never printed as if it were the waiting time's.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isStaffOnlyPath, mayOpenStaffPage } from '@/lib/auth/staff-pages';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const h = vi.hoisted(() => ({ byUrl: {} as Record<string, unknown>, me: 'me', asked: [] as string[], on: true as boolean | null, home: false }));
// Monday weeks here, as with the switch off; the club's Sunday week is in weekSundayWeb.test.tsx.
vi.mock('@/lib/week-choice-client', async (orig) => ({ ...(await orig<object>()), useWeekPlan: () => false }));
vi.mock('@/lib/api', () => ({
  useApi: (url: string | null) => {
    if (url) h.asked.push(url);
    const k = Object.keys(h.byUrl).find((x) => url?.startsWith(x));
    return { data: k ? h.byUrl[k] : undefined, isLoading: false, mutate: async () => undefined };
  },
  apiHeaders: async () => ({}), apiFetcher: async () => ({}),
}));
vi.mock('@/lib/features/use-feature', () => {
  const read = (k: string) => (k === 'club_result_approval' ? h.on : false);
  return { useFeature: (k: string) => read(k) === true, useFeatureState: read, useFeatureKnown: read, useFeatures: () => ({ club_result_approval: h.on === true }), loadFeatures: async () => ({}) };
});
vi.mock('@/lib/nav-items', async (orig) => ({ ...(await orig<object>()), useNavIdentity: () => ({}), isAdminHome: () => h.home }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }) }));
vi.mock('@/components/week-setup/WeekSetupGlance', () => ({ WeekSetupGlance: () => null }));
vi.mock('@/components/podium/StoreAdminSection', () => ({ StoreRow: () => null }));
vi.mock('@/components/management/AcademyManagerSummary', () => ({ AcademyManagerSummary: () => null }));
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => h.me, readAthleteId: () => h.me }));
vi.mock('@/lib/impersonation', async (orig) => ({ ...(await orig<object>()), useIsSuperUser: () => false }));
vi.mock('@/components/BadgesGrid', () => ({ BadgesGrid: () => null }));
vi.mock('@/components/profile/ProfileActivityFeed', () => ({ ProfileActivityFeed: () => null }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'me', bucket: '10k' }), useRouter: () => ({ push: vi.fn(), back: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/x',
}));

const { PersonalRecords } = await import('@/components/PersonalRecords');
const { PrRecordList } = await import('@/components/profile/PrRecordList');
const { AthleteProfileBody } = await import('@/components/profile/AthleteProfileBody');
const { default: RecordPage } = await import('@/app/(app)/dashboard/teammate/[id]/records/[bucket]/page');
const { AdminAttention } = await import('@/components/admin/AdminAttention');
const { default: ManagePage } = await import('@/app/(app)/dashboard/coach-tools/page');
const { approvalsOf, ranksOfShownTimes } = await import('@/components/result-approvals/view');

afterEach(() => { cleanup(); h.byUrl = {}; h.me = 'me'; h.asked = []; h.on = true; h.home = false; localStorage.clear(); });
const draw = (el: React.ReactElement, locale: 'he' | 'en' = 'he') => {
  render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{el}</NextIntlClientProvider>);
  return document.body.textContent ?? '';
};
const best = { key: '10k', label: '10K', meters: 10000, seconds: 2150, date: '2026-12-26T06:30:00Z', activityName: 'Run', activityId: 'act' };
const waiting = { state: 'waiting', publicSeconds: 2280 };
const marks = () => document.querySelectorAll('[data-testid="approval-mark"]');

describe('PersonalRecords (statistics)', () => {
  it('own: the mark, outside the link to the run, with the explanation on tap', () => {
    h.byUrl['/api/athletes/prs'] = { distanceBests: [{ ...best, approval: waiting, clubRank: 7 }] };
    const text = draw(<PersonalRecords athleteId="me" />);
    expect(text).toContain('35:50');
    expect(text).toContain('ממתין לאישור');
    expect(text).toContain('בטבלת המועדון עכשיו: 38:00');
    expect(text).not.toContain('התוצאה שלך נשמרה');
    const b = screen.getByRole('button', { name: 'ממתין לאישור' });
    expect(b.closest('a')).toBeNull();
    fireEvent.click(b);
    expect(document.body.textContent).toContain('התוצאה שלך נשמרה');
  });
  it("somebody else's: nothing, also when the server sent it to an admin", () => {
    h.me = 'admin';
    h.byUrl['/api/athletes/prs'] = { distanceBests: [{ ...best, approval: waiting }] };
    draw(<PersonalRecords athleteId="me" />);
    expect(marks()).toHaveLength(0);
  });
  it.each([['not_in_table', 'לא נכנס לטבלת המועדון', 'Not in the club table'], ['private', 'הריצה מסומנת רק אני', 'marked "Only me"']])('%s', (state, inHe, inEn) => {
    h.byUrl['/api/athletes/prs'] = { distanceBests: [{ ...best, approval: { state, publicSeconds: null } }] };
    expect(draw(<PersonalRecords athleteId="me" />)).toContain(inHe);
    cleanup();
    expect(draw(<PersonalRecords athleteId="me" />, 'en')).toContain(inEn);
  });
  it('no approval, null, or a state we have no words for: as before', () => {
    for (const approval of [undefined, null, { state: 'other', publicSeconds: 1 }]) {
      h.byUrl['/api/athletes/prs'] = { distanceBests: [{ ...best, approval }] };
      draw(<PersonalRecords athleteId="me" />);
      expect(marks()).toHaveLength(0);
      cleanup();
    }
  });
});

describe('PrRecordList (profile)', () => {
  const list = (approvals?: ReturnType<typeof approvalsOf>) => (
    <PrRecordList athleteId="me" prs={[best]} history={{}} year="2026" yearBests={{}} ranks={{ '10k': { rank: 7, of: 40 } }} approvals={approvals} today="2026-12-27" />
  );
  it('waiting: the place is written with the public time, not as a pill beside the new one', () => {
    const text = draw(list({ '10k': waiting }));
    expect(text).toContain('בטבלת המועדון עכשיו: 38:00, מקום 7');
    expect(screen.queryByLabelText('מקום 7 מתוך 40 בטבלת המועדון')).toBeNull();
  });
  it('waiting with no public result: no place at all', () => {
    expect(draw(list({ '10k': { state: 'waiting', publicSeconds: null } }))).not.toContain('7');
  });
  it('nothing waits: the pill as before', () => {
    draw(list());
    expect(screen.getByLabelText('מקום 7 מתוך 40 בטבלת המועדון')).toBeTruthy();
    expect(marks()).toHaveLength(0);
  });
});

describe('the profile', () => {
  const buckets = [{ key: '10k', label: '', meters: 10000, entries: [{ athleteId: 'x', seconds: 2000 }, { athleteId: 'me', seconds: 2280 }] }];
  const fill = () => {
    h.byUrl['/api/athletes/prs'] = { distanceBests: [{ key: '10k', approval: waiting }] };
    h.byUrl['/api/athletes/me/stats'] = { prs: [best], weeks: [], recentRuns: [] };
    h.byUrl['/api/club/records'] = { buckets };
  };
  it('own: marked on the records tab', () => {
    fill();
    draw(<AthleteProfileBody athleteId="me" variant="owner" />);
    fireEvent.click(screen.getByRole('tab', { name: he.profile.tabPrs }));
    expect(marks()).toHaveLength(1);
    expect(document.body.textContent).toContain('38:00, מקום 2');
  });
  it("a teammate's: never asked for, never drawn", () => {
    fill();
    draw(<AthleteProfileBody athleteId="me" variant="peer" />);
    fireEvent.click(screen.getByRole('tab', { name: he.profile.tabPrs }));
    expect(marks()).toHaveLength(0);
    expect(h.asked.some((u) => u.startsWith('/api/athletes/prs'))).toBe(false);
  });
  it.each([[false, 1], [null, 0]])('switch %s: the records tab does not ask for the marks and draws none', (on, places) => {
    fill(); h.on = on;
    draw(<AthleteProfileBody athleteId="me" variant="owner" />);
    fireEvent.click(screen.getByRole('tab', { name: he.profile.tabPrs }));
    expect(h.asked.some((u) => u.startsWith('/api/athletes/prs'))).toBe(false);
    expect(marks()).toHaveLength(0);
    // Off: the place in the club table as before this item. Not known: left out, its table time is slower than the one shown.
    expect(screen.queryAllByLabelText('מקום 2 מתוך 2 בטבלת המועדון')).toHaveLength(places);
  });
  it('until the marks are known, a place of a slower table time is left out', () => {
    const ranks = { '10k': { rank: 2, of: 2 } };
    const ask = (known: boolean, seconds: number) => ranksOfShownTimes(ranks, known, [{ key: '10k', seconds }], buckets as never, 'me');
    expect(ask(false, 2150)).toEqual({});
    expect(ask(false, 2280)).toEqual(ranks);
    expect(ask(true, 2150)).toEqual(ranks);
  });
});

describe("one record's own page", () => {
  const fill = () => {
    h.byUrl['/api/athletes/prs'] = { distanceBests: [{ key: '10k', approval: waiting }] };
    h.byUrl['/api/athletes/me/stats'] = { prs: [best], prHistory: { '10k': [] } };
  };
  it('own', () => { fill(); expect(draw(<RecordPage />)).toContain('ממתין לאישור'); });
  it('switch off: not asked for, no mark', () => {
    fill(); h.on = false;
    draw(<RecordPage />);
    expect(marks()).toHaveLength(0);
    expect(h.asked.some((u) => u.startsWith('/api/athletes/prs'))).toBe(false);
  });
  it("somebody else's", () => {
    fill(); h.me = 'other';
    draw(<RecordPage />);
    expect(marks()).toHaveLength(0);
    expect(h.asked.some((u) => u.startsWith('/api/athletes/prs'))).toBe(false);
  });
});

describe('the row on the admin home', () => {
  const href = () => document.querySelector('a[href="/dashboard/result-approvals"]');
  const home = (resultApprovals?: number | null) => {
    h.byUrl['/api/admin/overview'] = { attention: { pendingRegistrations: 0, openReports: 0, unfinishedOnboarding: 0, nextWeekStart: '2026-12-27', nextWeekPublished: true, resultApprovals } };
    draw(<AdminAttention compact />);
  };
  it('shows the number and opens the page', () => {
    home(3);
    expect(href()?.textContent).toContain('תוצאות ממתינות לאישור');
    expect(href()?.textContent).toContain('3');
  });
  it.each([[null], [0], [undefined]])('%s: no row', (n) => { home(n); expect(href()).toBeNull(); });
});

describe('the row in ניהול', () => {
  const row = () => document.querySelectorAll('a[href="/dashboard/result-approvals"]');
  const as = async (role: string) => {
    localStorage.setItem('athlete_email', 'someone@example.com');
    h.byUrl['/api/auth/me'] = { role, roles: [role] };
    draw(<ManagePage />);
    await act(async () => {});
  };
  it.each([[true], [false]])('an admin, short page %s: there while the switch is on', async (home) => {
    h.home = home;
    await as('admin');
    expect(row()).toHaveLength(1);
    expect(row()[0].textContent).toContain('תוצאות ממתינות לאישור');
  });
  it.each([[true, false], [false, false], [true, null], [false, null]])('an admin, short page %s, switch %s: no row', async (home, on) => {
    h.home = home; h.on = on;
    await as('admin');
    expect(document.querySelector('a[href="/dashboard/control-room"]')).not.toBeNull();
    expect(row()).toHaveLength(0);
  });
  it.each([['coach'], ['academy_coach'], ['academy_manager']])('%s: no row with the switch on', async (role) => {
    await as(role);
    expect(document.querySelector('a[href="/dashboard/settings"]')).not.toBeNull();
    expect(row()).toHaveLength(0);
  });
});

describe('the staff lock', () => {
  it('a runner who types the address is told it is for the staff', () => {
    expect(isStaffOnlyPath('/dashboard/result-approvals')).toBe(true);
    expect(mayOpenStaffPage({ role: 'runner' }, '/dashboard/result-approvals')).toBe(false);
  });
});
