// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { AREAS, AREA_TITLE, subTabsOf } from '@/lib/academy/areas';
import { dayWord, shortDate } from '@/lib/stories/area';
import { fromLibrarySteps } from '@/lib/academy/book-steps';
import { KIND_REQUIRED_TEXT } from '@/lib/academy/kind-choice';
import { easy, reps } from '@/app/preview/academy-book/fixtures';
import type { PodiumProduct, PodiumRound } from '@/lib/podium/model';

/**
 * i18n sweep 5 (after #926, #930, #957, #963): StoryPerson, AcademyShell, the book's
 * AdjustScreen, FirstRunFlow, club-numbers' Partners and the podium's ReceivePanels. Their copy
 * lives in messages/{he,en}.json under `storyPerson`, `academyShell`, `academyAdjust`,
 * `firstRunFlow`, `clubPartners` and `podiumReceive`. Hebrew renders as before; English has no
 * Hebrew left except what still comes from lib (the academy's area and tab names, the story
 * hub's day words, the book's "pick a type" line).
 */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = he as unknown as Record<string, Ns>;
const EN = en as unknown as Record<string, Ns>;

const { stub, apiData, homeSquare } = vi.hoisted(() => {
  const nothing = () => null;
  return {
    /** Every component a module exports drawn as nothing; hooks, helpers and constants kept. */
    stub: (mod: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(mod).map(([k, v]) => [k, typeof v === 'function' && /^[A-Z]/.test(k) ? nothing : v])),
    apiData: { fn: ((_url: string) => undefined) as (url: string) => unknown },
    homeSquare: { key: 'notRun' as string },
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
  usePathname: () => '/dashboard',
  useSearchParams: () => new URLSearchParams(),
}));
// Sheets load lazily (next/dynamic) in the app; here an open one is its title and its body.
vi.mock('@/components/ui', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  Sheet: ({ open, title, children }: { open: boolean; title?: ReactNode; children?: ReactNode }) => (open ? <div><h2>{title}</h2>{children}</div> : null),
}));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (url: string | null) => ({ data: url ? apiData.fn(url) : undefined, error: undefined, isLoading: false, mutate: async () => {} }),
}));

// AcademyShell's areas, sheets and screens: each has its own copy and fetches, out of scope.
vi.mock('@/components/academy/AcademyHome', async (o) => ({
  ...stub(await o()),
  AcademyHome: ({ onSquare }: { onSquare: (k: string) => void }) => (
    <button type="button" data-testid="square" onClick={() => onSquare(homeSquare.key)}>square</button>
  ),
}));
vi.mock('@/components/academy/WeeklyReview', async (o) => stub(await o()));
vi.mock('@/components/AcademyPlanComposer', async (o) => stub(await o()));
vi.mock('@/components/AcademyResults', async (o) => stub(await o()));
vi.mock('@/components/AcademySettings', async (o) => stub(await o()));
vi.mock('@/components/AcademyRegistrations', async (o) => stub(await o()));
vi.mock('@/components/academy/AcademyMembers', async (o) => stub(await o()));
vi.mock('@/components/academy/AcademyThreads', async (o) => stub(await o()));
vi.mock('@/components/academy/WatchDispatch', async (o) => stub(await o()));
vi.mock('@/components/academy/CandidateFunnel', async (o) => stub(await o()));
vi.mock('@/components/academy/WorkoutBook', async (o) => stub(await o()));
vi.mock('@/components/academy/TestRegistry', async (o) => stub(await o()));
vi.mock('@/components/academy/AcademyPayments', async (o) => stub(await o()));
vi.mock('@/components/academy/TestBoard', async (o) => stub(await o()));
vi.mock('@/components/academy/MemberSheet', async (o) => stub(await o()));
vi.mock('@/components/academy/ManageMembersSheets', async (o) => stub(await o()));
vi.mock('@/components/academy/AcademyAdmin', async (o) => stub(await o()));
vi.mock('@/components/academy/AcademyQuickSheets', async (o) => stub(await o()));
vi.mock('@/components/academy/CoachesBoard', async (o) => stub(await o()));
vi.mock('@/components/academy/tools/PaceSuggestionScreen', async (o) => stub(await o()));
vi.mock('@/components/academy/tools/MissedWeekScreen', async (o) => stub(await o()));
vi.mock('@/components/academy/tools/CopyWeekFlow', async (o) => stub(await o()));
vi.mock('@/components/academy/readiness/ReadinessBoard', async (o) => stub(await o()));
vi.mock('@/components/academy/readiness/TraineeReadiness', async (o) => stub(await o()));
vi.mock('@/components/academy/PlansWeekStatus', async (o) => stub(await o()));
vi.mock('@/components/academy/completion/CompletionScreen', async (o) => stub(await o()));
vi.mock('@/components/academy/completion/TraineeDetailsForm', async (o) => stub(await o()));
vi.mock('@/components/academy/completion/CompletionEntry', async (o) => stub(await o()));
vi.mock('@/components/academy/MigrationBoard', async (o) => stub(await o()));
vi.mock('@/components/academy/MigrationEntry', async (o) => stub(await o()));
vi.mock('@/components/academy/AcademyImportFlow', async (o) => stub(await o()));
vi.mock('@/components/tour/CoachTourOffer', async (o) => stub(await o()));
// StoryPerson's previews of the feed, the circle and the lock screen: their own copy.
vi.mock('@/components/publish/PublishPreview', async (o) => stub(await o()));
vi.mock('@/components/birthday/BirthdayPrep', async (o) => stub(await o()));
vi.mock('@/components/stories/WatchWeekStory', async (o) => stub(await o()));
// FirstRunFlow's gates and the iPhone popup picture.
vi.mock('@/lib/install/v2', () => ({ useOnboardingV2: () => true }));
vi.mock('@/lib/onboarding/use-onboarding', () => ({ ONBOARDING_KEY: '/api/onboarding', useOnboarding: () => ({ data: undefined }) }));
vi.mock('@/components/onboarding/InstallStepProvider', () => ({ useInstallStep: () => ({ answered: true }) }));
vi.mock('@/components/install/IosPermissionPreview', () => ({ IosPermissionPreview: () => null }));
vi.mock('@/lib/install/use-computer', () => ({ useIsComputer: () => false }));
vi.mock('@/lib/onboarding/track', () => ({ trackOnb: () => {} }));
// The podium's product pictures and steppers.
vi.mock('@/components/podium/parts', async (o) => stub(await o()));
vi.mock('@/components/podium/CsvDownload', () => ({ CsvDownload: ({ children }: { children: ReactNode }) => <span>{children}</span> }));

const wrap = (locale: 'he' | 'en', node: ReactNode) => (
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>
);
const text = () => document.body.textContent ?? '';
/** The page's text with the given lib-owned words taken out, longest first. */
const without = (s: string, words: string[]) =>
  [...words].sort((a, b) => b.length - a.length).reduce((acc, w) => (w ? acc.split(w).join('') : acc), s);
const aria = (label: string) => document.querySelector(`[aria-label="${label}"]`);
/** Between two renders in one test: unmount, and forget the shell's history entry. */
const reset = () => { cleanup(); window.history.replaceState(null, ''); };

// The shell keeps its screen in history.state; each test starts from a fresh entry.
afterEach(() => { cleanup(); apiData.fn = () => undefined; homeSquare.key = 'notRun'; window.history.replaceState(null, ''); });

describe.each([
  ['storyPerson', 'components/stories/StoryPerson.tsx', 't', 35],
  ['academyShell', 'components/academy/AcademyShell.tsx', 't', 25],
  ['academyAdjust', 'components/academy/book/AdjustScreen.tsx', 't(?:a)?', 25],
  ['firstRunFlow', 'components/onboarding/FirstRunFlow.tsx', 't', 35],
  ['clubPartners', 'components/club-numbers/Partners.tsx', 't', 25],
  ['podiumReceive', 'components/podium/ReceivePanels.tsx', 't', 30],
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
    const known = (k: string) => k in HE[ns] || (ns === 'academyAdjust' && k in HE.workoutBook);
    expect(keys.length).toBeGreaterThan(min);
    expect(keys.filter((k) => !known(k))).toEqual([]);
  });
  it('has no Hebrew left in English', () => {
    expect(Object.entries(EN[ns]).filter(([, v]) => HEBREW.test(v))).toEqual([]);
  });
});

describe('the keys built at run time exist', () => {
  it('a title per story, a label per duration and per placement', () => {
    for (const f of ['birthday', 'weekly', 'annual']) expect(HE.storyPerson[`title_${f}`]).toBeTruthy();
    for (const d of ['1', '3', '7', 'manual']) expect(HE.storyPerson[`duration_${d}`]).toBeTruthy();
    for (const p of ['feed', 'circle', 'both']) expect(HE.storyPerson[`placement_${p}`]).toBeTruthy();
  });
  it('a label per home square, per recovery mode, per share status and per month', () => {
    for (const k of ['onPlan', 'behind', 'notRun']) expect(HE.academyShell[`filter_${k}`]).toBeTruthy();
    for (const k of ['walk', 'jog', 'stand']) expect(HE.academyAdjust[`mode_${k}`]).toBeTruthy();
    for (const k of ['delivered', 'partial', 'ready']) expect(HE.podiumReceive[`status_${k}`]).toBeTruthy();
    for (let m = 1; m <= 12; m++) {
      expect(HE.clubPartners[`month_${m}`]).toBeTruthy();
      expect(HE.clubPartners[`monthShort_${m}`]).toBeTruthy();
    }
    expect(HE.clubPartners.month_3).toBe('מרץ');
    expect(HE.clubPartners.monthShort_1).toBe('ינו׳');
  });
});

// ── StoryPerson ─────────────────────────────────────────────────────────────

const PERSON = {
  name: 'Dana Levi', avatarUrl: null, state: 'all', today: '2026-12-16', pushed: false,
  effective: { on: true, reason: null, publishAt: '2026-12-19T10:00:00Z', until: '2026-12-20T10:00:00Z', displayDays: 1, feedPost: false, placement: 'both', sendPush: true, manualUntil: false },
  settings: { feed_post: false, send_push: true },
  push: { title: 'Your week', body: 'Body' },
  instance: null,
};

async function storyPerson(locale: 'he' | 'en', feature: 'weekly' | 'birthday' = 'weekly') {
  apiData.fn = (url) => (url.startsWith('/api/admin/stories/person') ? PERSON : undefined);
  const { StoryPerson } = await import('@/components/stories/StoryPerson');
  render(wrap(locale, <StoryPerson feature={feature} athleteId="a1" period="2026-12-19" backHref="/dashboard/stories" />));
  return text();
}

describe('StoryPerson', () => {
  beforeAll(async () => { await import('@/components/stories/StoryPerson'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await storyPerson('he');
    expect(t).toContain('‹ סיכום שבועי');
    expect(t).toContain('▶ לצפות בסטורי של Dana');
    expect(t).toContain('התראה לDana');
    expect(t).toContain('לא לשלוח לDana הפעם');
    cleanup();
    const b = await storyPerson('he', 'birthday');
    expect(b).toContain('‹ יום הולדת');
    expect(b).toContain('איפה זה מופיע');
    expect(b).toContain('כמה זמן');
    expect(b).toContain('לא לשלוח לDana השנה');
  });
  it('speaks English with no Hebrew left but the hub\'s day words', async () => {
    const t = await storyPerson('en');
    expect(t).toContain('‹ Weekly summary');
    expect(t).toContain("▶ Watch Dana's story");
    expect(t).toContain("Don't send to Dana this time");
    const lib = [dayWord('2026-12-19', '2026-12-16'), shortDate('2026-12-19'), dayWord('2026-12-19', '2026-12-16').split(' ')[0]];
    expect(without(t, lib)).not.toMatch(HEBREW);
    cleanup();
    const b = await storyPerson('en', 'birthday');
    expect(b).toContain('Where it shows');
    expect(b).toContain("Don't send to Dana this year");
    expect(without(b, lib)).not.toMatch(HEBREW);
  });
});

// ── AcademyShell ────────────────────────────────────────────────────────────

const member = (id: string, name: string, over: object = {}) => ({
  athleteId: id, name, approved: true, weekRuns: 2, weekKm: 20, attention: [], avatarUrl: null, band: null,
  academyCoachId: 'c1', academyCoachIds: ['c1'], academyCoachNames: ['Dana Levi'], hasPersonalPlan: true, hasGarmin: true,
  plannedCount: 3, completedCount: 2, daysSinceActivity: 1, ...over,
});
const MEMBERS = {
  weekStart: '2026-12-13', scope: 'academy',
  members: [
    member('a', 'Noa Barak'),
    member('b', 'Yoav Cohen', { weekRuns: 0, daysSinceActivity: 9 }),
    member('c', 'Raz Kedem', { weekRuns: 0, daysSinceActivity: null }),
    member('d', 'Tal Or', { plannedCount: 0, weekRuns: 4 }),
  ],
  groups: [], bands: [],
  coaches: [{ coachId: 'c1', coachName: 'Dana Levi', trainees: 4 }, { coachId: 'c2', coachName: 'Avi Ron', trainees: 0 }],
  team: { members: 4, approved: 4, activeThisWeek: 2, weekKm: 80, completionRate: 0.7 },
  pending: { registrations: 3, results: 0 },
};
const HOME = { funnel: { live: 5, forms: [], stuck: [] }, approvals: [], today: null, weeks: [], month: { joined: 0, left: 0 } };

async function shell(locale: 'he' | 'en', linkTab: string | null = null, isManager = true) {
  apiData.fn = (url) => (url.startsWith('/api/academy/members?') ? MEMBERS : url.startsWith('/api/academy/home') ? HOME
    : url.startsWith('/api/academy/threads/inbox') ? { rows: [], counts: { awaiting_reply: 0 } } : undefined);
  const { AcademyShell } = await import('@/components/academy/AcademyShell');
  render(wrap(locale, <AcademyShell isManager={isManager} scopeCoach={false} canEditRoles={false} canViewAs={false} myAthleteId={null} linkTab={linkTab} linkThread={null} />));
  return text();
}
const LIB_WORDS = [...AREAS.map((a) => a.label), ...Object.values(AREA_TITLE), ...subTabsOf('people', true).map((s) => s.label)];

describe('AcademyShell', () => {
  // The shell's module graph is large: load it once, outside the 5 s of the first test.
  beforeAll(async () => { await import('@/components/academy/AcademyShell'); }, 120_000);
  it('the people area: the counts under the title, in Hebrew as before', async () => {
    const t = await shell('he', 'people');
    expect(t).toContain('4 מתאמנים · 5 מועמדים · 2 מאמנים');
    expect(aria('חיפוש')).not.toBeNull();
    expect(aria('פעולה מהירה')).not.toBeNull();
    expect(aria('אזורי האקדמיה')).not.toBeNull();
  });
  it('a plain coach sees the trainees count alone', async () => {
    const t = await shell('he', 'people', false);
    expect(t).toContain('4 מתאמנים');
    expect(t).not.toContain('מועמדים ·');
  });
  it('the home, then a square: the filtered list and the way back home', async () => {
    const t0 = await shell('he');
    expect(t0).toMatch(/השבוע \d/);
    act(() => { fireEvent.click(document.querySelector('[data-testid="square"]')!); });
    const t = text();
    expect(t).toContain('‹ חזרה לבית');
    expect(t).toContain('השבוע:');
    expect(t).toContain('לא רצו');
    expect(t).toContain('כל המתאמנים');
    expect(t).toContain('לא רץ 9 ימים');
    expect(t).toContain('לא רץ השבוע');
  });
  it('the on-plan square: done of planned, or the runs', async () => {
    homeSquare.key = 'onPlan';
    await shell('he');
    act(() => { fireEvent.click(document.querySelector('[data-testid="square"]')!); });
    expect(text()).toContain('2/3 השבוע');
    expect(text()).toContain('4 ריצות השבוע');
  });
  it('an empty square says so', async () => {
    homeSquare.key = 'behind';
    await shell('he');
    act(() => { fireEvent.click(document.querySelector('[data-testid="square"]')!); });
    expect(text()).toContain('אין אף אחד כאן השבוע');
  });
  it('the candidates: the new joining forms, and the manage screens behind the ⚙', async () => {
    expect(await shell('he', 'funnel')).toContain('3 טפסי הצטרפות חדשים למועדון');
    reset();
    const t = await shell('he', 'payments');
    expect(t).toContain('תשלומים');
    expect(t).toContain('ניהול האקדמיה');
    expect(aria('חזרה לבית')).not.toBeNull();
  });
  it('the conversations: none waiting says "all"', async () => {
    expect(await shell('he', 'threads')).toContain('כל השיחות');
  });
  it('speaks English with no Hebrew left but the area and tab names', async () => {
    let t = await shell('en', 'people');
    expect(t).toContain('4 trainees · 5 candidates · 2 coaches');
    expect(aria('Search')).not.toBeNull();
    expect(without(t, LIB_WORDS)).not.toMatch(HEBREW);
    reset();
    await shell('en');
    act(() => { fireEvent.click(document.querySelector('[data-testid="square"]')!); });
    t = text();
    expect(t).toContain('‹ Back home');
    expect(t).toContain("Didn't run");
    expect(t).toContain('No run for 9 days');
    expect(t).toContain('No run this week');
    expect(without(t, LIB_WORDS)).not.toMatch(HEBREW);
    reset();
    expect(await shell('en', 'funnel')).toContain('3 new club joining forms');
    reset();
    expect(await shell('en', 'threads')).toContain('All conversations');
  });
});

// ── AdjustScreen ────────────────────────────────────────────────────────────

const MODEL = fromLibrarySteps([easy(2000), reps(6, 800, 'interval'), easy(1500, 3, 'cooldown')])!;
const ORIGINAL = fromLibrarySteps([easy(2000), reps(5, 800, 'interval'), easy(1500, 3, 'cooldown')])!;

async function adjust(locale: 'he' | 'en') {
  const { AdjustScreen } = await import('@/components/academy/book/AdjustScreen');
  const draft = { source: 'book' as const, name: '6 × 800', notes: null, entryId: null, kind: 'intervals' as const, original: ORIGINAL, model: MODEL, steps: [] };
  render(wrap(locale, <AdjustScreen draft={draft} thresholdSec={270} traineeName="Noa Barak" dayLabel="Tuesday" sending={false} sendError={null} onCancel={() => {}} onChange={() => {}} onSend={() => {}} />));
  return text();
}

describe('AdjustScreen', () => {
  beforeAll(async () => { await import('@/components/academy/book/AdjustScreen'); }, 120_000);
  it('the glance and the new version, in Hebrew as before', async () => {
    const t = await adjust('he');
    expect(t).toContain('חימום');
    expect(t).toContain('עיקר');
    expect(t).toContain('שחרור');
    expect(t).toMatch(/6 × 800 מ׳ ב־\d:\d\d/);
    expect(t).toContain('ק״מ · ');
    expect(t).toContain('＋ לשמור כגרסה חדשה בספר');
    act(() => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent?.includes('לשמור כגרסה'))!); });
    expect(text()).toContain('גרסה חדשה בספר');
    expect(text()).toContain('שם האימון');
    expect(text()).toContain('שמירה בספר');
    expect(([...document.querySelectorAll('[aria-label="שם האימון"]')].at(-1) as HTMLInputElement | undefined)?.value).toMatch(/^6 × 800 מ׳ ב־\d:\d\d$/);
  });
  it('speaks English with no Hebrew left but the "pick a type" line', async () => {
    const t = await adjust('en');
    expect(t).toContain('Warm-up');
    expect(t).toContain('Main set');
    expect(t).toMatch(/6 × 800 m at \d:\d\d/);
    expect(t).toContain('＋ Save as a new version in the book');
    act(() => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Save as a new'))!); });
    expect(text()).toContain('New version in the book');
    expect(([...document.querySelectorAll('[aria-label="Workout name"]')].at(-1) as HTMLInputElement | undefined)?.value).toMatch(/^6 × 800 m at \d:\d\d$/);
    expect(without(text(), [KIND_REQUIRED_TEXT])).not.toMatch(HEBREW);
  });
});

// ── FirstRunFlow ────────────────────────────────────────────────────────────

async function firstRun(locale: 'he' | 'en', stage: 'welcome' | 'push' | 'pushDone' | 'pushBlocked') {
  const { FirstRunFlow } = await import('@/components/onboarding/FirstRunFlow');
  render(wrap(locale, <FirstRunFlow previewStage={stage} />));
  return text();
}

describe('FirstRunFlow', () => {
  beforeAll(async () => { await import('@/components/onboarding/FirstRunFlow'); }, 120_000);
  it('every screen in Hebrew as before', async () => {
    const w = await firstRun('he', 'welcome');
    expect(w).toContain('נועה, ברוכים הבאים');
    expect(w).toContain('למדרגות, מועדון הריצה שלכם');
    expect(w).toContain('סיור של דקה');
    expect(w).toContain('עוד דבר אחד קטן, ומתחילים לרוץ');
    expect(w).toContain('יאללה, מתחילים');
    expect(aria('ברוכים הבאים')).not.toBeNull();
    cleanup();
    const p = await firstRun('he', 'push');
    expect(p).toContain('שהמאמן יוכל לכתוב לכם');
    expect(p).toContain('הפעלת התראות');
    expect(p).toContain('אחר כך');
    expect(aria('שלב 1 מתוך 2')).not.toBeNull();
    cleanup();
    const d = await firstRun('he', 'pushDone');
    expect(d).toContain('מעולה, ההתראות פעילות');
    expect(d).toContain('לסיור קצר באפליקציה');
    expect(d).toContain('👋 ככה תשמעו מהמאמן ומהקבוצה');
    cleanup();
    const b = await firstRun('he', 'pushBlocked');
    expect(b).toContain('ההתראות כבויות בטלפון');
    expect(b).toContain('הגדרות ← מדרגות ← הודעות ← לאפשר הודעות');
  });
  it('speaks English with no Hebrew left', async () => {
    for (const stage of ['welcome', 'push', 'pushDone', 'pushBlocked'] as const) {
      const t = await firstRun('en', stage);
      expect(t).not.toMatch(HEBREW);
      cleanup();
    }
    expect(await firstRun('en', 'welcome')).toContain('Noa, welcome');
    expect(text()).toContain('One more small thing, and we start running');
  });
  it('counts the steps left with a plural', () => {
    const { countLine } = HE.firstRunFlow;
    expect(countLine).toContain('=1 {עוד דבר אחד קטן, ומתחילים לרוץ}');
    expect(countLine).toContain('other {עוד # דברים קטנים, ומתחילים לרוץ}');
  });
});

// ── Partners ────────────────────────────────────────────────────────────────

const ORDERS = [
  { partner: 'Shoes4U', via: 'Shopify', order_number: 'A-100', amount: 420, ordered_at: '2026-12-10T09:00:00Z' },
  { partner: 'Shoes4U', via: 'Shopify', order_number: 'A-99', amount: 180, ordered_at: '2026-11-03T09:00:00Z' },
];
const SUMMARY = {
  total: 600, count: 2, avg: 300, since: '2026-11-03T09:00:00Z',
  months: [{ month: '2026-11', count: 1, amount: 180 }, { month: '2026-12', count: 1, amount: 420 }],
  partners: [{ partner: 'Shoes4U', via: 'Shopify', count: 2, amount: 600 }, { partner: 'Gear', via: null, count: 1, amount: 50 }],
  recent: ORDERS, orders: ORDERS,
};

async function partners(locale: 'he' | 'en') {
  apiData.fn = (url) => (url === '/api/admin/partner-orders' ? SUMMARY : undefined);
  const { Partners } = await import('@/components/club-numbers/Partners');
  render(wrap(locale, <Partners />));
  return text();
}

describe('Partners', () => {
  beforeAll(async () => { await import('@/components/club-numbers/Partners'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await partners('he');
    expect(t).toContain('רכישות שהמדרגות הביאו · מאז נובמבר 2026');
    expect(t).toContain('הזמנות עם הקוד');
    expect(t).toContain('השיא: דצמ׳ 2026 — 1 הזמנות, ₪420');
    expect(t).toContain('דצמבר 2026');
    expect(t).toContain('2 הזמנות דרך Shopify · דיווח אוטומטי');
    expect(t).toContain('1 הזמנות · דיווח אוטומטי');
    expect(t).toContain('SAYSKY · Podium · LIFT · Alpha Sport · PhysyoutLV · וולנס');
    expect(t).toContain('ייצוא ל-CSV');
    expect(aria('נוב׳ 2026')).not.toBeNull();
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await partners('en');
    expect(t).toContain('since November 2026');
    expect(t).toContain('Best: Dec 2026 — 1 order, ₪420');
    expect(t).toContain('December 2026');
    expect(t).toContain('2 orders via Shopify · automatic report');
    expect(t).toContain('1 order · automatic report');
    expect(t).not.toMatch(HEBREW);
    expect(aria('Nov 2026')).not.toBeNull();
  });
  it('the empty and the failed states', async () => {
    apiData.fn = () => ({ ...SUMMARY, count: 0 });
    const { Partners } = await import('@/components/club-numbers/Partners');
    render(wrap('he', <Partners />));
    expect(text()).toContain('עוד אין הזמנות');
    expect(text()).toContain('ההזמנות נקראות מהמייל של המועדון פעם ביום');
  });
});

// ── ReceivePanels ───────────────────────────────────────────────────────────

const product = (id: string, name: string, price: number) => ({
  id, sku: 1, barcode: '', name, dept: '', url: null, imageUrl: null, price, regularPrice: null, deal: null, hidden: false,
});
const PRODUCTS = [product('p1', 'Gel Pack', 10), product('p2', 'Run Cap', 50)] as unknown as PodiumProduct[];
const ROUND = { id: 'r1', title: 'Round', audience: 'all', audienceIds: [], createdBy: null, opensAt: '', locksAt: '', budget: 100, sentAt: null } as unknown as PodiumRound;
const VIEW = {
  ordered: { p1: 4, p2: 2 }, received: { p1: 3, p2: 2 }, recorded: true, over: ['p1'], missingItems: 1, missingValue: 10,
  shares: {
    o1: { got: { p1: 1, p2: 2 }, missing: { p1: 1 }, orderedValue: 120, gotValue: 110, missingValue: 10, owes: 10, manual: true, deliveredAt: null },
    o2: { got: { p1: 2 }, missing: {}, orderedValue: 20, gotValue: 20, missingValue: 0, owes: 0, manual: false, deliveredAt: '2026-12-01T00:00:00Z' },
  },
};
const ORDERS_P: Array<{ id: string; athleteId: string | null; items: Record<string, number> }> = [
  { id: 'o1', athleteId: 'a1', items: { p1: 2, p2: 2 } },
  { id: 'o2', athleteId: 'a2', items: { p1: 2 } },
];
const NAMES: Record<string, string> = { a1: 'Noa Barak', a2: 'Yoav Cohen' };

async function receive(locale: 'he' | 'en') {
  apiData.fn = (url) => (url.startsWith('/api/admin/podium/receive') ? VIEW : undefined);
  const { ReceivePanel } = await import('@/components/podium/ReceivePanels');
  render(wrap(locale, <ReceivePanel round={ROUND} products={PRODUCTS} onDone={() => {}} />));
  return text();
}
async function distribute(locale: 'he' | 'en') {
  apiData.fn = (url) => (url.startsWith('/api/admin/podium/receive') ? VIEW : undefined);
  const { DistributePanel } = await import('@/components/podium/ReceivePanels');
  render(wrap(locale, <DistributePanel round={ROUND} products={PRODUCTS} orders={ORDERS_P} names={(o) => NAMES[o.athleteId ?? ''] ?? ''} />));
  return text();
}

describe('ReceivePanels', () => {
  beforeAll(async () => { await import('@/components/podium/ReceivePanels'); }, 120_000);
  it('receiving, in Hebrew as before', async () => {
    const t = await receive('he');
    expect(t).toContain('פריטים חסרים');
    expect(t).toContain('שווי החוסר');
    expect(t).toContain('הכול · 2');
    expect(t).toContain('רק חסרים · 1');
    expect(t).toContain('הוזמנו 4');
    expect(t).toContain(' · חסר 1 · ');
    expect(t).toContain('✓ סיימתי · לחלוקה ›');
  });
  it('the split and one runner\'s share, in Hebrew as before', async () => {
    const t = await distribute('he');
    expect(t).toContain('חסר אצל רצים');
    expect(t).toContain('איך מתחלק חוסר');
    expect(t).toContain('מי ששלח קודם מקבל קודם. אפשר לתקן ידנית לכל רץ.');
    expect(t).toContain('חולק יותר ממה שהגיע ב-1 מוצרים.');
    expect(t).toContain('נמסרו 1 מתוך 2');
    expect(t).toContain('3 מתוך 4 פריטים · חסר 1 · ');
    expect(t).toContain(' · להעביר ');
    expect(t).toContain('2 מתוך 2 פריטים · ✓ מלא');
    expect(t).toContain('✎ ידני');
    expect(t).toContain('נמסר');
    expect(t).toContain('חלקי');
    expect(t).toContain('רשימת אריזה (CSV)');
    act(() => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Noa Barak'))!); });
    const s = text();
    expect(s).toContain('הזמין 2 · מקבל 1 · חסר 1 · ');
    expect(s).toContain('הזמין 2 · מקבל הכול');
    expect(s).toContain('שווי מה שמקבל');
    expect(s).toContain('להעביר למועדון (מעל ');
    expect(s).toContain('✓ נמסר · הרץ יקבל התראה מה קיבל');
  });
  it('speaks English with no Hebrew left', async () => {
    let t = await receive('en');
    expect(t).toContain('Missing items');
    expect(t).toContain('4 ordered');
    expect(t).not.toMatch(HEBREW);
    cleanup();
    t = await distribute('en');
    expect(t).toContain('More was split than arrived for 1 product.');
    expect(t).toContain('1 of 2 handed over');
    expect(t).toContain('3 of 4 items · 1 missing · ');
    expect(t).toContain('2 of 2 items · ✓ full');
    act(() => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Noa Barak'))!); });
    expect(text()).toContain('Ordered 2 · gets 1 · 1 missing · ');
    expect(text()).toContain('Value of what they get');
    expect(text()).not.toMatch(HEBREW);
  });
});
