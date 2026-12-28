// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { FEATURES } from '@/lib/features/flags';
import { quietLine } from '@/lib/academy/quiet-line';
import { QuietLineText } from '@/components/academy/QuietLineText';

/** Items 101 and 121 on the website, switch `web_quiet_line`: one sentence about whoever did not run, and a way to write to them. */

const { state, stub } = vi.hoisted(() => ({
  state: { on: true, members: [] as unknown[], thread: null as string | null },
  stub: (mod: Record<string, unknown>, keep: string[] = []) =>
    Object.fromEntries(Object.entries(mod).map(([k, v]) => [k, typeof v === 'function' && /^[A-Z]/.test(k) && !keep.includes(k) ? () => null : v])),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
  usePathname: () => '/dashboard',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/features/use-feature', async (o) => ({ ...(await o<object>()), useFeature: (k: string) => k === 'web_quiet_line' && state.on }));
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (url: string | null) => ({
    data: !url ? undefined : url.startsWith('/api/academy/members?')
      ? { weekStart: '2026-12-13', scope: 'coach', members: state.members, groups: [], bands: [], coaches: [], team: { members: 3, approved: 3, activeThisWeek: 0, weekKm: 0, completionRate: 0 }, pending: { registrations: 0, results: 0 } }
      : url.startsWith('/api/academy/threads/inbox') ? { rows: [], counts: { awaiting_reply: 0 } }
        : url.startsWith('/api/academy/home') ? { funnel: { live: 0, forms: [], stuck: [] }, approvals: [], today: null, weeks: [], month: { joined: 0, left: 0 } } : undefined,
    error: undefined, isLoading: false, mutate: async () => {},
  }),
}));
vi.mock('@/components/academy/AcademyHome', async (o) => ({
  ...stub(await o()),
  AcademyHome: ({ onSquare }: { onSquare: (k: string) => void }) => <button type="button" onClick={() => onSquare('notRun')}>square</button>,
}));
vi.mock('@/components/academy/AcademyThreads', async (o) => ({
  ...stub(await o()),
  AcademyThreads: (p: Record<string, unknown>) => { state.thread = JSON.stringify(p); return null; },
}));
vi.mock('@/components/ui', async (o) => ({
  ...(await o<object>()),
  Sheet: ({ open, children }: { open: boolean; children?: ReactNode }) => (open ? <div>{children}</div> : null),
}));
vi.mock('@/components/academy/CoachPairing', () => ({ CoachPairing: () => null }));
vi.mock('@/components/profile/AthleteProgress', () => ({ AthleteProgress: () => null }));
vi.mock('@/components/tour/CoachTourOffer', async (o) => stub(await o()));

const wrap = (node: ReactNode, locale: 'he' | 'en' = 'he') => (
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>
);
const TODAY = '2026-12-23';
const M = { daysSinceActivity: 17, lastActivityAt: '2026-12-06T07:00:00Z', totalRuns: 40, hasWatch: true, plannedCount: 4, completedCount: 0 };
const said = (over: object = {}, locale: 'he' | 'en' = 'he') => {
  cleanup();
  return render(wrap(<QuietLineText member={{ ...M, ...over }} today={TODAY} />, locale)).container.textContent;
};

beforeEach(() => { state.on = true; state.thread = null; });
afterEach(() => { cleanup(); vi.useRealTimers(); window.history.replaceState(null, ''); });

it('is off by default', () => expect(FEATURES.web_quiet_line.defaultEnabled).toBe(false));

describe('the sentence', () => {
  it('says since when, and what the plan got', () => {
    expect(said()).toBe('17 ימים בלי ריצה (מאז א׳ 6.12) · בתוכנית השבוע בוצעו 0 מתוך 4');
    expect(said({}, 'en')).toBe('17 days without a run (since Sun 6.12) · 0 of 4 done in this week’s plan');
  });
  it('two days, yesterday and today', () => {
    expect(said({ lastActivityAt: '2026-12-21T07:00:00Z' })).toContain('יומיים בלי ריצה (מאז ב׳ 21.12)');
    expect(said({ lastActivityAt: '2026-12-22T07:00:00Z' })).toContain('ריצה אחרונה: אתמול');
    expect(said({ lastActivityAt: '2026-12-23T07:00:00Z' })).toContain('ריצה אחרונה: היום');
  });
  it('the number is of calendar days, so it agrees with the date beside it', () => {
    // An evening run: fewer than 17 times 24 hours ago, and still 17 days.
    expect(quietLine({ ...M, daysSinceActivity: 16, lastActivityAt: '2026-12-06T21:30:00Z' }, TODAY).last).toEqual({ kind: 'days', days: 17, date: '2026-12-06' });
  });
  it('"no run yet" only when all the runs were read', () => {
    const none = { daysSinceActivity: null, lastActivityAt: null, totalRuns: 0, plannedCount: 0 };
    expect(said(none)).toBe('עוד אין ריצה אצלנו');
    expect(said({ ...none, totalsUnknown: true })).toBe('לא נמצאה ריצה השבוע');
  });
  it('nothing connected: a run may be missing, and the plan is not held against them', () => {
    expect(said({ hasWatch: false })).toBe('17 ימים בלי ריצה (מאז א׳ 6.12) · בלי חיבור לגרמין או לסטרבה, אז ייתכן שהייתה ריצה שלא הגיעה');
  });
  it('injured or on a break, or no plan: nothing about a plan', () => {
    for (const over of [{ availability: 'injured' }, { availability: 'paused' }, { plannedCount: 0 }]) expect(said(over)).toBe('17 ימים בלי ריצה (מאז א׳ 6.12)');
  });
});

describe('the "did not run" list', () => {
  beforeAll(async () => { await import('@/components/academy/AcademyShell'); }, 120_000);
  const list = async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T09:00:00Z') });
    state.members = [{
      ...M, athleteId: 'b', name: 'Yoav Cohen', approved: true, weekRuns: 0, weekKm: 0, attention: [], avatarUrl: null, band: null,
      academyCoachId: 'c1', academyCoachIds: ['c1'], academyCoachNames: ['Dana Levi'], hasGarmin: true,
    }];
    const { AcademyShell } = await import('@/components/academy/AcademyShell');
    render(wrap(<AcademyShell isManager={false} scopeCoach={false} canEditRoles={false} canViewAs={false} myAthleteId={null} linkTab={null} linkThread={null} />));
    fireEvent.click(screen.getByText('square'));
  };
  it('on: the sentence, and the button opens that conversation', async () => {
    await list();
    expect(document.body.textContent).toContain('17 ימים בלי ריצה (מאז א׳ 6.12)');
    expect(document.body.textContent).toContain('מתוך 4 · Dana'); // whose trainee, as before
    fireEvent.click(screen.getByRole('button', { name: 'לכתוב אל Yoav Cohen' }));
    expect(state.thread).toContain('"b"');
  });
  it('off: the line of before, and no button', async () => {
    state.on = false;
    await list();
    expect(document.body.textContent).toContain('לא רץ 17 ימים');
    expect(document.body.textContent).not.toContain('מאז');
    expect(screen.queryByRole('button', { name: /לכתוב אל/ })).toBeNull();
  });
});

it("the trainee's sheet: the line above says the week's plan only where the sentence does", async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T09:00:00Z') });
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 200 }));
  const { MemberSheet } = await import('@/components/academy/MemberSheet');
  const top = (over: object = {}) => {
    cleanup();
    const member = {
      ...M, athleteId: 'b', name: 'Yoav Cohen', approved: true, weekRuns: 0, weekKm: 0, totalKm: 0, weekDurationMin: 0, attention: [], avatarUrl: null,
      completionRate: 0, band: null, paceOffsetSec: null, academyJoinedOn: null, groupName: null, academyCoachId: null, academyCoachIds: [], academyCoachNames: [], hasGarmin: true, ...over,
    };
    render(wrap(<MemberSheet member={member as never} weekStart="2026-12-20" onOpenChange={() => {}} />));
    return document.body.textContent ?? '';
  };
  const silent = [{ availability: 'injured' }, { availability: 'paused' }, { hasWatch: false, hasGarmin: false }];
  try {
    expect(top()).toContain('0/4 השבוע');
    for (const over of silent) { expect(top(over)).toContain('17 ימים בלי ריצה'); expect(top(over)).not.toContain('0/4'); expect(top(over)).not.toContain('0%'); }
    expect(top({ plannedCount: 0 })).not.toContain('0/0');
    // Somebody injured who ran this week has no sentence, so nothing is taken away.
    expect(top({ availability: 'injured', weekRuns: 1, completionRate: 0.25, completedCount: 1, daysSinceActivity: 1, lastActivityAt: '2026-12-22T07:00:00Z' })).toContain('1/4 השבוע');
    state.on = false;
    for (const over of silent) { expect(top(over)).toContain('0/4 השבוע'); expect(top(over)).toContain('0%'); }
  } finally { cleanup(); vi.unstubAllGlobals(); }
}, 60_000);
