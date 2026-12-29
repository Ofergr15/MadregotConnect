// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { bidiNames } from '@/lib/academy/coach-picker';
import { PIN_LABEL } from '@/lib/publish/pin';
import { WELCOME_KEY } from '@/lib/role-views';

/**
 * i18n sweep 7 (after #926, #930, #957, #963, #975, #993): the academy's MemberSheet and
 * AcademyThreadPanel, the publish preview, the access hub's RoleTabs and RoleWelcome. Their
 * copy lives in messages/{he,en}.json under `memberSheet`, `academyThreadPanel`,
 * `publishPreview`, `roleTabs` and `roleWelcome`. Hebrew renders as before; English has no
 * Hebrew left except what still comes from lib (the pin lengths, the list joiner).
 */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = he as unknown as Record<string, Ns>;
const EN = en as unknown as Record<string, Ns>;

const { apiData, viewing, welcomeTabs } = vi.hoisted(() => ({
  apiData: { fn: ((_url: string) => undefined) as (url: string) => unknown, error: undefined as unknown },
  viewing: { on: false },
  welcomeTabs: { list: [] as Array<{ tab: string; labelKey: string }> },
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
  ConfirmSheet: ({ open, description }: { open: boolean; description?: ReactNode }) => (open ? <div data-testid="confirm">{description}</div> : null),
}));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (url: string | null) => ({ data: url ? apiData.fn(url) : undefined, error: apiData.error, isLoading: false, mutate: async () => {} }),
}));
vi.mock('@/lib/view-as-person', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  isViewingPerson: () => viewing.on,
  startViewingAs: () => {},
}));
// MemberSheet: the progress card has its own copy; it draws only the block it is handed.
vi.mock('@/components/profile/AthleteProgress', () => ({ AthleteProgress: ({ afterWeek }: { afterWeek?: ReactNode }) => <div>{afterWeek}</div> }));
vi.mock('@/components/academy/CoachPairing', () => ({ CoachPairing: () => null }));
vi.mock('@/components/SizedImg', () => ({ SizedImg: () => null }));
// The thread panel: no Stream, no Supabase session, no silent retry.
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }) }));
vi.mock('@/lib/stream/client', () => ({ useStreamTokenState: () => ({ data: null, failed: false }), useConnectedStreamClient: () => undefined }));
vi.mock('@/lib/academy/open-retry', () => ({ createOpenRetry: () => ({ fail: () => null, exhausted: true }) }));
vi.mock('@/components/academy/ChatList', () => ({ ChatAvatar: () => null }));
vi.mock('@/components/academy/ThreadTranscript', () => ({
  ThreadTranscript: ({ readOnly, quickReplies }: { readOnly?: { label: string }; quickReplies?: string[] }) => (
    <div data-testid="transcript">{readOnly?.label}{quickReplies?.join(' | ')}</div>
  ),
}));
// The publish preview: the feed's own cards and circles have their own copy.
vi.mock('@/components/FeedCard', () => ({ FeedCard: () => <div>card</div> }));
vi.mock('@/components/feed/CelebrationStories', () => ({ Circle: () => null, ClubCircle: () => null }));
vi.mock('@/components/feed/PinnedPosts', () => ({ PinnedFrame: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('@/components/publish/PhonePreview', () => ({ PhoneFrame: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
// RoleWelcome: a signed-in account; which tabs the new view adds is set per test.
vi.mock('@/lib/nav-items', () => ({
  useNavIdentity: () => ({ accountKnown: true, previewRole: null, isSuper: false, ready: true }),
  resolveNavItems: () => [],
}));
vi.mock('@/lib/role-views', async (o) => ({ ...(await o<Record<string, unknown>>()), addedTabs: () => welcomeTabs.list }));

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
  apiData.error = undefined;
  viewing.on = false;
  welcomeTabs.list = [];
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe.each([
  ['memberSheet', 'components/academy/MemberSheet.tsx', 'tm', 18],
  ['academyThreadPanel', 'components/academy/AcademyThreadPanel.tsx', 't', 4],
  ['publishPreview', 'components/publish/PublishPreview.tsx', 't', 10],
  ['roleTabs', 'components/access/RoleTabs.tsx', 'tr', 8],
  ['roleWelcome', 'components/RoleWelcome.tsx', 'tw', 6],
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
  it('a name per role, a label per place, a key per thread error and quick line', () => {
    for (const r of ['admin', 'coach', 'academy_coach', 'runner', 'core_runner', 'academy_user', 'viewer']) expect(EN.roleTabs[`role_${r}`]).toBeTruthy();
    for (const r of ['coach', 'academy_coach', 'academy_manager', 'admin']) expect(EN.roleWelcome[`role_${r}`]).toBeTruthy();
    for (const p of ['feed', 'circle', 'push']) expect(EN.publishPreview[`place_${p}`]).toBeTruthy();
    for (const k of ['errNotAcademy', 'errForbidden', 'errFallback', 'sendFailed', 'quick1', 'quick2', 'quick3', 'quick4']) expect(EN.academyThreadPanel[k]).toBeTruthy();
    expect(HE.roleTabs.role_core_runner).toBe('רצי גרעין');
    expect(HE.roleWelcome.role_academy_manager).toBe('מנהל אקדמיה');
  });
  it('the strings with values', () => {
    expect(tr('he', 'roleTabs')('muted', { name: 'דנה' })).toBe('דנה (כיבה)');
    expect(tr('en', 'roleTabs')('inPractice', { names: 'Dana, Guy' })).toBe('In practice: Dana, Guy');
    expect(tr('he', 'roleWelcome')('titleNamed', { name: 'נועה' })).toBe('ברוכים הבאים לצוות, נועה');
    expect(tr('he', 'memberSheet')('lastTest', { when: '5:10 · 12.8' })).toBe('אחרון: 5:10 · 12.8');
    expect(HE.academyThreadPanel.errFallback).toBe('לא הצלחנו לפתוח את השרשור. נסו לרענן בעוד רגע.');
    expect(HE.academyThreadPanel.errNotAcademy).toBe('השרשור נפתח למתאמני האקדמיה בלבד.');
    expect(HE.academyThreadPanel.sendFailed).toBe('ההודעה לא נשלחה');
  });
});

// ── MemberSheet ─────────────────────────────────────────────────────────────

const MEMBER = {
  athleteId: 'a1', name: 'Dana Levi', email: 'd@x.y', avatarUrl: null, groupId: 'g1', groupName: 'Pack 2',
  academyCoachId: 'c1', academyCoachName: 'Yoav Cohen', academyCoachIds: ['c1'], academyCoachNames: ['Yoav Cohen'],
  band: null, paceOffsetSec: null, status: null, role: null, approved: true,
  hasWatch: true, hasGarmin: true, hasStrava: false, joinedAt: null, academyJoinedOn: '2026-08-12',
  weekKm: 21.4, weekRuns: 3, weekDurationMin: 130, totalKm: 400, totalRuns: 50,
  lastActivityAt: null, daysSinceActivity: 1, plannedCount: 4, completedCount: 3, completionRate: 0.75,
  hasPersonalPlan: false, hasTest: false, attention: [],
} as never;

async function memberSheet(locale: 'he' | 'en') {
  vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(
    url.startsWith('/api/academy/tests') ? { trend: { points: [{ date: '2026-12-01', paceSec: 310 }] } } : { athletes: [{ week: { workouts: [] } }] },
  )));
  const { MemberSheet } = await import('@/components/academy/MemberSheet');
  const noop = () => {};
  await act(async () => {
    render(wrap(locale, <MemberSheet member={MEMBER} weekStart="2026-12-13" onOpenChange={noop} onRemove={noop}
      onOpenThread={noop} onOpenPlan={noop} onOpenTests={noop} onWriteWorkout={noop} canViewAs />));
  });
  return text();
}

describe('MemberSheet', () => {
  it('says under its row that the removal was not saved', async () => {
    const noop = () => {};
    const { MemberSheet } = await import('@/components/academy/MemberSheet');
    await act(async () => { render(wrap('en', <MemberSheet member={MEMBER} weekStart="2026-12-13" onOpenChange={noop} onRemove={noop} removeFailed="Not saved" />)); });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Not saved');
  });
  beforeAll(async () => { await import('@/components/academy/MemberSheet'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await memberSheet('he');
    expect(t).toContain('באקדמיה מאז 12.8 · ');
    expect(t).toContain('3/4 השבוע · ');
    expect(t).toContain('שיחה');
    expect(t).toContain('כתיבת אימון');
    expect(t).toContain('מאמן:');
    expect(t).toContain('מה צפוי');
    expect(t).toContain('אין תוכנית אישית לשבוע');
    expect(t).toContain('עד שתיכתב — רץ את תוכנית המועדון');
    expect(t).toContain('אין טסט');
    expect(t).toContain('טסט של 30 דק׳ ייתן קצבים אישיים');
    expect(t).toContain('לעבור אל');
    expect(t).toContain('השיחה');
    expect(t).toContain('התוכנית של השבוע');
    expect(t).toContain('אחרון: 5:10 · 1.12');
    expect(t).toContain('לראות מה רואים בחשבון הזה');
    expect(t).toContain('יציאה');
    expect(t).toContain('להוציא מהאקדמיה');
    expect(t).toContain('נשאר רץ במועדון. ההיסטוריה נשמרת, אפשר להחזיר');
    await act(async () => { fireEvent.click([...document.querySelectorAll('button, a, [role="button"]')].find((b) => b.textContent?.includes('להוציא מהאקדמיה'))!); });
    expect(text()).toContain('נשאר רץ במועדון, עם כל הריצות שלו. מי אימן אותו וההיסטוריה נשמרים, ואפשר להחזיר אותו מ״עזבו״ בלחיצה.');
  });
  it('speaks English with no Hebrew left but the list joiner', async () => {
    const t = await memberSheet('en');
    expect(t).toContain('In the academy since 12.8');
    expect(t).toContain('3/4 this week');
    expect(t).toContain('Write a workout');
    expect(t).toContain('What to expect');
    expect(t).toContain('Last: 5:10 · 1.12');
    expect(t).toContain('Remove from the academy');
    expect(without(t, [bidiNames(['Dana', 'Yoav'])])).not.toMatch(HEBREW);
  });
});

// ── AcademyThreadPanel ──────────────────────────────────────────────────────

describe('AcademyThreadPanel', () => {
  beforeAll(async () => { await import('@/components/academy/AcademyThreadPanel'); }, 120_000);
  it('a failed open shows the fallback and the retry, in he and en', async () => {
    const { AcademyThreadPanel } = await import('@/components/academy/AcademyThreadPanel');
    await act(async () => { render(wrap('he', <AcademyThreadPanel athleteId="a1" onBack={() => {}} />)); });
    expect(text()).toContain('לא הצלחנו לפתוח את השרשור. נסו לרענן בעוד רגע.');
    expect(byText('נסו שוב')).toBeTruthy();
    expect(byText('לכל השיחות')).toBeTruthy();
    cleanup();
    await act(async () => { render(wrap('en', <AcademyThreadPanel athleteId="a1" onBack={() => {}} />)); });
    expect(text()).toContain("We couldn't open the thread. Try refreshing in a moment.");
    expect(byText('Try again')).toBeTruthy();
    expect(text()).not.toMatch(HEBREW);
  });
  it('viewing as somebody: the read-only transcript, and its own error', async () => {
    viewing.on = true;
    apiData.fn = () => ({ messages: [], seat: 'coach', viewerId: null });
    const { AcademyThreadPanel } = await import('@/components/academy/AcademyThreadPanel');
    await act(async () => { render(wrap('en', <AcademyThreadPanel athleteId="a1" onBack={() => {}} />)); });
    expect(byText('All conversations')).toBeTruthy();
    cleanup();
    apiData.error = new Error('x');
    await act(async () => { render(wrap('he', <AcademyThreadPanel athleteId="a1" />)); });
    expect(text()).toContain('לא הצלחנו לפתוח את השרשור. נסו לרענן בעוד רגע.');
  });
  it('the staff screen header and the quick lines', async () => {
    const { StaffThreadScreen, useStaffQuickReplies } = await import('@/components/academy/AcademyThreadPanel');
    const Quick = () => <p>{useStaffQuickReplies().join(' | ')}</p>;
    await act(async () => { render(wrap('he', <StaffThreadScreen name="Noa" athleteId="n" onBack={() => {}}><Quick /></StaffThreadScreen>)); });
    expect(text()).toContain('שיחת מתאמן · עם המאמן והמנהל');
    expect(text()).toContain('איך הרגיש האימון? | ראיתי את הריצה 👏 | מעולה, ממשיכים ככה 💪 | בוא נדבר על השבוע');
    expect(aria('לכל השיחות')).not.toBeNull();
    cleanup();
    await act(async () => { render(wrap('en', <StaffThreadScreen name="Noa" athleteId="n" onBack={() => {}}><Quick /></StaffThreadScreen>)); });
    expect(text()).toContain('Trainee conversation · with the coach and the manager');
    expect(text()).toContain("How did the workout feel? | Saw the run 👏 | Great, keep it up 💪 | Let's talk about the week");
    expect(aria('All conversations')).not.toBeNull();
    expect(text()).not.toMatch(HEBREW);
  });
});

// ── PublishPreview ──────────────────────────────────────────────────────────

async function publishPreview(locale: 'he' | 'en') {
  const m = await import('@/components/publish/PublishPreview');
  const noop = () => {};
  await act(async () => {
    render(wrap(locale, (
      <div>
        <m.PreviewStage places={['feed', 'circle', 'push']}>{(p) => <span>{p}</span>}</m.PreviewStage>
        <m.ClubCirclePreview title="" text="" />
        <m.CheerCirclePreview name="Dana" type="birthday" text="" />
        <m.LockPreview title="" body="" />
        <m.PinSetting on setOn={noop} choice="date" setChoice={noop} date="" setDate={noop} choices={['day', 'date']} />
      </div>
    )));
  });
  return text();
}

describe('PublishPreview', () => {
  beforeAll(async () => { await import('@/components/publish/PublishPreview'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await publishPreview('he');
    expect(t).toContain('איך זה ייראה');
    expect(aria('איך זה ייראה')).not.toBeNull();
    for (const s of ['בפיד', 'בעיגול', 'בהתראה', '🎉 חוגגים השבוע', 'הכותרת (השורה הראשונה)', 'הטקסט (מהשורה השנייה)', 'הברכה', 'עכשיו', '📌 נעוץ בראש הפיד', 'נשאר ראשון בפיד עד שהזמן נגמר']) {
      expect(t).toContain(s);
    }
    expect(aria('נעוץ בראש הפיד')).not.toBeNull();
    expect(aria('עד מתי')).not.toBeNull();
  });
  it('speaks English with no Hebrew left but the pin lengths', async () => {
    const t = await publishPreview('en');
    for (const s of ['How it will look', 'In the feed', 'In the circle', 'In the notification', 'Celebrating this week', 'The title (the first line)', 'The greeting', 'Pinned to the top of the feed']) {
      expect(t).toContain(s);
    }
    expect(aria('Until when')).not.toBeNull();
    expect(without(t, Object.values(PIN_LABEL))).not.toMatch(HEBREW);
  });
});

// ── RoleTabs ────────────────────────────────────────────────────────────────

const ALERTS = {
  migrated: true,
  roles: [{ role: 'coach', people: 2 }, { role: 'mystery', people: 1 }],
  kinds: [
    { kind: 'k1', label: 'New registration', hint: 'A form came in', roles: { coach: true }, recipients: [{ name: 'Dana', muted: true }, { name: 'Guy', muted: false }] },
    { kind: 'k2', label: 'Crash', hint: 'The app fell over', roles: {}, recipients: [] },
  ],
};

async function roleTabs(locale: 'he' | 'en', migrated = true) {
  apiData.fn = (url) => (url === '/api/admin/tab-permissions'
    ? { permissions: [{ role: 'coach', tab: 'dashboard', enabled: true }] }
    : url === '/api/admin/notifications' ? { ...ALERTS, migrated } : undefined);
  const { PagesTab, AlertsTab } = await import('@/components/access/RoleTabs');
  await act(async () => { render(wrap(locale, <div><PagesTab /><AlertsTab /></div>)); });
  return text();
}

describe('RoleTabs', () => {
  beforeAll(async () => { await import('@/components/access/RoleTabs'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await roleTabs('he');
    expect(t).toContain('כל עמוד — מי רואה אותו בתפריט. מנהלים רואים הכל, תמיד.');
    expect(t).toContain('רואים');
    expect(t).toContain('מנהלים · תמיד');
    expect(t).toContain('+ רצי גרעין');
    expect(t).toContain('כל התראת ניהול — מי מקבל אותה.');
    expect(t).toContain('מקבלים');
    expect(t).toContain('+ mystery');
    expect(t).toContain('בפועל: Dana (כיבה), Guy');
    expect(t).toContain('אף אחד לא מקבל את זה כרגע');
    cleanup();
    expect(await roleTabs('he', false)).toContain('ניתוב התראות הניהול מחכה למיגרציה 099.');
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await roleTabs('en');
    expect(t).toContain('Admins · always');
    expect(t).toContain('+ Core runners');
    expect(t).toContain('In practice: Dana (turned off), Guy');
    expect(t).toContain('Nobody gets this right now');
    expect(t).not.toMatch(HEBREW);
  });
});

// ── RoleWelcome ─────────────────────────────────────────────────────────────

async function roleWelcome(locale: 'he' | 'en', role: string, tabs: Array<{ tab: string; labelKey: string }>) {
  apiData.fn = (url) => (url === '/api/auth/me' ? { role: 'runner', roles: ['runner', role] } : undefined);
  welcomeTabs.list = tabs;
  sessionStorage.setItem(WELCOME_KEY, role);
  const { RoleWelcome } = await import('@/components/RoleWelcome');
  await act(async () => { render(wrap(locale, <RoleWelcome name="Noa Barak" />)); });
  return text();
}

describe('RoleWelcome', () => {
  beforeAll(async () => { await import('@/components/RoleWelcome'); }, 120_000);
  it('renders the Hebrew copy as before', async () => {
    const t = await roleWelcome('he', 'coach', [{ tab: 'dashboard', labelKey: 'dashboard' }]);
    expect(t).toContain('ברוכים הבאים לצוות, Noa');
    expect(t).toContain('נוסף לך התפקיד מאמן. זו התצוגה החדשה, ונוספו לך:');
    expect(t).toContain('האימונים שלך כרץ לא הלכו לשום מקום: לוחצים על העיגול עם האותיות שלך ← "התצוגה שלי" ← רץ.');
    expect(byText('הבנתי')).toBeTruthy();
    cleanup();
    expect(await roleWelcome('he', 'academy_manager', [])).toContain('נוסף לך התפקיד מנהל אקדמיה. זו התצוגה החדשה.');
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await roleWelcome('en', 'coach', [{ tab: 'dashboard', labelKey: 'dashboard' }]);
    expect(t).toContain('Welcome to the team, Noa');
    expect(t).toContain("You're now also a coach. You're in the new view, and you've got:");
    expect(byText('Got it')).toBeTruthy();
    expect(t).not.toMatch(HEBREW);
  });
});
