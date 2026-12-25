// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { LIBRARY_KINDS } from '@/lib/academy/library';
import { DRAFT_ZONES } from '@/lib/academy/library-draft';
import { NAMED_ZONES } from '@/components/academy/libraryText';
import { stepsFor } from '@/lib/install/steps';
import { sundayOf } from '@/components/academy/types';
import { israelToday } from '@/lib/utils';
import type { Registry } from '@/lib/academy/tests';
import { easy, entry, reps } from '@/app/preview/academy-book/fixtures';

/**
 * i18n sweep 4 (after #926, #930): WorkoutBook's list, TestRegistry, AcademyOverview,
 * AcademyMyView and InstallGuide, plus the book's kind and effort names (`academyBookVocab`,
 * formerly KIND_LABEL / ZONE_LABEL in components/academy/libraryText). Their copy lives in
 * messages/{he,en}.json under `academyBookList`, `academyTestRegistry`, `academyOverview`,
 * `academyMyView` and `installGuide`. Hebrew renders as before; English has no Hebrew left except
 * what still comes from lib or other components (the install steps and their pictures).
 */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = he as unknown as Record<string, Ns>;
const EN = en as unknown as Record<string, Ns>;

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/dashboard',
}));
const reads = { again: 0 };
let apiData: (url: string) => unknown = () => undefined;
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (url: string | null) => ({ data: url ? apiData(url) : undefined, error: undefined, isLoading: false, mutate: async () => { reads.again += 1; } }),
}));
vi.mock('@/components/academy/AcademyTrendChart', () => ({ AcademyTrendChart: () => null }));
vi.mock('@/components/academy/BandPaces', () => ({ BandPaces: () => null }));
// AcademyMyView's own cards, each with its own copy and fetches: out of this screen's scope.
const none = () => null;
vi.mock('@/components/academy/GuideEntryCard', () => ({ GuideEntryCard: none }));
vi.mock('@/components/academy/EmptyPlanCoach', () => ({ EmptyPlanCoach: none }));
vi.mock('@/components/academy/AcademyThreadPanel', () => ({ AcademyThreadPanel: none }));
vi.mock('@/components/academy/MyInvitation', () => ({ MyInvitation: none }));
vi.mock('@/components/academy/MyTestsCard', () => ({ MyTestsCard: none }));
vi.mock('@/components/GoalRaceBanner', () => ({ PersonalRaceBanner: none }));
vi.mock('@/components/academy/RaceResultCard', () => ({
  RaceResultCard: (p: { onRaceChanged?: (changed: boolean) => void }) => <button data-testid="race-changed" onClick={() => p.onRaceChanged?.(true)} />,
}));
vi.mock('@/components/academy/QuickQuestionsCard', () => ({ QuickQuestionsCard: none }));
vi.mock('@/components/academy/completion/TestEntryCard', () => ({ TestEntryCard: none }));
vi.mock('@/components/academy/WorkoutPlanSheet', () => ({ WorkoutPlanSheet: none }));
vi.mock('@/components/academy/tools/PaceUpdateCard', () => ({ PaceUpdateCard: none }));
vi.mock('@/components/trainee/KmCard', () => ({ KmCard: none }));
vi.mock('@/components/trainee/JourneyTiles', () => ({ JourneyTiles: none }));

const wrap = (locale: 'he' | 'en', node: React.ReactNode) => (
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>
);
const text = () => document.body.textContent ?? '';
/** The page's text with the given lib-owned words taken out, longest first. */
const without = (s: string, words: string[]) =>
  [...words].sort((a, b) => b.length - a.length).reduce((acc, w) => (w ? acc.split(w).join('') : acc), s);

afterEach(() => { cleanup(); apiData = () => undefined; });

describe.each([
  ['academyBookVocab', 'components/academy/libraryText.ts', 't', -1],
  ['academyBookList', 'components/academy/WorkoutBook.tsx', 'tb', 20],
  ['academyTestRegistry', 'components/academy/TestRegistry.tsx', 't', 30],
  ['academyOverview', 'components/academy/AcademyOverview.tsx', 'to', 20],
  ['academyMyView', 'components/academy/AcademyMyView.tsx', 'tm', 20],
  ['installGuide', 'components/install/InstallGuide.tsx', 't', 25],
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

describe('the keys built at run time exist', () => {
  it('the book: a name per kind and per named effort, the same words as before', () => {
    for (const k of LIBRARY_KINDS) expect(HE.academyBookVocab[`kind_${k}`]).toBeTruthy();
    for (const z of NAMED_ZONES) expect(HE.academyBookVocab[`zone_${z}`]).toBeTruthy();
    expect([...NAMED_ZONES].sort()).toEqual([...DRAFT_ZONES].sort());
    expect(HE.academyBookVocab.kind_intervals).toBe('אינטרוולים');
    expect(HE.academyBookVocab.kind_long).toBe('ארוך');
    expect(HE.academyBookVocab.zone_threshold).toBe('קצב סף');
    expect(HE.academyBookVocab.zone_marathon_pace).toBe('קצב מרתון');
  });
  it('the overview: a name per chip', () => {
    for (const c of ['attention', 'unpaired', 'recent', 'all']) expect(HE.academyOverview[`chip_${c}`]).toBeTruthy();
  });
  it('the install guide: a label per platform key', () => {
    const src = readFileSync('src/components/install/InstallGuide.tsx', 'utf8');
    const keys = [...src.matchAll(/'(device_[A-Za-z]+)'/g)].map((m) => m[1]);
    expect(new Set(keys).size).toBe(5);
    expect(keys.filter((k) => !(k in HE.installGuide))).toEqual([]);
  });
});

// ── WorkoutBook (the list) ──────────────────────────────────────────────────────────

const ENTRIES = [
  entry({ id: 'a', name: 'Classic 6x1000', kind: 'intervals', useCount: 28, steps: [easy(2000), reps(6, 1000, 'interval'), easy(1500, 3, 'cooldown')] }),
  entry({ id: 'b', name: 'HR pyramid', kind: 'tempo', useCount: 1, steps: [easy(2000), { order: 2, type: 'active', durationType: 'time', durationValue: 1800, targetType: 'heart_rate', targetHrMinPct: 88, targetHrMaxPct: 93 }] }),
  entry({ id: 'c', name: 'Easy 8', kind: 'easy', useCount: 0, kindConfirmed: false, steps: [easy(8000)] }),
  entry({ id: 'd', name: 'Two blocks', kind: 'tempo', useCount: 3, steps: [easy(2000), { order: 2, type: 'active', durationType: 'time', durationValue: 900, targetType: 'pace', intensity: { fastPct: 102, slowPct: 99 } }] }),
];

async function book(locale: 'he' | 'en', entries = ENTRIES) {
  const { BookList } = await import('@/components/academy/WorkoutBook');
  render(wrap(locale, <BookList entries={entries} scope="mine" onScope={() => {}} onNew={() => {}} onEdit={() => {}} onDuplicate={() => {}} canEdit={() => true} />));
  return text();
}

describe('WorkoutBook list', () => {
  it('renders the Hebrew copy as before', async () => {
    const t = await book('he');
    expect(t).toContain('4 אימונים שמורים');
    expect(t).toContain('שלי');
    expect(t).toContain('אקדמיה');
    expect(t).toContain('אינטרוולים');
    expect(t).toContain('גבעות');
    expect(t).toContain('28 הרצות');
    expect(t).toContain('הרצה אחת');
    expect(t).toContain('טרם הורץ');
    expect(t).toContain('לסיווג · ');
    expect(t).toContain('דופק 88–93%');
    expect(t).toContain('102% מהסף');
    expect(t).toContain('ק״מ · ');
    expect(t).toContain('דק׳ · ');
    expect(t).toContain('אימון חדש');
    expect(t).toContain('אימון בספר נשמר בלי קצבים מוחלטים — הוא נשמר כ״קצב סף״ או כ״92% מהסף״, והקצב האמיתי נגזר לכל מתאמן מהטסט שלו. לכן אותו אימון מתאים לדבוקה 4 ולדבוקה 9.');
    expect(t).toContain('מסודר לפי תכיפות שימוש');
    expect(document.querySelector('input[aria-label="חיפוש בספר האימונים"]')?.getAttribute('placeholder')).toBe('חיפוש לפי שם או הערה…');
    expect(document.querySelector('[aria-label="עריכת Classic 6x1000"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="שכפול Classic 6x1000"]')).not.toBeNull();
  });
  it('says the empty shelf and the empty search in Hebrew as before', async () => {
    expect(await book('he', [])).toContain('אין לך עדיין אימונים בספר.');
    cleanup();
    await book('he');
    act(() => { fireEvent.change(document.querySelector('input')!, { target: { value: 'zzz' } }); });
    expect(text()).toContain('אין אימון שמתאים לחיפוש.');
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await book('en');
    expect(t).toContain('4 saved workouts');
    expect(t).toContain('Intervals');
    expect(t).toContain('Run 28 times');
    expect(t).toContain('Run once');
    expect(t).toContain('Not run yet');
    expect(t).toContain('HR 88–93%');
    expect(t).toContain('102% of threshold');
    expect(t).toContain('New workout');
    expect(t).not.toMatch(HEBREW);
    expect(document.querySelector('[aria-label="Edit Classic 6x1000"]')).not.toBeNull();
  });
});

// ── TestRegistry ───────────────────────────────────────────────────────────────

const row = (over: Partial<Registry['rows'][number]>): Registry['rows'][number] => ({
  athleteId: over.name ?? 'x', name: 'Dana Levi', bandNumber: 3, lastTestDate: '2026-09-14', lastTestId: 't1',
  lastPaceSec: 270, deltaSec: -6, direction: 'improved', ageDays: 12, excludedCount: 0, overdue: false, ...over,
});
const REGISTRY: Registry = {
  rows: [
    row({ name: 'Noa Gold', lastTestDate: null, lastTestId: null, lastPaceSec: null, deltaSec: null, direction: null, ageDays: null, overdue: true }),
    row({ name: 'Tamar Shaked', ageDays: 140, overdue: true, deltaSec: null, direction: null }),
    row({ name: 'Dana Levi' }),
  ],
  summary: { improved: 1, same: 0, regressed: 0, noDelta: 2, overdue: 2, neverTested: 1 },
  byBand: [
    { bandNumber: 3, athletes: 2, averageDeltaSec: -6, direction: 'improved' },
    { bandNumber: null, athletes: 1, averageDeltaSec: null, direction: null },
  ],
};

async function registry(locale: 'he' | 'en', reg: Registry = REGISTRY) {
  const { RegistryList } = await import('@/components/academy/TestRegistry');
  render(wrap(locale, <RegistryList registry={reg} onStartRound={() => {}} onAnalyse={() => {}} />));
  const toggle = document.querySelector('button[aria-expanded]');
  if (toggle) act(() => { fireEvent.click(toggle); });
  return text();
}

describe('TestRegistry list', () => {
  it('renders the Hebrew copy as before', async () => {
    const t = await registry('he');
    for (const s of ['שיפרו', 'ללא שינוי', 'נסיגה', 'טרם נמדד', '2 מתאמנים בלי טסט עדכני',
      'בלי טסט אין עדכון ספים, והתוכניות שלהם רצות על נתונים ישנים:', 'שבץ סבב טסטים', '3 מתאמנים',
      ' · הטסט האחרון של כל אחד', 'אין טסט', 'טסט לא עדכני', 'לא נרשם טסט מעולם', 'לפני 5 חודשים',
      'לפני 12 ימים', 'בסיס', 'ניתוח', 'לפי דבוקה', 'שיפור ממוצע', 'דבוקה 3', 'ללא דבוקה', 'טרם', 'שנ׳']) {
      expect(t, s).toContain(s);
    }
    expect(document.querySelector('[aria-label="ניתוח הטסט של Dana Levi"]')).not.toBeNull();
  });
  it('says one in the singular, and the empty roster', async () => {
    const one = { ...REGISTRY, rows: [REGISTRY.rows[0]], byBand: [] };
    const t = await registry('he', one);
    expect(t).toContain('מתאמן אחד בלי טסט עדכני');
    expect(t).toContain('מתאמן אחד');
    cleanup();
    expect(await registry('he', { ...REGISTRY, rows: [], byBand: [] })).toContain('אין אף מתאמן באקדמיה.');
    cleanup();
    expect(await registry('he', { ...REGISTRY, rows: [REGISTRY.rows[2]], byBand: [] })).toContain('לכולם יש טסט עדכני.');
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await registry('en');
    expect(t).toContain('2 trainees without a recent test');
    expect(t).toContain('Schedule a test round');
    expect(t).toContain('5 months ago');
    expect(t).toContain('Pack 3');
    expect(t).not.toMatch(HEBREW);
    cleanup();
    expect(await registry('en', { ...REGISTRY, rows: [], byBand: [] })).not.toMatch(HEBREW);
  });
});

// ── AcademyOverview ─────────────────────────────────────────────────────────────

const member = (name: string, over: Record<string, unknown> = {}) => ({
  athleteId: name, name, avatarUrl: null, approved: true, attention: [], academyJoinedOn: null,
  academyCoachId: null, academyCoachName: null, academyCoachIds: [], academyCoachNames: [], band: null,
  plannedCount: 0, completedCount: 0, weekKm: 12.3, daysSinceActivity: 1, ...over,
});
const OVERVIEW = {
  scope: 'academy', weekStart: '2026-12-13', groups: [], bands: [],
  members: [member('Dana Levi', { attention: ['no_run'] }), member('Noa Gold', { academyCoachIds: ['c1'], academyCoachNames: ['Ofer G'] })],
  coaches: [{ coachId: 'c1', coachName: 'Ofer G', trainees: 1 }],
  team: { members: 2, approved: 2, activeThisWeek: 1, completionRate: 0.5, weekKm: 24.6 },
  pending: { registrations: 3, results: 2 },
};

async function overview(locale: 'he' | 'en', data: object = OVERVIEW) {
  const { AcademyOverview, AcademyWeekLabel } = await import('@/components/academy/AcademyOverview');
  render(wrap(locale, <>
    <AcademyWeekLabel weekStart="2026-01-04" />
    <AcademyOverview data={data as never} isLoading={false} weekStart="2026-12-13" onWeekChange={() => {}}
      onSelectMember={() => {}} onGoTab={() => {}} onChanged={() => {}} onOpenCoach={() => {}} />
  </>));
  return text();
}

describe('AcademyOverview', () => {
  it('renders the Hebrew copy as before', async () => {
    const t = await overview('he');
    for (const s of ['שבוע ·', 'מתאמנים', 'רצו השבוע', 'בתוכנית', 'ק״מ השבוע', 'תשומת לב', 'בלי מאמן', 'הכל',
      'כל ה־2 ›', 'מאמנים', 'מחכה לך', 'לטיפול', '3 טפסי הצטרפות חדשים', 'השלב הבא: שיחת היכרות', 'לאישור', '2 ממתינות']) {
      expect(t, s).toContain(s);
    }
  });
  it('says one new form in the singular, and "my trainees" to a coach', async () => {
    const t = await overview('he', { ...OVERVIEW, scope: 'coach', pending: { registrations: 0, results: 0 } });
    expect(t).toContain('המתאמנים שלי');
    expect(t).toContain('בלי דבוקה');
    expect(t).toContain('ק״מ');
    cleanup();
    expect(await overview('he', { ...OVERVIEW, pending: { registrations: 1, results: 0 } })).toContain('טופס הצטרפות חדש');
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await overview('en');
    for (const s of ['Week ·', 'Trainees', 'Ran this week', 'On plan', 'Needs attention', 'All 2 ›', 'Coaches', 'Waiting on you', '3 new joining forms']) {
      expect(t, s).toContain(s);
    }
    expect(t).not.toMatch(HEBREW);
  });
});

// ── InstallGuide ───────────────────────────────────────────────────────────────

async function guide(locale: 'he' | 'en', props: Record<string, unknown>) {
  const { InstallGuide } = await import('@/components/install/InstallGuide');
  render(wrap(locale, <InstallGuide canPrompt={false} onLater={() => {}} onNever={() => {}} {...props} />));
  await act(async () => {});
  return text();
}
const stepWords = (platform: 'ios-safari' | 'ios-inapp') => stepsFor(platform, false).flatMap((s) => [s.title, s.body, s.caption ?? '']);
/** The guide's own words: the step's picture (InstallScene, still Hebrew, out of scope) left out. */
const guideText = () => {
  const copy = document.body.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('.ig-stage').forEach((n) => n.remove());
  return copy.textContent ?? '';
};

describe('InstallGuide', () => {
  it('walks an iPhone in Hebrew as before', async () => {
    const t = await guide('he', { forcePlatform: 'ios-safari' });
    expect(t).toContain('מוסיפים את מדרגות למסך הבית');
    expect(t).toMatch(/צעד 1 מתוך \d+ · אייפון, Safari/);
    expect(t).toContain('לא עכשיו');
    expect(t).toContain('לא להציע שוב');
    expect(t).toContain('עשיתי, הבא');
    expect(t).toContain('אצלי זה נראה אחרת');
    act(() => { fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent === 'עשיתי, הבא')!); });
    expect(text()).toContain('→ חזרה');
  });
  it('the blocking landing, the in-app browser and the computer, in Hebrew', async () => {
    const t = await guide('he', { forcePlatform: 'ios-safari', blocking: true, onEscape: () => {} });
    expect(t).toContain('לא מצליחים להתקין? כניסה בדפדפן');
    expect(t).not.toContain('לא עכשיו');
    cleanup();
    const inApp = await guide('he', { forcePlatform: 'ios-inapp' });
    expect(inApp).toContain('רגע לפני: פותחים בדפדפן');
    expect(inApp).toContain('העתקת הקישור');
    cleanup();
    const desk = await guide('he', { forcePlatform: 'desktop' });
    expect(desk).toContain('את האפליקציה מתקינים בטלפון');
    expect(desk).toContain('מחשב');
    expect(desk).toContain('פותחים את המצלמה של הטלפון, מכוונים לקוד ולוחצים על הקישור שקופץ.');
    expect(desk).toContain('או: פותחים בטלפון את המייל או ההודעה עם הקישור, ולוחצים שם.');
  });
  it('the help message keeps its Hebrew wording', () => {
    expect(HE.installGuide.helpTextNamed).toBe('היי, אני {name}, נתקעתי בהתקנת האפליקציה של מדרגות ({device}, צעד {step}).');
    expect(HE.installGuide.helpText).toBe('היי, נתקעתי בהתקנת האפליקציה של מדרגות ({device}, צעד {step}).');
  });
  it('speaks English with no Hebrew left beyond the steps from lib', async () => {
    const t = await guide('en', { forcePlatform: 'ios-safari' });
    expect(t).toContain('Add Madregot to your home screen');
    expect(t).toMatch(/Step 1 of \d+ · iPhone, Safari/);
    expect(t).toContain('Done, next');
    expect(without(guideText(), stepWords('ios-safari'))).not.toMatch(HEBREW);
    cleanup();
    await guide('en', { forcePlatform: 'ios-inapp' });
    expect(without(guideText(), stepWords('ios-inapp'))).not.toMatch(HEBREW);
    cleanup();
    const desk = await guide('en', { forcePlatform: 'desktop' });
    expect(desk).toContain('Install the app on your phone');
    expect(desk).not.toMatch(HEBREW);
  });
});

// ── AcademyMyView ─────────────────────────────────────────────────────────────

// The screen's own week and day (its week picker and `israelToday`), so the rows land on
// this week whatever the runner's clock says.
const weekStart = () => sundayOf(new Date());
const dayOfWeek = (n: number) => {
  const d = new Date(`${weekStart()}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const workout = (n: number, over: Record<string, unknown>) => ({
  date: dayOfWeek(n), name: `Run ${n}`, plannedM: 8000, actualM: null, plannedDurationSec: null, pace: null,
  plannedPace: 330, hasFeedback: false, status: { kind: 'upcoming' }, ...over,
});
const home = (over: Record<string, unknown> = {}) => ({
  isMember: true, weekStart: dayOfWeek(0), unread: 2,
  athlete: { athleteId: 'a1', name: 'Dana Levi', hasWatch: true },
  coach: { id: 'c1', name: 'Guy Cohen', avatarUrl: null },
  goal: { title: 'Tel Aviv 10K', subtitle: null, daysLeft: 40 },
  paces: { bandNumber: 4, easy: 360, tempo: 300, threshold: 290, interval: 270, source: 'band' },
  week: {
    plannedCount: 4, completedCount: 2, workouts: [
      workout(0, { status: { kind: 'done', score: 92 }, actualM: 8000, hasFeedback: true }),
      workout(1, { status: { kind: 'partial', pct: 60 }, actualM: 4800 }),
      workout(2, { status: { kind: 'missed' } }),
      workout(4, { status: { kind: 'upcoming' } }),
    ],
  },
  ...over,
});

async function myView(locale: 'he' | 'en', data: object = home()) {
  apiData = (url) => (url.startsWith('/api/academy/me') ? data : undefined);
  const { AcademyMyView } = await import('@/components/academy/AcademyMyView');
  render(wrap(locale, <AcademyMyView athleteId="a1" />));
  await act(async () => {});
  return text();
}
const aria = (label: string) => document.querySelector(`[aria-label="${label}"]`);

describe('AcademyMyView', () => {
  it('renders the Hebrew copy as before', async () => {
    const t = await myView('he');
    for (const s of ['האקדמיה שלי', 'עם Guy · השבוע', 'ימים', 'דבוקה', 'קל', 'טמפו', 'סף', 'אינטרוול', 'מנוחה',
      '8 ק״מ', '4.8 מתוך 8 ק״מ', '8 ק״מ · לא בוצע']) {
      expect(t, s).toContain(s);
    }
    for (const a of ['הודעה חדשה מGuy · לפתיחת השיחה', 'יש משוב מהמאמן', 'דיוק 92', 'בוצע 60% מהמרחק', 'לא בוצע', 'מתוכנן']) {
      expect(aria(a), a).not.toBeNull();
    }
  });
  it('a race result for a goal that changed: reads again, and says so after the card is gone (R126-05)', async () => {
    await myView('he', home({ raceResult: { name: 'Race A', raceDate: '2026-12-18', distanceKm: null, goalTimeSec: null, run: null } }));
    const said = (he as unknown as { raceResult: { raceChanged: string } }).raceResult.raceChanged;
    expect(text()).not.toContain(said);
    reads.again = 0;
    apiData = (url) => (url.startsWith('/api/academy/me') ? home() : undefined);
    await act(async () => { (document.querySelector('[data-testid="race-changed"]') as HTMLElement).click(); });
    expect(reads.again).toBe(1);
    expect(document.querySelector('[data-testid="race-changed"]')).toBeNull();
    expect(text()).toContain(said);
  });
  it('today says so, with the time when it has one', async () => {
    const n = Math.round((Date.parse(`${israelToday()}T12:00:00Z`) - Date.parse(`${weekStart()}T12:00:00Z`)) / 86_400_000);
    const t = await myView('he', home({ week: { plannedCount: 1, completedCount: 0, workouts: [workout(n, { plannedDurationSec: 2700 })] } }));
    expect(t).toContain('היום');
    expect(t).toContain('8 ק״מ · כ־45 דק׳');
  });
  it('a written range: both ends with the percent of the low one; without the new field, as before', async () => {
    const week = (status: object) => home({ week: { plannedCount: 1, completedCount: 1, workouts: [workout(1, { plannedM: 10_500, plannedMinM: 8000, plannedMaxM: 13_000, actualM: 7000, status })] } });
    expect(await myView('he', week({ kind: 'partial', pct: 67, rangePct: 88 }))).toContain('7 מתוך 8–13 ק״מ');
    expect(aria('בוצע 88% מהמרחק')).not.toBeNull();
    cleanup();
    expect(await myView('he', week({ kind: 'partial', pct: 67 }))).toContain('7 מתוך 10.5 ק״מ');
    expect(aria('בוצע 67% מהמרחק')).not.toBeNull();
  });
  it('the conversation reads without a coach', async () => {
    await myView('he', home({ coach: null, unread: 0 }));
    expect(aria('לפתיחת השיחה')).not.toBeNull();
  });
  it('joins several coaches in the language of the screen', async () => {
    const shared = home({ coaches: [{ id: 'c1', name: 'Dana Levi', avatarUrl: null }, { id: 'c2', name: 'Guy Cohen', avatarUrl: null }] });
    expect(await myView('he', shared)).toContain('עם Dana ו־Guy');
    cleanup();
    expect(await myView('en', shared)).toContain('with Dana and Guy');
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await myView('en');
    for (const s of ['My academy', 'with Guy · This week', 'Pack', 'Threshold', 'Rest', '4.8 of 8 km', '8 km · not done']) {
      expect(t, s).toContain(s);
    }
    expect(aria('New message from Guy · open the conversation')).not.toBeNull();
    expect(aria('Accuracy 92')).not.toBeNull();
    for (const day of ['Sun', 'Wed', 'Sat']) expect(t, day).toContain(day);
    expect(t).not.toMatch(HEBREW);
  });
});
