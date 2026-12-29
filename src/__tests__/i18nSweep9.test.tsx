// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { LoadError } from '@/components/ui';
import { WeekSquares } from '@/components/academy/tools/shared';
import { useDayNames } from '@/components/week-setup/parts';
import { WhatsNewArt } from '@/components/whats-new/WhatsNewArt';

/**
 * i18n sweep 9 (after #926, #930, #957, #963, #975, #993, #1008, #1013): AcademyShell, the
 * shared LoadError in components/ui, the coach tools' WeekSquares, week-setup's day names and
 * the what's-new thumbnails. Their copy lives in messages/{he,en}.json under `academyShell`,
 * `loadError`, `weekSetupDays` and `whatsNewArt` (WeekSquares had no copy, only a Hebrew-letter
 * test and the geresh it strips, now written as escapes). Hebrew renders as before; English has
 * no Hebrew left except what still comes from lib (the academy's area and tab names).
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
vi.mock('@/components/academy/PlansWeekStatus', async (o) => ({ ...stub(await o()), PlansWeekStatus: ({ weekStart }: { weekStart: string }) => <i data-testid="plans-week">{weekStart}</i> }));
vi.mock('@/components/academy/completion/CompletionScreen', async (o) => stub(await o()));
vi.mock('@/components/academy/completion/TraineeDetailsForm', async (o) => stub(await o()));
vi.mock('@/components/academy/completion/CompletionEntry', async (o) => stub(await o()));
vi.mock('@/components/academy/MigrationBoard', async (o) => stub(await o()));
vi.mock('@/components/academy/MigrationEntry', async (o) => stub(await o()));
vi.mock('@/components/academy/AcademyImportFlow', async (o) => stub(await o()));
vi.mock('@/components/tour/CoachTourOffer', async (o) => stub(await o()));

const wrap = (locale: 'he' | 'en', node: ReactNode) => (
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>
);
const text = () => document.body.textContent ?? '';
/** The page's text with the given lib-owned words taken out, longest first. */
const aria = (label: string) => document.querySelector(`[aria-label="${label}"]`);
/** Between two renders in one test: unmount, and forget the shell's history entry. */
const reset = () => { cleanup(); window.history.replaceState(null, ''); };

// The shell keeps its screen in history.state; each test starts from a fresh entry.
afterEach(() => { cleanup(); apiData.fn = () => undefined; homeSquare.key = 'notRun'; window.history.replaceState(null, ''); });

describe.each([
  ['academyShell', 'components/academy/AcademyShell.tsx', 't', 25],
  ['loadError', 'components/ui/index.tsx', 't', 2],
  ['weekSetupDays', 'components/week-setup/parts.tsx', 't', -1],
  ['whatsNewArt', 'components/whats-new/WhatsNewArt.tsx', 't', -1],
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
});

describe.each([
  'components/academy/AcademyShell.tsx',
  'components/ui/index.tsx',
  'components/academy/tools/shared.tsx',
  'components/week-setup/parts.tsx',
  'components/whats-new/WhatsNewArt.tsx',
])('%s', (file) => {
  it('has no Hebrew outside comments', () => {
    const src = readFileSync(`src/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
    expect(src).not.toMatch(HEBREW);
  });
});

describe('the keys built at run time exist', () => {
  it('a label per home square', () => {
    for (const k of ['onPlan', 'behind', 'notRun']) expect(HE.academyShell[`filter_${k}`]).toBeTruthy();
  });
  it('a short and a long name per day, Sunday first', () => {
    for (let d = 0; d < 7; d++) {
      expect(EN.weekSetupDays[`short${d}`]).toBeTruthy();
      expect(EN.weekSetupDays[`long${d}`]).toBeTruthy();
    }
    expect(HE.weekSetupDays.short0).toBe('א׳');
    expect(HE.weekSetupDays.long6).toBe('שבת');
    expect(EN.weekSetupDays.short6).toBe('Sat');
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
  it('what is missing this week: next week from Saturday 20:00 in Israel, not before', async () => {
    try {
      for (const [at, week, days] of [['2026-12-26T17:59:00Z', '2026-12-20', '26.12'], ['2026-12-26T18:00:00Z', '2026-12-27', '2.1'], ['2026-12-26T22:30:00Z', '2026-12-27', '2.1']]) {
        vi.useFakeTimers({ toFake: ['Date'], now: new Date(at) });
        const t = await shell('he', 'plans');
        expect(document.querySelector('[data-testid="plans-week"]')?.textContent).toBe(week);
        expect(t).toContain(days); // the title above it names the same week
        reset();
      }
    } finally { vi.useRealTimers(); }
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
    expect(t).toContain('חזרה לבית');
    expect(t).toContain('השבוע:');
    expect(t).toContain('לא רצו');
    expect(t).toContain('כל המתאמנים');
    expect(t).toContain('לא רץ 9 ימים');
    expect(t).toContain('אין ריצה השבוע');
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
  it('speaks English with no Hebrew left, the area and tab names too', async () => {
    let t = await shell('en', 'people');
    expect(t).toContain('4 trainees · 5 candidates · 2 coaches');
    expect(aria('Search')).not.toBeNull();
    expect(t).not.toMatch(HEBREW);
    reset();
    await shell('en');
    act(() => { fireEvent.click(document.querySelector('[data-testid="square"]')!); });
    t = text();
    expect(t).toContain('Back home');
    expect(t).toContain("Didn't run");
    expect(t).toContain('No run for 9 days');
    expect(t).toContain('No run this week');
    expect(t).not.toMatch(HEBREW);
    reset();
    expect(await shell('en', 'funnel')).toContain('3 new club joining forms');
    reset();
    expect(await shell('en', 'threads')).toContain('All conversations');
  });
});

// ── LoadError ───────────────────────────────────────────────────────────────

describe('LoadError', () => {
  it('says so in Hebrew as before, and offers one retry', () => {
    let retried = 0;
    render(wrap('he', <LoadError onRetry={() => { retried++; }} />));
    expect(text()).toContain('הטעינה נכשלה');
    expect(text()).toContain('משהו השתבש או לקח יותר מדי זמן.');
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'נסו שוב')!;
    act(() => { fireEvent.click(button); });
    expect(retried).toBe(1);
  });
  it('speaks English, and a caller\'s own title still wins', () => {
    render(wrap('en', <LoadError onRetry={() => {}} />));
    expect(text()).toContain("Couldn't load");
    expect(text()).toContain('Try again');
    expect(text()).not.toMatch(HEBREW);
    cleanup();
    render(wrap('en', <LoadError onRetry={() => {}} title="Own title" description="Own words" />));
    expect(text()).toContain('Own title');
    expect(text()).toContain('Own words');
    expect(text()).not.toContain("Couldn't load");
  });
});

// ── WeekSquares (academy/tools/shared) ──────────────────────────────────────

const SQUARES = [
  { dayOfWeek: 0, label: '6×800', color: 'green' as const },
  { dayOfWeek: 2, label: 'טמפו', color: 'red' as const },
];

describe('WeekSquares', () => {
  it('the day letter without its geresh, and a Hebrew label in an RTL isolate', () => {
    render(wrap('he', <WeekSquares squares={SQUARES} label="השבוע" />));
    const days = [...document.querySelectorAll('small')].map((s) => s.textContent);
    expect(days).toEqual(['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש']);
    const bdis = [...document.querySelectorAll('b bdi')];
    expect(bdis.find((b) => b.textContent === 'טמפו')?.getAttribute('dir')).toBe('rtl');
    expect(bdis.find((b) => b.textContent === '6×800')?.getAttribute('dir')).toBe('ltr');
  });
  it('English day names come through unchanged', () => {
    render(wrap('en', <WeekSquares squares={SQUARES} />));
    const days = [...document.querySelectorAll('small')].map((s) => s.textContent);
    expect(days[0]).toBe((en as unknown as { workoutBook: { dayShort: Ns } }).workoutBook.dayShort.sun);
    expect(days.join('')).not.toMatch(HEBREW);
  });
});

// ── week-setup day names ────────────────────────────────────────────────────

function Days() {
  const { short, long } = useDayNames();
  return <p>{short.join('|')}#{long.join('|')}</p>;
}

describe('useDayNames', () => {
  it('the Hebrew names as before, Sunday first', () => {
    render(wrap('he', <Days />));
    expect(text()).toBe('א׳|ב׳|ג׳|ד׳|ה׳|ו׳|ש׳#ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת');
  });
  it('the English names', () => {
    render(wrap('en', <Days />));
    expect(text()).toBe('Sun|Mon|Tue|Wed|Thu|Fri|Sat#Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday');
  });
});

// ── WhatsNewArt ─────────────────────────────────────────────────────────────

describe('WhatsNewArt', () => {
  it('the words inside the pictures, in Hebrew as before', () => {
    render(wrap('he', <><WhatsNewArt art="weekShare" /><WhatsNewArt art="nextSession" /><WhatsNewArt art="planVsExecution" /></>));
    for (const w of ['מדרגות', 'ק״מ', 'שעות', 'קצב', 'מחר · אינטרוולים', '12 ק״מ', 'תוכנית', 'ביצוע']) expect(text()).toContain(w);
  });
  it('in English with no Hebrew left', () => {
    render(wrap('en', <><WhatsNewArt art="weekShare" /><WhatsNewArt art="nextSession" /><WhatsNewArt art="planVsExecution" /></>));
    for (const w of ['MADREGOT', 'km', 'hours', 'pace', 'Tomorrow · intervals', '12 km', 'plan', 'actual']) expect(text()).toContain(w);
    expect(text()).not.toMatch(HEBREW);
  });
});
