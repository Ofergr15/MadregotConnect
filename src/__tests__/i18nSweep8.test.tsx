// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { ASSIGN_COACHES_LABEL, bidiNames } from '@/lib/academy/coach-picker';
import { VIEW_AS_SCENARIOS } from '@/lib/impersonation';

/**
 * i18n sweep 8 (after #926, #930, #957, #963, #975, #993, #1008): the run card in
 * ActivityFeed, the mobile BottomTabBar and its "More" sheet, the academy's CoachPairing
 * rows, the guided tour's TourOverlay and WeekBoard's group week. Their copy lives in
 * messages/{he,en}.json under `activityFeed`, `bottomTabBar`, `coachPairing`, `tourOverlay`
 * and `weekBoard`. Hebrew renders as before; English has no Hebrew left except what still
 * comes from lib (the view-as role names, "שיבוץ מאמנים", the tour's own steps).
 */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = he as unknown as Record<string, Ns>;
const EN = en as unknown as Record<string, Ns>;

const { apiData, nav, tourPrefs, tour } = vi.hoisted(() => ({
  apiData: { fn: ((_url: string) => undefined) as (url: string) => unknown },
  nav: { viewMode: 'coach' as string | null },
  tourPrefs: { on: false },
  tour: { s: { tour: 't', phase: 'step', index: 0, ended: null } as Record<string, unknown> },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
  usePathname: () => '/dashboard',
  useSearchParams: () => new URLSearchParams(),
}));
// Sheets load lazily (next/dynamic) in the app; here an open one is its body.
vi.mock('@/components/ui', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  Sheet: ({ open, children }: { open: boolean; children?: ReactNode }) => (open ? <div>{children}</div> : null),
}));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (url: string | null) => ({ data: url ? apiData.fn(url) : undefined, error: undefined, isLoading: false, mutate: async () => {} }),
}));
// BottomTabBar: a super user on the staff view, viewing as a coach, one new tab, three waiting.
vi.mock('@/lib/impersonation', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  useIsSuperUser: () => true,
  startViewAs: () => {},
  stopViewAs: () => {},
}));
vi.mock('@/lib/nav-items', async (o) => {
  const actual = await o<Record<string, unknown>>();
  const Icon = () => null;
  return {
    ...actual,
    useNavIdentity: () => ({
      ready: true, isStaffView: true, isSuper: true, viewMode: nav.viewMode, isOperator: false,
      effectiveRole: 'coach', isAthlete: false, previewRole: null, isAcademyMember: false, traineeV2: false, isClubManager: false,
    }),
    resolveNavItems: () => [
      { tab: 'dashboard', href: '/dashboard', labelKey: 'dashboard', icon: Icon },
      { tab: 'coach-tools', href: '/dashboard/coach-tools', labelKey: 'coachTools', icon: Icon },
    ],
  };
});
vi.mock('@/lib/coach-space/use-coach-space', () => ({ useCoachSpace: () => ({ bar: false }) }));
vi.mock('@/lib/tour/use-prefs', () => ({ useTourPrefs: () => ({ on: tourPrefs.on, ready: true, isSuper: true, prefs: {}, save: () => {} }) }));
vi.mock('@/components/onboarding/LiveTour', () => ({ startLiveTour: () => {} }));
vi.mock('@/lib/view-as-person', async (o) => ({ ...(await o<Record<string, unknown>>()), openViewAsChooser: () => {} }));
vi.mock('@/lib/role-views', async (o) => ({ ...(await o<Record<string, unknown>>()), getNewTabs: () => ['dashboard'], setNewTabs: () => {} }));
// ActivityFeed: the card's header and numbers only; the detail, badge and share sheet have their own copy.
vi.mock('@/components/activity/execution-context', () => ({ useExecutionSummary: () => null }));
vi.mock('@/components/activity/useActivityDetails', () => ({
  useActivityDetails: () => ({ details: null, loading: false, planned: null, plannedContinuous: null, verdict: null, load: () => {} }),
}));
vi.mock('@/components/activity/ExecutionBadge', () => ({ ExecutionBadge: () => null }));
vi.mock('@/components/activity/ActivityDetailBody', () => ({ ActivityDetailBody: () => null }));
vi.mock('@/components/ActivitySyncEditor', () => ({ ActivitySyncEditor: () => null }));
vi.mock('@/components/AthleteLink', () => ({ AthleteLink: ({ children }: { children?: ReactNode }) => <span>{children}</span> }));
// CoachPairing: the faces are pictures.
vi.mock('@/components/academy/CoachAvatarStack', () => ({ CoachAvatarStack: () => null }));
// TourOverlay: a two-step tour of its own; the store hands out the state set per test.
vi.mock('@/lib/tour/store', async (o) => ({ ...(await o<Record<string, unknown>>()), useTour: () => tour.s, dispatchTour: () => {} }));
vi.mock('@/lib/tour/coach-tour', () => ({
  TOURS: {
    t: {
      id: 't', name: 'Tour',
      steps: [
        { id: 'first', kind: 'see', target: 'spot', title: 'Step one', body: 'Body one' },
        { id: 'text', kind: 'do', target: 'spot', title: 'Step two', body: 'Body two' },
      ],
      opening: { emoji: '', title: '', body: '', points: [], cta: '', secondary: '' },
      closing: { emoji: '', title: '', body: '', points: [], cta: '', secondary: '' },
    },
  },
}));
// WeekBoard's group week: the hotspot dot is its own copy.
vi.mock('@/components/tour/Hotspot', () => ({ Hotspot: ({ children }: { children: ReactNode }) => <>{children}</> }));

const wrap = (locale: 'he' | 'en', node: ReactNode) => (
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>
);
const text = () => document.body.textContent ?? '';
/** The page's text with the given lib-owned words taken out, longest first. */
const without = (s: string, words: string[]) =>
  [...words].sort((a, b) => b.length - a.length).reduce((acc, w) => (w ? acc.split(w).join('') : acc), s);
const aria = (label: string) => document.querySelector(`[aria-label="${label}"]`);
const byText = (s: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(s));
const tr = (locale: 'he' | 'en', ns: string) => createTranslator({ locale, messages: locale === 'he' ? he : en, namespace: ns as never }) as unknown as (k: string, v?: Record<string, unknown>) => string;

afterEach(() => {
  cleanup();
  apiData.fn = () => undefined;
  nav.viewMode = 'coach';
  tourPrefs.on = false;
  tour.s = { tour: 't', phase: 'step', index: 0, ended: null };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each([
  ['activityFeed', 'components/ActivityFeed.tsx', 'ta', 5],
  ['bottomTabBar', 'components/BottomTabBar.tsx', 'tb', 6],
  ['coachPairing', 'components/academy/CoachPairing.tsx', 'tc', 3],
  ['tourOverlay', 'components/tour/TourOverlay.tsx', 't', 3],
  ['weekBoard', 'components/academy/book/WeekBoard.tsx', 'tg', 6],
])('%s copy', (ns, file, fn, min) => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(EN[ns]).sort()).toEqual(Object.keys(HE[ns]).sort());
  });
  it('keeps the keys sorted', () => {
    expect(Object.keys(HE[ns])).toEqual(Object.keys(HE[ns]).sort());
    expect(Object.keys(EN[ns])).toEqual(Object.keys(EN[ns]).sort());
  });
  it('every literal key the screen asks for is in he.json', () => {
    const src = readFileSync(`src/${file}`, 'utf8');
    const keys = [...src.matchAll(new RegExp(`\\b${fn}(?:\\.rich)?\\('([A-Za-z0-9_]+)'`, 'g'))].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(min);
    expect(keys.filter((k) => !(k in HE[ns]))).toEqual([]);
  });
  it('has no Hebrew left in English', () => {
    expect(Object.entries(EN[ns]).filter(([, v]) => HEBREW.test(v))).toEqual([]);
  });
  it('the file has no Hebrew outside comments', () => {
    const src = readFileSync(`src/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
    expect(src).not.toMatch(HEBREW);
  });
});

describe('the keys built at run time exist', () => {
  it('a name per weekday, Sunday first', () => {
    for (let d = 0; d < 7; d++) expect(EN.activityFeed[`day${d}`]).toBeTruthy();
    expect(HE.activityFeed.day0).toBe('יום ראשון');
    expect(HE.activityFeed.day6).toBe('שבת');
    expect(EN.activityFeed.day6).toBe('Saturday');
  });
  it('the strings with values', () => {
    expect(tr('he', 'bottomTabBar')('awaitingReply', { count: 3 })).toBe('3 מחכים לתשובה');
    expect(tr('en', 'bottomTabBar')('awaitingReply', { count: 3 })).toBe('3 waiting for a reply');
    expect(tr('he', 'weekBoard')('copied', { name: 'דנה' })).toBe('השבוע של המועדון נכתב ל־דנה — אפשר לערוך כל יום');
    expect(tr('he', 'weekBoard')('replaceWarning', { name: 'דנה' })).toBe('זה מחליף את השבוע שכבר נשלח ל־דנה.');
    expect(tr('en', 'weekBoard')('replaceWarning', { name: 'Dana' })).toBe('This replaces the week already sent to Dana.');
  });
});

// ── ActivityFeed ────────────────────────────────────────────────────────────

const RUN = {
  id: 'act1', athlete_id: 'a1', athlete_name: 'Dana Levi', garmin_activity_id: 1, activity_name: 'Run', activity_type: 'running',
  start_time: '2026-12-13T07:30:00', distance: 8000, duration: 2700, average_pace: 337, average_hr: null, max_hr: null,
  calories: null, elevation_gain: null, splits: null, laps: null,
} as never;

async function activityFeed(locale: 'he' | 'en', mine: boolean) {
  const { ActivityFeed } = await import('@/components/ActivityFeed');
  await act(async () => {
    render(wrap(locale, <ActivityFeed activities={[RUN]} syncing={false} myAthleteId={mine ? 'a1' : 'coach1'} isStaff={!mine} />));
  });
  return text();
}

describe('ActivityFeed', () => {
  beforeAll(async () => { await import('@/components/ActivityFeed'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await activityFeed('he', true);
    expect(t).toContain('יום ראשון');
    expect(t).toContain('שיתוף');
    expect(aria('שיתוף בפיד')).not.toBeNull();
    expect(aria('פתח באמצעות דף מלא')).not.toBeNull();
    expect(aria('שוחח עם המאמן')).not.toBeNull();
    expect(t).toContain('שוחח עם המאמן');
    cleanup();
    const staff = await activityFeed('he', false);
    expect(aria('שוחח עם הרץ')).not.toBeNull();
    expect(aria('שיתוף בפיד')).toBeNull();
    expect(staff).toContain('שוחח עם הרץ');
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await activityFeed('en', true);
    expect(t).toContain('Sunday');
    expect(aria('Share to the feed')).not.toBeNull();
    expect(aria('Open as a full page')).not.toBeNull();
    expect(t).toContain('Chat with the coach');
    expect(t).not.toMatch(HEBREW);
    cleanup();
    expect(await activityFeed('en', false)).toContain('Chat with the runner');
    expect(text()).not.toMatch(HEBREW);
  });
});

describe('ActivityFeed: the part of the day, the units and a nameless runner', () => {
  it.each([
    ['02:10', 'ריצת לילה', 'Night Run'],
    ['06:00', 'ריצת בוקר', 'Morning Run'],
    ['12:00', 'ריצת צהריים', 'Afternoon Run'],
    ['17:00', 'ריצת ערב', 'Evening Run'],
  ])('follow the language at %s', async (time, heLabel, enLabel) => {
    const run = { ...(RUN as object), athlete_name: '', elevation_gain: 120, start_time: `2026-12-13T${time}:00` } as never;
    const { ActivityFeed } = await import('@/components/ActivityFeed');
    render(wrap('he', <ActivityFeed activities={[run]} syncing={false} />));
    for (const s of [heLabel, 'לא ידוע', '8.0ק״מ', '5:37/ק״מ', '120מ׳']) expect(text()).toContain(s);
    expect(text()).not.toMatch(/km|Run|Unknown/);
    cleanup();
    render(wrap('en', <ActivityFeed activities={[run]} syncing={false} />));
    for (const s of [enLabel, 'Unknown', '8.0km', '5:37/km', '120m']) expect(text()).toContain(s);
    expect(text()).not.toMatch(HEBREW);
  });
});

describe('ActivityFeed: the kind of a run', () => {
  it.each([
    ['he', 'quality', 'איכות'], ['he', 'long', 'ארוכה'], ['he', 'easy', 'קלה'],
    ['en', 'quality', 'Quality'], ['en', 'long', 'Long run'], ['en', 'easy', 'Easy'],
  ] as const)('%s: the plan says %s, and the card says it in the words of the run page', async (locale, plan_kind, word) => {
    const { ActivityFeed } = await import('@/components/ActivityFeed');
    const run = { ...(RUN as object), distance: 21_300, activity_type: 'track_running', plan_kind } as never;
    render(wrap(locale, <ActivityFeed activities={[run]} syncing={false} />));
    expect([...document.querySelectorAll('span')].map((s) => s.textContent)).toContain(word);
    expect(text()).not.toContain('runType_');
  });
  it('the plan says nothing: the guess, as before', async () => {
    const { ActivityFeed } = await import('@/components/ActivityFeed');
    render(wrap('he', <ActivityFeed activities={[{ ...(RUN as object), distance: 21_300 } as never]} syncing={false} />));
    expect(text()).toContain('ריצה ארוכה');
  });
});

// ── BottomTabBar ────────────────────────────────────────────────────────────

async function bottomTabBar(locale: 'he' | 'en') {
  apiData.fn = (url) => (url === '/api/staff/attention' ? { total: 3, people: 3 } : undefined);
  const { BottomTabBar } = await import('@/components/BottomTabBar');
  await act(async () => { render(wrap(locale, <BottomTabBar />)); });
  const more = locale === 'he' ? HE.nav.more : EN.nav.more;
  await act(async () => { fireEvent.click(aria(more)!); });
  return text();
}

describe('BottomTabBar', () => {
  beforeAll(async () => { await import('@/components/BottomTabBar'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await bottomTabBar('he');
    expect(t).toContain('חדש');
    expect(aria('3 מחכים לתשובה')).not.toBeNull();
    expect(byText('סיור באפליקציה')).toBeTruthy();
    expect(byText('סיור מאמן (כבוי לכולם)')).toBeTruthy();
    expect(t).toContain('תצוגה כמשתמש');
    expect(byText('אדם…')).toBeTruthy();
    expect(byText('חזרה לתצוגה שלי')).toBeTruthy();
    cleanup();
    tourPrefs.on = true;
    nav.viewMode = null;
    const on = await bottomTabBar('he');
    expect(on).toContain('סיור מאמן');
    expect(on).not.toContain('(כבוי לכולם)');
    expect(byText('חזרה לתצוגה שלי')).toBeFalsy();
  });
  it('speaks English with no Hebrew left but the view-as role names', async () => {
    const t = await bottomTabBar('en');
    expect(t).toContain('New');
    expect(aria('3 waiting for a reply')).not.toBeNull();
    for (const s of ['App tour', 'Coach tour (off for everyone)', 'View as a user', 'A person…', 'Back to my view']) expect(t).toContain(s);
    expect(without(t, VIEW_AS_SCENARIOS.map((s) => s.label))).not.toMatch(HEBREW);
  });
});

// ── CoachPairing ────────────────────────────────────────────────────────────

const MEMBER = {
  athleteId: 'a1', name: 'Dana Levi', academyCoachId: 'c1', academyCoachName: 'Yoav Cohen',
  academyCoachIds: ['c1'], academyCoachNames: ['Yoav Cohen'], band: null, paceOffsetSec: null,
} as never;
const NO_COACH = { ...(MEMBER as object), academyCoachId: null, academyCoachName: null, academyCoachIds: [], academyCoachNames: [] } as never;

async function coachPairing(locale: 'he' | 'en', member: never) {
  const { CoachPairing } = await import('@/components/academy/CoachPairing');
  await act(async () => {
    render(wrap(locale, <CoachPairing member={member} bands={[]} canAssign onChanged={() => {}} onChangeCoach={() => {}} />));
  });
  return text();
}

describe('CoachPairing', () => {
  beforeAll(async () => { await import('@/components/academy/CoachPairing'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await coachPairing('he', MEMBER);
    expect(t).toContain('מאמנים');
    expect(t).toContain(bidiNames(['Yoav Cohen']));
    expect(t).toContain('לשנות');
    expect(t.split('שינוי').length - 1).toBe(2);
    cleanup();
    const none = await coachPairing('he', NO_COACH);
    expect(none).toContain('בלי מאמן');
    expect(none).toContain(ASSIGN_COACHES_LABEL);
  });
  it('speaks English with no Hebrew left but "שיבוץ מאמנים"', async () => {
    const t = await coachPairing('en', MEMBER);
    for (const s of ['Coaches', 'Change', 'Edit']) expect(t).toContain(s);
    expect(t).not.toMatch(HEBREW);
    cleanup();
    const none = await coachPairing('en', NO_COACH);
    expect(none).toContain('No coach');
    expect(without(none, [ASSIGN_COACHES_LABEL])).not.toMatch(HEBREW);
  });
});

// ── TourOverlay ─────────────────────────────────────────────────────────────

async function tourOverlay(locale: 'he' | 'en', index: number, onScreen: boolean) {
  tour.s = { tour: 't', phase: 'step', index, ended: null };
  if (onScreen) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      { top: 200, left: 40, width: 120, height: 44, bottom: 244, right: 160, x: 40, y: 200, toJSON: () => ({}) } as DOMRect,
    );
  }
  const { TourOverlay } = await import('@/components/tour/TourOverlay');
  await act(async () => { render(wrap(locale, <div><span data-tour="spot">spot</span><TourOverlay /></div>)); });
  return text();
}

describe('TourOverlay', () => {
  beforeAll(async () => { await import('@/components/tour/TourOverlay'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await tourOverlay('he', 0, false);
    expect(byText('דילוג')).toBeTruthy();
    expect(t).toContain('רגע, המסך נטען…');
    expect(byText('הבא')).toBeTruthy();
    cleanup();
    const doing = await tourOverlay('he', 1, true);
    expect(doing).toContain('Body two');
    expect(byText('✨ להקליד בשבילי דוגמה')).toBeTruthy();
    expect(doing).toContain('👆 לחצו על המקום המואר');
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await tourOverlay('en', 0, false);
    expect(byText('Skip')).toBeTruthy();
    expect(t).toContain('One moment, the screen is loading…');
    expect(byText('Next')).toBeTruthy();
    expect(t).not.toMatch(HEBREW);
    cleanup();
    const doing = await tourOverlay('en', 1, true);
    expect(byText('✨ Type an example for me')).toBeTruthy();
    expect(doing).toContain('👆 Tap the highlighted spot');
    expect(doing).not.toMatch(HEBREW);
  });
});

// ── WeekBoard: the group week ───────────────────────────────────────────────

async function groupWeek(locale: 'he' | 'en', ok: boolean) {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ results: [{ status: 'written' }] }), { status: ok ? 200 : 500 }));
  const { GroupWeek } = await import('@/components/academy/book/WeekBoard');
  const noop = () => {};
  await act(async () => {
    render(wrap(locale, <GroupWeek athleteId="a1" weekStart="2026-12-13" days={[{ date: '2026-12-15', name: 'Intervals' }]}
      today="2026-12-14" name="Dana" replaces onTake={noop} onDone={noop} />));
  });
  return text();
}

describe('WeekBoard group week', () => {
  beforeAll(async () => { await import('@/components/academy/book/WeekBoard'); }, 120_000);
  it('renders the Hebrew copy as before, through the replace confirmation', async () => {
    const t = await groupWeek('he', true);
    expect(t).toContain('השבוע של המועדון');
    expect(byText('לקחת ולהתאים ›')).toBeTruthy();
    await act(async () => { fireEvent.click(byText('שבוע שלם מהמועדון')!); });
    expect(text()).toContain('זה מחליף את השבוע שכבר נשלח ל־Dana.');
    expect(byText('ביטול')).toBeTruthy();
    await act(async () => { fireEvent.click(byText('להחליף')!); });
    expect(text()).toContain('השבוע של המועדון נכתב ל־Dana — אפשר לערוך כל יום');
    cleanup();
    await groupWeek('he', false);
    await act(async () => { fireEvent.click(byText('שבוע שלם מהמועדון')!); });
    await act(async () => { fireEvent.click(byText('להחליף')!); });
    expect(text()).toContain('לא הצליח — נסו שוב');
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await groupWeek('en', true);
    expect(t).toContain("The club's week");
    expect(byText('Take and adjust ›')).toBeTruthy();
    await act(async () => { fireEvent.click(byText('The whole week from the club')!); });
    expect(text()).toContain('This replaces the week already sent to Dana.');
    expect(byText('Cancel')).toBeTruthy();
    await act(async () => { fireEvent.click(byText('Replace')!); });
    expect(text()).toContain("The club's week was written for Dana — every day can be edited");
    expect(text()).not.toMatch(HEBREW);
  });
});
