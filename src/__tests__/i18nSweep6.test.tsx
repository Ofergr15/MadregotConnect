// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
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
  ['paceAtHr', 'components/profile/PaceAtHrCard.tsx', 10],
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

