// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { addDays, computeClubNumbers, type NAthlete, type NRun } from '@/lib/club-numbers/compute';
import type { BirthdayStory } from '@/lib/birthday-year/server';
import type { WeekStory as Story } from '@/lib/week-story/server';

/**
 * The i18n sweep's first three screens: YearStory (the birthday story), WeekStory (the weekly
 * story) and ClubNumbers ("מדרגות במספרים"). Their copy lives in messages/{he,en}.json under
 * `yearStory`, `weekStory` and `clubNumbers`. Hebrew renders as before; English has no Hebrew
 * left except what still comes from data (names, set and record labels, a heading the admin typed).
 */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = he as unknown as Record<string, Ns>;
const EN = en as unknown as Record<string, Ns>;

let me = 'someone-else';
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => me }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }) }));
let clubData: unknown = null;
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: () => ({ data: clubData, error: undefined, isLoading: false, mutate: async () => {} }),
}));

const wrap = (locale: 'he' | 'en', node: React.ReactNode) => (
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>
);

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe.each([
  ['yearStory', 'components/birthday/YearStory.tsx', 'tx'],
  ['weekStory', 'components/week-story/WeekStory.tsx', 'tw'],
  ['clubNumbers', 'components/club-numbers/ClubNumbers.tsx', 'tn'],
])('%s copy', (ns, file, fn) => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(EN[ns]).sort()).toEqual(Object.keys(HE[ns]).sort());
  });
  it('every literal key the screen asks for is in he.json', () => {
    const src = readFileSync(`src/${file}`, 'utf8');
    const keys = [...src.matchAll(new RegExp(`\\b${fn}(?:\\.rich)?\\('([A-Za-z0-9_]+)'`, 'g'))].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(40);
    expect(keys.filter((k) => !(k in HE[ns]))).toEqual([]);
  });
});

// ── YearStory ────────────────────────────────────────────────────────────────────────

const year: BirthdayStory = {
  athleteId: 'dana', name: 'Dana', avatarUrl: null, birthday: '2026-10-20', gender: 'female',
  config: { photos: {}, message: 'Thank you for this year' } as BirthdayStory['config'],
  stats: {
    from: '2025-10-20', to: '2026-10-19', totalDays: 365, km: 2450, runs: 240, hours: 210, elevM: 9000, calories: 150000,
    runDates: Array.from({ length: 200 }, (_, i) => addDays('2025-10-20', i)), restDays: 165, activeWeeks: 50, totalWeeks: 52,
    streak: { days: 12, from: '2026-03-01', to: '2026-03-12' },
    months: Array.from({ length: 12 }, (_, i) => ({ ym: `2026-${String(i + 1).padStart(2, '0')}`, km: 150 + i * 5 })),
    bestMonth: { ym: '2026-09', km: 300 }, commonHour: 6, before7: 120, topWeekday: { day: 5, runs: 50 },
    doubleDays: 4, over30: 9, avgKm: 10.2, outdoor: 230, treadmill: 10,
    longest: { km: 45.3, date: '2026-02-27', name: null },
    bests: [{ key: 'hm', seconds: 5400, date: '2026-01-09', activityId: 'h1' }, { key: 'fm', seconds: 11400, date: '2026-02-27', activityId: 'f1' }],
    moment: { key: 'fm', activityId: 'f1', seconds: 11400, km: 42.2, date: '2026-02-27', route: [{ lat: 32, lng: 34.7 }, { lat: 32.1, lng: 34.8 }] },
  } as unknown as BirthdayStory['stats'],
};

async function walkYear(locale: 'he' | 'en') {
  const { YearStory } = await import('@/components/birthday/YearStory');
  render(wrap(locale, <YearStory story={year} onClose={() => {}} />));
  let text = '';
  for (let i = 0; i < 14; i++) {
    text += document.body.textContent ?? '';
    act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
  }
  return text + (document.body.textContent ?? '');
}

describe('YearStory', () => {
  it('renders the Hebrew copy as before, about somebody else', async () => {
    me = 'someone-else';
    const text = await walkYear('he');
    expect(text).toContain('מזל טוב');
    expect(text).toContain('לחיצה שמאלה להמשך ‹');
    expect(text).toContain('Dana, תודה.');
    expect(text).toContain('מזל טוב 🎂 · כל המדרגות');
    expect(text).toContain('ימים עם ריצה, מתוך 365');
    expect(text).toContain('כל ריבוע הוא יום. 165 ימי מנוחה בכל השנה.');
    expect(text).toContain('לא פספסה אף יום.');
    expect(text).toContain('3 ק״מ יותר ממרתון.');
    expect(text).toContain('כמה Dana טיפסה השנה');
    expect(text).toContain('מגדל עזריאלי · 187 מ׳');
    expect(text).toContain('כמו לרוץ מתל אביב לוולנסיה');
    expect(text).toContain('שמירת כל התמונות');
    expect(text).toContain('🎂 מזל טוב מכל המדרגות');
  });

  it('speaks to the birthday person in the second person', async () => {
    me = 'dana';
    const text = await walkYear('he');
    expect(text).toContain('לא פספסת אף יום.');
    expect(text).toContain('כמה טיפסת השנה');
  });

  it('speaks English with no Hebrew left on the story', async () => {
    me = 'someone-else';
    const text = await walkYear('en');
    expect(text).toContain('Happy birthday');
    expect(text).toContain('Dana, thank you.');
    expect(text).toContain('days with a run, out of 365');
    expect(text).toContain('Not missing a single day.');
    expect(text).toContain('How much Dana climbed this year');
    expect(text).toContain('Save all the images');
    expect(text).not.toMatch(HEBREW);
  });

  it('says the Tel Aviv–Valencia ratio in words', async () => {
    const { createTranslator } = await import('next-intl');
    const t = createTranslator({ locale: 'he', messages: he, namespace: 'yearStory' });
    expect(t('times', { whole: 0, half: 'yes' })).toBe('חצי פעם');
    expect(t('times', { whole: 1, half: 'yes' })).toBe('פעם וחצי');
    expect(t('times', { whole: 2, half: 'no' })).toBe('פעמיים');
    expect(t('times', { whole: 3, half: 'yes' })).toBe('3 וחצי פעמים');
    const e = createTranslator({ locale: 'en', messages: en, namespace: 'yearStory' });
    expect(e('times', { whole: 2, half: 'no' })).toBe('two times');
    expect(e('times', { whole: 3, half: 'yes' })).toBe('3 and a half times');
  });
});

// ── WeekStory ────────────────────────────────────────────────────────────────────────

const week = {
  athleteId: 'dana', name: 'Dana', window: { weekStart: '2026-10-18', weekEnd: '2026-10-24' },
  numbers: { km: 62.4, runs: 5, seconds: 5 * 3600, dayKm: [10, 0, 14, 8, 0, 20.4, 10], lastWeekKm: 55, planShare: 0.9, sessionsDone: 4, sessionsPlanned: 5, records: [] },
  plannedKm: [10, 8, 14, 8, 0, 22, 10], missed: [false, true, false, false, false, false, false], biggestInWeeks: 0, weeksKm: [50, 55, 62.4],
  quality: null, long: null, workouts: [], workout: null,
  pack: { name: 'Pack 2', rank: 2, of: 9, lastRank: 4, top: [{ name: 'Uri', km: 70, me: false, avatarUrl: null }, { name: 'Dana', km: 62.4, me: true, avatarUrl: null }] },
  club: { km: 1234, runners: 40, records: 3, marathons: 1 },
  academy: null, hidePack: false, shareHidden: [], theme: 'blue', mine: { workout: null, theme: null, name: null },
} as unknown as Story;

/** A week with everything in it: a quality set, a long run and the watch's body numbers. */
const fullWeek = {
  ...week,
  quality: { day: 2, label: '10 × 1 km', reps: [200, 204], target: [205], vs: -4 },
  long: { day: 5, km: 20.4, kms: [{ p: 280, lo: 275, hi: 290, mark: 'ok' }], onPlan: 1 },
  workouts: ['quality', 'long'], workout: 'quality', weeksKm: [61, 62, 62.4],
  more: {
    now: { km: 62.4, seconds: 18000, runs: 5, hr: 143, elev: 499, load: 900, sleep: 25200, rhr: 40 },
    last: { km: 55, seconds: 17000, runs: 4, hr: 144, elev: 400, load: 800, sleep: 25000, rhr: 41 },
  },
} as unknown as Story;

async function walkWeek(locale: 'he' | 'en', story: Story = week, editable = false) {
  vi.useFakeTimers({ toFake: ['Date'] });
  let now = Date.parse('2026-10-24T10:00:00Z');
  vi.setSystemTime(now);
  const { WeekStory } = await import('@/components/week-story/WeekStory');
  render(wrap(locale, <WeekStory story={story} onClose={() => {}} editable={editable} />));
  let text = '';
  for (let i = 0; i < 12; i++) {
    text += document.body.textContent ?? '';
    vi.setSystemTime((now += 1000));
    act(() => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); });
  }
  return text + (document.body.textContent ?? '');
}

describe('WeekStory', () => {
  beforeEach(() => { me = 'dana'; });

  it('renders the Hebrew copy as before', async () => {
    const text = await walkWeek('he');
    expect(text).toContain('שבוע טוב,');
    expect(text).toContain('5 ריצות, 90% מהתוכנית.');
    expect(text).toContain('הנה השבוע שלך.');
    expect(text).toContain('רצת השבוע');
    expect(text).toContain('7.4 ק״מ יותר משבוע שעבר');
    expect(text).toContain('4 מתוך 5 אימונים');
    expect(text).toContain('פוספס');
    expect(text).toContain('מקום 2');
    expect(text).toContain('2 מקומות משבוע שעבר');
    expect(text).toContain('לא להציג לי את הדבוקה');
    expect(text).toContain('רצנו יחד');
    expect(text).toContain('ריצות באורך מרתון 🏁');
    expect(text).toContain('שיתוף הכרטיס בלבד');
    // The share cards: heading, units, stat labels and the highlight.
    for (const h of ['השבוע של', '62.4ק״מ', '5ריצות', '90%מהתוכנית', 'קצב ממוצע', '5:00שעות', '7.4 ק״מ יותר משבוע שעבר.']) expect(text).toContain(h);
  });

  it('speaks English on its own copy', async () => {
    const text = await walkWeek('en');
    expect(text).toContain('Have a good week,');
    expect(text).toContain('5 runs, 90% of the plan.');
    expect(text).toContain('7.4 km more than last week');
    expect(text).toContain('4 of 5 sessions');
    expect(text).toContain('Missed');
    expect(text).toContain('Place 2');
    expect(text).toContain('2 places from last week');
    expect(text).toContain("Don't show me the pack");
    expect(text).toContain('We ran together');
    expect(text).toContain('Share the card only');
    for (const h of ['The week of', '62.4km', '5Runs', '90%of the plan', 'Average pace', '5:00hours', '7.4 km more than last week.']) expect(text).toContain(h);
    expect(text).not.toMatch(HEBREW);
  });

  it('edits in English too: the stats, the chips and the backgrounds', async () => {
    const text = await walkWeek('en', fullWeek, true);
    for (const h of ['4″ faster than target', '❤️ Average HR 143', '⛰️ 499 m climbed']) expect(text).toContain(h);
    const click = (sel: string) => act(() => { fireEvent.click(document.querySelector(sel)!); });
    const sees = (words: string[]) => {
      const now = document.body.textContent ?? '';
      for (const w of words) expect(now).toContain(w);
      expect(now).not.toMatch(HEBREW);
    };
    click('.wk-edit-go');
    click('.s-collage .wk-tile');
    sees(['Training load', 'Fastest rep', "of the club's km"]);
    // Sleep and the resting pulse are not the club's to put on a runner's card.
    expect(document.querySelector('.wk-menu')?.textContent).not.toMatch(/Resting HR|sleep|of 9/i);
    click('.wk-sheet .ok');
    click('.s-summary .hl .wk-ed');
    sees(['The quality session', '⚡ 10 × 1 km 4″ faster than target', '🏃 Long run 20.4 km', '🔥 3 weeks in a row over 60 km']);
    click('.wk-sheet .ok');
    click('.wk-editbar button:nth-child(2)');
    sees(['Madregot blue', 'Night', 'Ocean', 'Graphite', 'Ember']);
  });

  it('a heading the admin typed stays as typed, in any language', async () => {
    const { cleanLayout } = await import('@/lib/week-story/layout');
    const text = await walkWeek('en', { ...week, layout: cleanLayout({ summary: { heading: '{שם} רץ השבוע' } }) } as Story);
    expect(text).toContain('רץ השבוע');
    expect(text).not.toContain('The week of');
  });

  it('has every key built at run time, and every key lib asks for, in both languages', async () => {
    const { STAT_KEYS, CHIP_KEYS } = await import('@/lib/week-story/card');
    const { THEME_KEYS } = await import('@/lib/week-story/layout');
    const inLib = ['card', 'model'].flatMap((f) => [...readFileSync(`src/lib/week-story/${f}.ts`, 'utf8').matchAll(/\bt\('([A-Za-z0-9_]+)'/g)].map((m) => m[1]));
    expect(inLib.length).toBeGreaterThan(25);
    const keys = [...STAT_KEYS.map((k) => `stat_${k}`), ...CHIP_KEYS.map((k) => `chip_${k}`), ...THEME_KEYS.map((k) => `theme_${k}`), ...inLib];
    for (const ns of [HE.weekStory, EN.weekStory]) expect(keys.filter((k) => !ns[k])).toEqual([]);
    expect(Object.entries(EN.weekStory).filter(([, v]) => HEBREW.test(v))).toEqual([]);
  });
});

// ── ClubNumbers ──────────────────────────────────────────────────────────────────────

const athlete = (id: string, over: Partial<NAthlete> = {}): NAthlete => ({
  id, name: `Runner ${id}`, status: 'active', role: 'runner', isAcademy: false, bandNumber: null, academyJoinedOn: null,
  groupName: 'Group A - SUB 2:30', createdAt: '2026-07-01T10:00:00Z', firstSeenAt: '2026-07-02T10:00:00Z', lastSeenAt: '2026-10-19T10:00:00Z',
  approved: true, watch: true, birthDate: '1990-01-01', gender: 'female', ...over,
});

function clubNumbers() {
  const today = '2026-10-20';
  const runs: NRun[] = [];
  const run = (athleteId: string, date: string, km: number): NRun => ({ athleteId, start: `${date}T06:00:00+00:00`, meters: km * 1000, seconds: km * 300, type: 'running' });
  for (let w = '2026-07-05'; w <= '2026-10-18'; w = addDays(w, 7)) {
    for (const d of [0, 2, 5]) if (addDays(w, d) <= today) runs.push(run('a', addDays(w, d), 10));
    if (w < '2026-10-04') for (const d of [2, 5]) runs.push(run('b', addDays(w, d), 12));
    for (const d of [1, 4]) if (addDays(w, d) <= today) runs.push(run('t', addDays(w, d), 8));
  }
  const out = computeClubNumbers({
    today,
    athletes: [
      athlete('a'), athlete('b', { lastSeenAt: '2026-08-01T00:00:00Z', groupName: 'Group B - SUB 2:35' }),
      athlete('t', { isAcademy: true, bandNumber: 4, academyJoinedOn: '2026-09-06' }),
      athlete('p', { status: 'invited', approved: false, firstSeenAt: null }),
    ],
    runs,
    candidates: [{ id: 'c1', name: 'Cand', source: 'instagram', createdAt: '2026-09-30', athleteId: null, stages: ['form'] }],
    tested: new Set(), formed: new Set(), planned: new Set(),
  });
  return { ...out, access: { admin: true, managers: ['x'] } };
}

const TAB_ORDER = ['overview', 'academy', 'core', 'growth', 'packs', 'insights', 'stability', 'attention'];

async function walkClub(locale: 'he' | 'en', data = clubNumbers()) {
  clubData = data;
  const { ClubNumbers } = await import('@/components/club-numbers/ClubNumbers');
  const { container } = render(wrap(locale, <ClubNumbers />));
  const messages = (locale === 'he' ? HE : EN).clubNumbers;
  let text = '';
  for (const tab of TAB_ORDER) {
    const button = [...container.querySelectorAll('button')].find((b) => b.textContent === messages[`tab_${tab}`])!;
    act(() => { fireEvent.click(button); });
    text += container.textContent ?? '';
  }
  return text;
}

describe('ClubNumbers', () => {
  it('renders the Hebrew copy as before', async () => {
    const text = await walkClub('he');
    expect(text).toContain('מדרגות במספרים');
    expect(text).toContain('רצי מדרגות');
    expect(text).toContain('חברי מועדון');
    expect(text).toContain('ממתינים לאישור');
    expect(text).toContain('מה זה "עומס"?');
    expect(text).toContain('דבוקה 1');
    expect(text).toContain('בלי דבוקה');
    expect(text).toContain('מתאמנים באקדמיה');
    expect(text).toContain('מהריצות יוצאות בין 4:00 ל-8:00');
    expect(text).toContain('רצו כל שבוע מאז ינואר');
    expect(text).toContain('דורש תשומת לב');
    expect(text).toContain('השבוע · א׳–ש׳');
  });

  it('speaks English with no Hebrew left on the screen', async () => {
    const text = await walkClub('en');
    expect(text).toContain('Madregot in numbers');
    expect(text).toContain('Club members');
    expect(text).toContain('Waiting for approval');
    expect(text).toContain('What is "load"?');
    expect(text).toContain('Pack 1');
    expect(text).toContain('No pack');
    expect(text).toContain('Trainees in the academy');
    expect(text).toContain('Needs attention');
    expect(text).not.toMatch(HEBREW);
  });

  it.each(['he', 'en'] as const)('age groups: four with a number, or one line that says why not; without them the page is as before (%s)', async (locale) => {
    const words = (locale === 'he' ? HE : EN).clubNumbers;
    const whole = clubNumbers();
    const as = (counts: Array<number | null>) => ({ ...whole, insights: { ...whole.insights, ages: [], ageGroups: (['under30', '30-34', '35-39', '40plus'] as const).map((group, i) => ({ group, count: counts[i] })) } });
    const why = words.ageAllHidden.replace('{min}', '4');
    const old = await walkClub(locale, whole);
    expect(old).toContain('20–29');
    expect(old).not.toContain(why);
    cleanup();
    const hidden = await walkClub(locale, as([null, null, null, null]));
    expect(hidden).toContain(why);
    expect(hidden).not.toContain('30–34');
    cleanup();
    const shown = await walkClub(locale, as([5, 14, 12, 9]));
    expect(shown).toContain(`5${words.ageUpTo29}1430–341235–39940+`);
    expect(shown).not.toContain(why);
  });

  // 1.1 and 2.1.2027: the year's first Sunday is 3.1, so no week of it counts yet.
  it.each(['he', 'en'] as const)('before the first week of the year is over, "every week since January" is not said (%s)', async (locale) => {
    const words = (locale === 'he' ? HE : EN).clubNumbers;
    const whole = clubNumbers();
    const early = { ...whole, stability: { ...whole.stability, everyWeekSinceJan: 0, weeksSinceJan: 0 } };
    const text = await walkClub(locale, early);
    expect(text).not.toContain(words.everyWeekSinceJan);
    expect(text).not.toContain(words.weeksStraight.replace('<num>{n}</num>', '0'));
    expect(text).toContain(words.threePlus8);
    cleanup();
    expect(await walkClub(locale, { ...early, stability: { ...early.stability, weeksSinceJan: 1 } })).toContain(words.everyWeekSinceJan);
  });
});
