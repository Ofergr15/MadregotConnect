// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { KIND_LABEL as MEETUP_KIND, addDaysIso, dayHeading } from '@/lib/runs/meetups';
import { KIND_LABEL as FOLDER_KIND } from '@/lib/photos/folder-kind';
import type { PaceAtHr } from '@/lib/fitness/pace-at-hr';

/**
 * i18n sweep 6 (after #926, #930, #957, #963, #975): run-together's NewRunSheet, the
 * quality-session SessionPhotos, the pack share flow, the profile's PaceAtHrCard and the photo
 * FolderMenu. Their copy lives in messages/{he,en}.json under `newRunSheet`, `qsSessionPhotos`,
 * `packShareFlow`, `paceAtHr` and `folderMenu`. Hebrew renders as before; English has no Hebrew
 * left except what still comes from lib (the meetup kinds and day headings, the folder kinds).
 */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = he as unknown as Record<string, Ns>;
const EN = en as unknown as Record<string, Ns>;

const { stub, apiData, share } = vi.hoisted(() => {
  const nothing = () => null;
  return {
    /** Every component a module exports drawn as nothing; hooks, helpers and constants kept. */
    stub: (mod: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(mod).map(([k, v]) => [k, typeof v === 'function' && /^[A-Z]/.test(k) ? nothing : v])),
    apiData: { fn: ((_url: string) => undefined) as (url: string) => unknown },
    share: { fail: false, fits: true },
  };
});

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
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/impersonation', () => ({ useIsSuperUser: () => false, STAFF_ROLES: ['admin', 'coach'] }));
// NewRunSheet's map and its preview card (the card has its own copy).
vi.mock('@/lib/leaflet', () => ({ loadLeaflet: () => new Promise(() => {}) }));
vi.mock('@/components/run-together/parts', async (o) => stub(await o()));
// The pack flow: the editor is a button that applies a look; the drawing is a blob.
vi.mock('@/components/share/WorkoutShareEditor', () => ({
  WorkoutShareEditor: ({ applyAll }: { applyAll: { onApply: (l: unknown, p: null) => void } }) => (
    <button type="button" data-testid="apply" onClick={() => applyAll.onApply({ cardLang: 'he' }, null)}>apply</button>
  ),
}));
vi.mock('@/lib/feed-client', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  fetchFeedItemByActivity: async (id: string) => {
    if (share.fail) throw new Error('no');
    return { item: { id, activity: { activityName: 'Run' } } };
  },
}));
vi.mock('@/lib/feed/project', async (o) => ({ ...(await o<Record<string, unknown>>()), withoutHeartRate: (i: unknown) => i }));
vi.mock('@/lib/feed/share-image', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  renderShareCard: async () => new Blob(['x'], { type: 'image/png' }),
  shareCard: async () => 'shared',
}));
vi.mock('@/lib/share/workout-look', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  fitLook: (l: unknown) => l,
  lookFits: () => share.fits,
  lookRenderOptions: () => ({}),
  loadLook: () => null,
  saveLook: () => {},
}));
vi.mock('@/lib/features/use-feature', () => ({ useFeature: () => false }));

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

afterEach(() => { cleanup(); apiData.fn = () => undefined; share.fail = false; share.fits = true; vi.unstubAllGlobals(); });

beforeAll(() => {
  Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition: () => {} }, configurable: true });
  if (!URL.createObjectURL) Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} });
  else vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
});

describe.each([
  ['newRunSheet', 'components/run-together/NewRunSheet.tsx', 25],
  ['qsSessionPhotos', 'components/quality-session/SessionPhotos.tsx', 20],
  ['packShareFlow', 'components/share/PackShareFlow.tsx', 15],
  ['paceAtHr', 'components/profile/PaceAtHrCard.tsx', 10],
  ['folderMenu', 'components/photos/FolderMenu.tsx', 14],
])('%s copy', (ns, file, min) => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(EN[ns]).sort()).toEqual(Object.keys(HE[ns]).sort());
  });
  it('keeps the keys sorted', () => {
    expect(Object.keys(HE[ns])).toEqual(Object.keys(HE[ns]).sort());
    expect(Object.keys(EN[ns])).toEqual(Object.keys(EN[ns]).sort());
  });
  it('every literal key the screen asks for is in he.json', () => {
    const src = readFileSync(`src/${file}`, 'utf8');
    const keys = [...src.matchAll(/\bt(?:\.rich)?\('([A-Za-z0-9_]+)'/g)].map((m) => m[1]);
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
  it('a label per period, per run kind and per weekday', () => {
    for (const p of ['3m', '2m', '1y']) expect(HE.paceAtHr[`period_${p}`]).toBeTruthy();
    for (const k of ['easy', 'progressive', 'interval']) expect(HE.paceAtHr[`kind_${k}`]).toBeTruthy();
    for (let d = 0; d < 7; d++) expect(EN.paceAtHr[`day_${d}`]).toBeTruthy();
    expect(HE.paceAtHr.day_0).toBe('ראשון');
    expect(HE.paceAtHr.day_6).toBe('שבת');
  });
});

describe('the counts', () => {
  it('Hebrew keeps its one form; English says one or many', () => {
    expect(tr('he', 'qsSessionPhotos')('pulledSome', { n: 3, found: 9 })).toBe('נמשכו 3 תמונות מתוך 9. אפשר להסיר ולהחליף.');
    expect(tr('he', 'qsSessionPhotos')('pulledAll', { n: 1 })).toBe('נמשכו 1 תמונות.');
    expect(tr('en', 'qsSessionPhotos')('pulledAll', { n: 1 })).toBe('Pulled 1 photo.');
    expect(tr('en', 'qsSessionPhotos')('pulledSome', { n: 6, found: 9 })).toBe('Pulled 6 photos of 9. They can be removed and replaced.');
    expect(tr('he', 'qsSessionPhotos')('inFeedTold', { told: 12 })).toBe('✓ בפיד · נשלחה הודעה ל־12');
    expect(tr('he', 'packShareFlow')('savedN', { n: 3 })).toBe('נשמרו 3 תמונות');
    expect(tr('en', 'packShareFlow')('savedN', { n: 1 })).toBe('1 image saved');
    expect(tr('en', 'packShareFlow')('header', { n: 3 })).toBe('3 packs · same look');
    expect(tr('he', 'folderMenu')('photos', { count: 24 })).toBe('24 תמונות');
    expect(tr('en', 'folderMenu')('photos', { count: 1 })).toBe('1 photo');
  });
  it('the session photos messages the screen sets on its own', () => {
    expect(HE.qsSessionPhotos.notShared).toBe('אין גישה לתיקייה. בדרייב: שיתוף ← "כל מי שיש לו את הקישור".');
    expect(HE.qsSessionPhotos.badLink).toBe('הקישור לא תקין — צריך להתחיל ב־https://');
    expect(HE.qsSessionPhotos.updated).toBe('✓ עודכן בפיד');
    expect(HE.folderMenu.copied).toBe('הקישור הועתק');
    expect(HE.folderMenu.failed).toBe('לא הצליח. אפשר לנסות שוב.');
  });
});

// ── NewRunSheet ─────────────────────────────────────────────────────────────

const TODAY = '2026-12-16';
const ME = { id: 'me', name: 'Noa Barak', avatarUrl: null, pack: 2 } as never;

async function newRun(locale: 'he' | 'en', spots: Array<{ name: string; lat: number; lng: number }> = []) {
  const { NewRunSheet } = await import('@/components/run-together/NewRunSheet');
  await act(async () => {
    render(wrap(locale, <NewRunSheet open onClose={() => {}} onPosted={() => {}} spots={spots} today={TODAY} me={ME} myPace="5:10" />));
  });
  return text();
}
const meetupLib = () => [
  ...Object.values(MEETUP_KIND),
  ...Array.from({ length: 7 }, (_, i) => dayHeading(addDaysIso(TODAY, i), TODAY).title),
];

describe('NewRunSheet', () => {
  beforeAll(async () => { await import('@/components/run-together/NewRunSheet'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await newRun('he');
    expect(t).toContain('ריצה חדשה');
    expect(t).toContain('איזו ריצה');
    expect(t).toContain('שעה אחרת…');
    expect(t).toContain('איפה נפגשים');
    expect(t).toContain('10 ק״מ');
    expect(t).toContain('הקצב הרגיל שלך');
    expect(t).toContain('משהו להוסיף? (לא חובה)');
    expect(t).toContain('דבוקה 2');
    expect(t).toContain('מי שרץ בקצב שלך');
    expect(t).toContain('כולם יראו בלוח בכל מקרה');
    expect(t).toContain('איפה שאני');
    expect(aria('ריצה חדשה')).not.toBeNull();
    expect(aria('מרחק +')).not.toBeNull();
    expect(document.querySelector('input[placeholder="שם המקום — למשל ״הכניסה לפארק, ליד החניה״"]')).not.toBeNull();
    await act(async () => { fireEvent.click(byText('פרסום')!); });
    expect(text()).toContain('איפה נפגשים? בחרו מקום או סמנו על המפה');
  });
  it('speaks English with no Hebrew left but the meetup kinds and days', async () => {
    const t = await newRun('en');
    expect(t).toContain('New run');
    expect(t).toContain('What kind of run');
    expect(t).toContain('10 km');
    expect(t).toContain('Pack 2');
    expect(t).toContain('Where I am');
    expect(aria('Distance +')).not.toBeNull();
    expect(without(t, meetupLib())).not.toMatch(HEBREW);
  });
  it('names the field the server turned down', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ field: 'startTime' }), { status: 400 }));
    await newRun('en', [{ name: 'Park', lat: 32, lng: 34.8 }]);
    await act(async () => { fireEvent.click(byText('Publish')!); });
    expect(text()).toContain("The time isn't valid");
  });
});

// ── SessionPhotos ───────────────────────────────────────────────────────────

const PHOTO = { path: 'p/1.jpg', url: 'https://x.y/1.jpg', w: 10, h: 10 };

async function sessionPhotos(locale: 'he' | 'en', withCard: boolean) {
  apiData.fn = (url) => (url.startsWith('/api/quality-session/photos')
    ? (withCard ? { card: { id: 'c1', link: 'https://photos.app.goo.gl/abc', media: [PHOTO] } } : { card: null, folder: 'https://drive.google.com/drive/folders/f1' })
    : undefined);
  const { SessionPhotos } = await import('@/components/quality-session/SessionPhotos');
  await act(async () => { render(wrap(locale, <SessionPhotos date="2026-12-15" />)); });
  return text();
}

describe('SessionPhotos', () => {
  beforeAll(async () => { await import('@/components/quality-session/SessionPhotos'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await sessionPhotos('he', false);
    expect(t).toContain('📸 תמונות מהאימון');
    expect(t).toContain('📂 התיקייה של הבוקר בדרייב — להעלות לשם');
    expect(t).toContain('תמונות שעולות לתיקייה מגיעות לפיד לבד, בדיקה כל חצי שעה עד 15:00.');
    expect(t).toContain('קישור לכל התמונות');
    expect(t).toContain('כמה תמונות לפיד (לא חובה, עד 6)');
    expect(t).toContain('להודיע למי שסימן "מגיע" לאימון');
    expect(t).toContain('לפרסם בפיד');
    cleanup();
    const c = await sessionPhotos('he', true);
    expect(c).toContain('כבר בפיד — אפשר לעדכן');
    expect(c).toContain('לעדכן בפיד');
    expect(c).toContain('להסיר מהפיד');
    expect(aria('להסיר תמונה')).not.toBeNull();
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await sessionPhotos('en', false);
    expect(t).toContain('📸 Photos from the session');
    expect(t).toContain('A few photos for the feed (optional, up to 6)');
    expect(t).not.toMatch(HEBREW);
    cleanup();
    const c = await sessionPhotos('en', true);
    expect(c).toContain('Already in the feed');
    expect(c).toContain('Remove from the feed');
    expect(c).not.toMatch(HEBREW);
  });
});

// ── PackShareFlow ───────────────────────────────────────────────────────────

const PACKS = [1, 2, 3].map((pack) => ({
  pack, title: `Pack ${pack} · Tuesday`, chosen: `a${pack}`,
  runners: [{ id: `a${pack}`, name: `Runner ${pack}`, km: 12.34, paceSec: 300 }, { id: `b${pack}`, name: `Other ${pack}`, km: 10, paceSec: null }],
}));

async function packFlow(locale: 'he' | 'en') {
  const { PackShareFlow } = await import('@/components/share/PackShareFlow');
  await act(async () => { render(wrap(locale, <PackShareFlow packs={PACKS} onClose={() => {}} />)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  await act(async () => { fireEvent.click(document.querySelector('[data-testid="apply"]')!); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return text();
}

describe('PackShareFlow', () => {
  beforeAll(async () => { await import('@/components/share/PackShareFlow'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    share.fits = false;
    const t = await packFlow('he');
    expect(t).toContain('3 הדבוקות · אותו מראה');
    expect(t).toContain('למראה');
    expect(t).toContain('כל כרטיס עם הריצה והמספרים של הרץ מהדבוקה');
    expect(t).toContain('בלי GPS · מראה אחר');
    expect(t).toContain('החלפה');
    expect(t).toContain('המראה נשמר — בפעם הבאה מתחילים ממנו');
    expect(t).toContain('שיתוף לסטורי · 1 מתוך 3');
    expect(t).toContain('שמירת 3 התמונות');
    expect(aria('סגירה')).not.toBeNull();
    await act(async () => { fireEvent.click(byText('החלפה')!); });
    expect(text()).toContain('Pack 1 · מי בכרטיס?');
    expect(text()).toContain('המראה נשאר — רק הנתונים מתחלפים');
    expect(text()).toContain('12.3 ק״מ');
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await packFlow('en');
    expect(t).toContain('3 packs · same look');
    expect(t).toContain('Share to story · 1 of 3');
    expect(t).toContain('Save the 3 images');
    await act(async () => { fireEvent.click(byText('Swap')!); });
    expect(text()).toContain("Pack 1 · who's on the card?");
    expect(text()).toContain('12.3 km');
    expect(text()).not.toMatch(HEBREW);
  });
  it('says which pack failed to open', async () => {
    share.fail = true;
    const { PackShareFlow } = await import('@/components/share/PackShareFlow');
    await act(async () => { render(wrap('he', <PackShareFlow packs={PACKS} onClose={() => {}} />)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(text()).toMatch(/לא הצלחתי לפתוח את הריצה של Pack \d · Tuesday/);
    expect(text()).toContain('סגירה');
  });
});

// ── PaceAtHrCard ────────────────────────────────────────────────────────────

const pts = (paces: Array<number | null>) => paces.map((p, i) => ({ date: `2026-1${1 + Math.floor(i / 4)}-0${1 + (i % 4)}`, paceSecPerKm: p }));
const PACE: PaceAtHr = {
  bands: { 140: pts([340, 335, 330, 325]), 145: pts([320, 318, 312, 300]) } as unknown as PaceAtHr['bands'],
  headline: { band: 145, from: 320, to: 300 },
  runs: [
    { id: 'r1', date: '2026-12-13', km: 10.5, kind: 'easy' },
    { id: 'r2', date: '2026-12-15', km: 8, kind: 'interval' },
    { id: 'r3', date: '2026-12-12', km: 14, kind: 'progressive' },
  ],
};

async function paceCard(locale: 'he' | 'en') {
  apiData.fn = (url) => (url.includes('/pace-at-hr') ? PACE : undefined);
  const { PaceAtHrCard } = await import('@/components/profile/PaceAtHrCard');
  render(wrap(locale, <PaceAtHrCard athleteId="a1" owner />));
  return text();
}

describe('PaceAtHrCard', () => {
  beforeAll(async () => { await import('@/components/profile/PaceAtHrCard'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await paceCard('he');
    expect(t).toContain('כושר · קצב באותו דופק');
    expect(t).toContain('4 שבועות לכל נקודה');
    expect(t).toContain('3 חודשים');
    expect(t).toContain('חודשיים');
    expect(t).toContain('בדופק 145–150 הקצב היום');
    expect(t).toContain('5:00 לק״מ');
    expect(t).toContain('(▲ 20 שנ׳ מהר יותר)');
    expect(t).toContain('לעומת 5:20 לק״מ בתחילת התקופה — אותו דופק');
    expect(t).toContain('↑ מהר יותר');
    expect(t).toContain('אילו ריצות נספרו');
    expect(t).toContain('2 נספרו · 1 אינטרוולים בחוץ');
    expect(t).toContain('ראשון 13.12 · 10.5 ק״מ');
    expect(t).toContain('פרוגרסיב');
    expect(aria('קצב לפי טווח דופק')).not.toBeNull();
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await paceCard('en');
    expect(t).toContain('At 145–150 bpm, today');
    expect(t).toContain('(▲ 20 s faster)');
    expect(t).toContain('Sunday 13.12 · 10.5 km');
    expect(t).toContain('2 counted · 1 interval runs left out');
    expect(t).not.toMatch(HEBREW);
  });
  it('a slower pace reads as slower', () => {
    expect(HE.paceAtHr.deltaDown).toBe('(▼ <ltr>{s}</ltr> שנ׳ לאט יותר)');
    expect(EN.paceAtHr.deltaDown).toBe('(▼ <ltr>{s}</ltr> s slower)');
  });
});

// ── FolderMenu ──────────────────────────────────────────────────────────────

const FOLDER = { id: 'f1', title: 'Night race', count: 24, kind: 'race' as const, tags: ['5k'], pinned: false };

async function folderMenu(locale: 'he' | 'en') {
  const { FolderMenu } = await import('@/components/photos/FolderMenu');
  render(wrap(locale, <FolderMenu folder={FOLDER} staff onClose={() => {}} onChanged={() => {}} onDownloadAll={() => {}} onPickCover={() => {}} />));
  return text();
}

describe('FolderMenu', () => {
  beforeAll(async () => { await import('@/components/photos/FolderMenu'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await folderMenu('he');
    expect(t).toContain('24 תמונות');
    expect(t).toContain('לפתוח בגוגל דרייב');
    expect(t).toContain('להעתיק קישור לתיקייה');
    expect(t).toContain('להוריד תמונות');
    expect(t).toContain('למנהל');
    expect(t).toContain('להצמיד למעלה');
    expect(t).toContain(`סוג ותגיות · ${FOLDER_KIND.race} · #5k`);
    expect(t).toContain('לבחור תמונת שער');
    fireEvent.click(byText('לשנות שם')!);
    expect(text()).toContain('רק השם באפליקציה. בדרייב השם לא משתנה.');
    expect(byText('לשמור')).toBeTruthy();
  });
  it('speaks English with no Hebrew left but the folder kinds', async () => {
    const t = await folderMenu('en');
    expect(t).toContain('24 photos');
    expect(t).toContain('Open in Google Drive');
    expect(t).toContain(`Kind and tags · ${FOLDER_KIND.race} · #5k`);
    expect(without(t, Object.values(FOLDER_KIND))).not.toMatch(HEBREW);
    fireEvent.click(byText('Kind and tags')!);
    expect(aria('Another tag')).not.toBeNull();
    expect(byText('Add')).toBeTruthy();
  });
});
