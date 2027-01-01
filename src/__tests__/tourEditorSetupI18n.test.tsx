// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { KIND_REQUIRED_TEXT } from '@/lib/academy/kind-choice';

/**
 * The i18n sweep's second three screens (after #926): LiveTour (the app showing itself),
 * the academy's WorkoutEditor (a book entry) and SetupGate (the required setup). Their copy
 * lives in messages/{he,en}.json under `liveTour`, `academyWorkoutEditor` and `setupGate`.
 * Hebrew renders as before; English has no Hebrew left except what still comes from lib
 * (`KIND_REQUIRED_TEXT`). The book's kind and effort names moved to `academyBookVocab` in sweep 4.
 */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = he as unknown as Record<string, Ns>;
const EN = en as unknown as Record<string, Ns>;

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/feed',
}));
let setupData: unknown = null;
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: () => ({ data: setupData, error: undefined, isLoading: false, mutate: async () => {} }),
}));
vi.mock('@/lib/install/use-computer', () => ({ useIsComputer: () => false }));
vi.mock('@/lib/nav-items', () => ({ useNavIdentity: () => ({ isAcademyMember: false, isAcademyOnly: false }) }));
vi.mock('@/lib/pwa', () => ({ isInAppBrowser: () => false, isIosDevice: () => false, isStandalone: () => false, subscribeToPush: async () => ({ ok: true }) }));
vi.mock('@/lib/auth/install-key', () => ({ pointManifestAt: () => {} }));

const wrap = (locale: 'he' | 'en', node: React.ReactNode) => (
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>
);
const text = () => document.body.textContent ?? '';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.each([
  ['liveTour', 'components/onboarding/LiveTour.tsx', 't', 40],
  ['academyWorkoutEditor', 'components/academy/WorkoutEditor.tsx', 't', 40],
  ['setupGate', 'components/setup/SetupGate.tsx', 'ts', 60],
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
});

describe('the keys built at run time exist', () => {
  it('WorkoutEditor: a step name per kind and a help line per problem', () => {
    for (const k of ['easy', 'continuous', 'reps', 'hr']) expect(HE.academyWorkoutEditor[`step_${k}`]).toBeTruthy();
    const src = readFileSync('src/components/academy/WorkoutEditor.tsx', 'utf8');
    const help = [...src.matchAll(/'(help_[A-Za-z]+)'/g)].map((m) => m[1]);
    expect(help).toHaveLength(5);
    expect(help.filter((k) => !(k in HE.academyWorkoutEditor))).toEqual([]);
  });
  it('SetupGate: a label per size', () => {
    for (const k of ['shoeSize', 'shirtSize', 'pantsSize', 'tightsSize', 'socksSize']) expect(HE.setupGate[`size_${k}`]).toBeTruthy();
  });
  it('LiveTour: the labels it looks for on the screens are the screens\' own messages', () => {
    const src = readFileSync('src/components/onboarding/LiveTour.tsx', 'utf8');
    const keys = [...new Set([...src.matchAll(/\bui\('([A-Za-z]+)\.([A-Za-z]+)'/g)].map((m) => `${m[1]}.${m[2]}`))];
    expect(keys.length).toBeGreaterThan(8);
    expect(keys.filter((k) => { const [a, b] = k.split('.'); return !HE[a]?.[b] || !EN[a]?.[b]; })).toEqual([]);
    // The ones the tour used to spell out in Hebrew are the same words.
    expect(HE.feed.viewDetails).toBe('לצפייה בריצה המלאה');
    expect(HE.runPage.analysisTitle).toBe('ניתוח');
    expect(HE.nav.more).toBe('עוד');
    expect(HE.profile.tabPrs).toBe('שיאים');
    expect(HE.photosPage.photoN).toBe('תמונה {n}');
  });
});

// ── LiveTour ───────────────────────────────────────────────────────────────────

async function openTour(locale: 'he' | 'en') {
  const { LiveTour, startLiveTour } = await import('@/components/onboarding/LiveTour');
  render(wrap(locale, <LiveTour />));
  act(() => { startLiveTour(); });
  return text();
}

describe('LiveTour', () => {
  it('opens on the Hebrew intro as before', async () => {
    const t = await openTour('he');
    expect(t).toContain('סיור של דקה');
    expect(t).toContain('בואו נראה לכם את האפליקציה');
    expect(t).toContain('אני לוחץ ועובר בין המסכים, אתם רק מסתכלים. אפשר לעצור בכל רגע.');
    expect(t).toContain('יאללה');
    expect(t).toContain('אחר כך');
  });
  it('opens in English with no Hebrew left', async () => {
    const t = await openTour('en');
    expect(t).toContain('A one-minute tour');
    expect(t).toContain('Let us show you the app');
    expect(t).toContain("Let's go");
    expect(t).not.toMatch(HEBREW);
  });
  it('keeps the step copy verbatim in Hebrew', () => {
    expect(HE.liveTour.step_stories_title).toBe('הסטוריז של המועדון');
    expect(HE.liveTour.step_gallery_body).toBe('מחליקים לתמונה הבאה, מגדילים בשתי אצבעות, וגוררים למטה כדי לסגור. "שמירה" — והיא בטלפון.');
    expect(HE.liveTour.step_done_title).toBe('זהו, אתם מוכנים 🎉');
    expect(Object.keys(HE.liveTour).filter((k) => k.startsWith('step_'))).toHaveLength(32);
    expect(Object.values(EN.liveTour).filter((v) => HEBREW.test(v))).toEqual([]);
  });
});

// ── WorkoutEditor (academy) ──────────────────────────────────────────────────────────

const LIB_HEBREW = [KIND_REQUIRED_TEXT]
  .sort((a, b) => b.length - a.length);
const withoutLib = (s: string) => LIB_HEBREW.reduce((acc, w) => acc.split(w).join(''), s);

async function buildWorkout(locale: 'he' | 'en') {
  const { WorkoutEditor } = await import('@/components/academy/WorkoutEditor');
  const { container } = render(wrap(locale, <WorkoutEditor canWriteCanon onSave={() => {}} onCancel={() => {}} />));
  // One of each step kind, from the add buttons (the last four buttons with a plus).
  const adds = () => Array.from(container.querySelectorAll('button')).filter((b) => b.querySelector('svg') && b.className.includes('text-brand-700'));
  for (let k = 0; k < 4; k++) act(() => { fireEvent.click(adds()[k]); });
  act(() => { fireEvent.click(container.querySelector('button[aria-expanded]')!); });
  act(() => { fireEvent.click(Array.from(container.querySelectorAll('button[aria-pressed]')).at(-1)!); }); // the academy shelf
  return text();
}

describe('WorkoutEditor (academy)', () => {
  it('renders the Hebrew copy as before', async () => {
    const t = await buildWorkout('he');
    expect(t).toContain('אימון חדש');
    expect(t).toContain('שם האימון');
    expect(t).toContain('ספר האקדמיה');
    expect(t).toContain('כל המלווים יראו את האימון הזה וידחפו ממנו. זה מה שהופך אותו לאימון מאושר.');
    expect(t).toContain('מבנה האימון');
    expect(t).toContain('ריצה קלה');
    expect(t).toContain('בלוק דופק');
    expect(t).toContain('מנוחה (שנ׳)');
    expect(t).toContain('דופק מ־ (%)');
    expect(t).toContain('בלי קצבים בהערה. הקצב נגזר לכל מתאמן מהטסט שלו, והערה עם 4:05 מודפסת על השעון כמו שהיא.');
    expect(t).toContain('כך זה ייראה בספר');
    expect(t).toContain('ללא שם');
    expect(t).toContain('דוגמה: מתאמן שהסף שלו 5:00 לק״מ');
    expect(t).toContain('לכל מתאמן זה יוצא אחרת. אימון בספר לא מחזיק קצב — הוא מחזיק אחוז מהסף.');
    expect(t).toContain('לאימון צריך שם — זה מה שתחפש בספר.');
    expect(t).toContain('שמירה בספר');
    expect(document.querySelector('button[aria-label="הסרת סדרה"]')).not.toBeNull();
  });

  it('speaks English with no Hebrew left beyond the kind-required line', async () => {
    const t = await buildWorkout('en');
    expect(t).toContain('New workout');
    expect(t).toContain('Workout structure');
    expect(t).toContain('Heart-rate block');
    expect(t).toContain('Example: a trainee whose threshold is 5:00 per km');
    expect(t).toContain('The workout needs a name');
    expect(t).toContain('Save to the book');
    expect(withoutLib(t)).not.toMatch(HEBREW);
    expect(document.querySelector('button[aria-label="Remove Set"]')).not.toBeNull();
  });

  it('asks twice before taking an entry off the shelf', async () => {
    const { WorkoutEditor } = await import('@/components/academy/WorkoutEditor');
    render(wrap('he', <WorkoutEditor canWriteCanon={false} onSave={() => {}} onArchive={() => {}} onCancel={() => {}}
      initial={{ name: 'x', kind: 'easy', notes: null, steps: [], scope: 'mine', kindConfirmed: true } as never} />));
    act(() => { fireEvent.click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'הוצאה מהספר')!); });
    expect(text()).toContain('האימון יפסיק להופיע בספר. תוכניות שכבר נשלחו לא משתנות.');
    expect(text()).toContain('להוציא מהספר');
    expect(text()).toContain('להשאיר');
  });
});

// ── SetupGate ───────────────────────────────────────────────────────────────────

const noSizes = { shoeSize: null, shirtSize: null, pantsSize: null, tightsSize: null, socksSize: null };
const base = { applicable: true, strava: true, garmin: false, push: false, sizes: noSizes, birthDate: null, heightCm: null };

async function gate(locale: 'he' | 'en', data: object) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  setupData = data;
  const { SetupGate } = await import('@/components/setup/SetupGate');
  const r = render(wrap(locale, <SetupGate />));
  await act(async () => {});
  return { ...r, rerenderWith: async (next: object) => { setupData = next; r.rerender(wrap(locale, <SetupGate />)); await act(async () => {}); } };
}

describe('SetupGate', () => {
  it('walks the Hebrew steps as before', async () => {
    const g = await gate('he', base);
    expect(document.querySelector('[aria-label="שלב 1 מתוך 4"] [aria-current="step"]')?.textContent).toBe('התקנה');
    expect(text()).toContain('ברוכים הבאים');
    expect(text()).toContain('הבקשה שלך אושרה');
    expect(text()).toContain('התקנה בלחיצה אחת, בלי חנות אפליקציות');
    expect(text()).toContain('לא מצליחים להתקין? ממשיכים בדפדפן');
    expect(document.querySelector('[aria-label="הגדרת האפליקציה"]')).not.toBeNull();

    await g.rerenderWith({ ...base, browserChosen: true });
    expect(text()).toContain('מחברים את Garmin');
    expect(text()).toContain('Strava כבר מחובר מההרשמה. עכשיו Garmin — כדי שנוכל לדחוף לכם אימונים לשעון.');
    expect(text()).toContain('הכי שווה: שניהם מחוברים');

    await g.rerenderWith({ ...base, browserChosen: true, garmin: true });
    expect(text()).toContain('מפעילים התראות');
    expect(text()).toContain('המאמן ענה על האימון שלך');
    expect(text()).toContain('הפעלת התראות');

    await g.rerenderWith({ ...base, browserChosen: true, garmin: true, push: true });
    expect(text()).toContain('עוד 7 פרטים');
    expect(text()).toContain('נשארו 7 · שמירה');
    expect(text()).toContain('מידות ביגוד');
    expect(text()).toContain('מכנסיים קצרים');
    expect(text()).toContain('תאריך לידה');
    expect(text()).toContain('לא חובה');

    await g.rerenderWith({ ...base, browserChosen: true, garmin: true, push: true, strava: false, birthDate: '1990-01-01', heightCm: 170, sizes: { shoeSize: '42', shirtSize: 'M', pantsSize: 'M', tightsSize: 'M', socksSize: '39-42' } });
    expect(text()).toContain('הכל מוכן');
    expect(text()).toContain('נתראה באימון הבא');
    expect(text()).toContain('Garmin מחובר');
    expect(text()).toContain('ממשיכים בדפדפן');
    expect(text()).toContain('התראות פועלות');
    expect(text()).toContain('לאפליקציה');
  });

  it('says one detail left in the singular', async () => {
    await gate('he', { ...base, browserChosen: true, garmin: true, push: true, birthDate: '1990-01-01', heightCm: 170, sizes: { ...noSizes, shoeSize: '42', shirtSize: 'M', pantsSize: 'M', tightsSize: 'M' } });
    expect(text()).toContain('עוד 1 פרט');
    expect(text()).toContain('נשאר 1 · שמירה');
  });

  it('speaks English with no Hebrew left on any step', async () => {
    const g = await gate('en', base);
    expect(document.querySelector('[aria-label="Step 1 of 4"] [aria-current="step"]')?.textContent).toBe('Install');
    expect(text()).toContain('Welcome');
    expect(text()).not.toMatch(HEBREW);
    await g.rerenderWith({ ...base, browserChosen: true });
    expect(text()).toContain('Connect Garmin');
    expect(text()).not.toMatch(HEBREW);
    await g.rerenderWith({ ...base, browserChosen: true, garmin: true });
    expect(text()).toContain('Turn on notifications');
    expect(text()).not.toMatch(HEBREW);
    await g.rerenderWith({ ...base, browserChosen: true, garmin: true, push: true });
    expect(text()).toContain('7 more details');
    expect(text()).toContain('7 left · Save');
    expect(text()).not.toMatch(HEBREW);
    await g.rerenderWith({ ...base, browserChosen: true, garmin: true, push: true, birthDate: '1990-01-01', heightCm: 170, sizes: { shoeSize: '42', shirtSize: 'M', pantsSize: 'M', tightsSize: 'M', socksSize: '39-42' } });
    expect(text()).toContain('All set');
    expect(text()).toContain('Strava and Garmin connected');
    expect(text()).not.toMatch(HEBREW);
  });
});
