// @vitest-environment happy-dom
// The plans screen left open while the week turns (Saturday 20:00 in Israel): the title, "what is missing" and the board are always
// on one week, and a resend sends the week its row was read for. The home and the watches screen turn on Sunday 00:00. The real list, watches screen and board. Synthetic data only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { useRef } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const h = vi.hoisted(() => {
  const nothing = () => null;
  return {
    stub: (mod: Record<string, unknown>) => Object.fromEntries(Object.entries(mod).map(([k, v]) => [k, typeof v === 'function' && /^[A-Z]/.test(k) ? nothing : v])),
    read: ((_: string) => undefined) as (url: string) => unknown,
  };
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }), usePathname: () => '/dashboard', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
// As the real one: the last answer stays while another key loads, unless the caller says no.
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: (url: string | null, o?: { keepPreviousData?: boolean }) => {
    const last = useRef<unknown>(undefined);
    const now = url ? h.read(url) : undefined;
    if (now !== undefined) last.current = now;
    return { data: now ?? (o?.keepPreviousData === false ? undefined : last.current), error: undefined, isLoading: now === undefined, mutate: async () => {} };
  },
}));
vi.mock('@/components/academy/WeeklyReview', async (o) => h.stub(await o()));
vi.mock('@/components/AcademyResults', async (o) => h.stub(await o()));
vi.mock('@/components/AcademySettings', async (o) => h.stub(await o()));
vi.mock('@/components/AcademyRegistrations', async (o) => h.stub(await o()));
vi.mock('@/components/academy/AcademyMembers', async (o) => h.stub(await o()));
vi.mock('@/components/academy/AcademyThreads', async (o) => h.stub(await o()));
vi.mock('@/components/academy/CandidateFunnel', async (o) => h.stub(await o()));
vi.mock('@/components/academy/WorkoutBook', async (o) => h.stub(await o()));
vi.mock('@/components/academy/TestRegistry', async (o) => h.stub(await o()));
vi.mock('@/components/academy/AcademyPayments', async (o) => h.stub(await o()));
vi.mock('@/components/academy/TestBoard', async (o) => h.stub(await o()));
vi.mock('@/components/academy/MemberSheet', async (o) => h.stub(await o()));
vi.mock('@/components/academy/ManageMembersSheets', async (o) => h.stub(await o()));
vi.mock('@/components/academy/AcademyAdmin', async (o) => h.stub(await o()));
vi.mock('@/components/academy/AcademyQuickSheets', async (o) => h.stub(await o()));
vi.mock('@/components/academy/CoachesBoard', async (o) => h.stub(await o()));
vi.mock('@/components/academy/tools/PaceSuggestionScreen', async (o) => h.stub(await o()));
vi.mock('@/components/academy/tools/MissedWeekScreen', async (o) => h.stub(await o()));
vi.mock('@/components/academy/tools/CopyWeekFlow', async (o) => h.stub(await o()));
vi.mock('@/components/academy/readiness/ReadinessBoard', async (o) => h.stub(await o()));
vi.mock('@/components/academy/readiness/TraineeReadiness', async (o) => h.stub(await o()));
vi.mock('@/components/academy/completion/CompletionScreen', async (o) => h.stub(await o()));
vi.mock('@/components/academy/completion/TraineeDetailsForm', async (o) => h.stub(await o()));
vi.mock('@/components/academy/completion/CompletionEntry', async (o) => h.stub(await o()));
vi.mock('@/components/academy/MigrationBoard', async (o) => h.stub(await o()));
vi.mock('@/components/academy/MigrationEntry', async (o) => h.stub(await o()));
vi.mock('@/components/academy/AcademyImportFlow', async (o) => h.stub(await o()));
vi.mock('@/components/tour/CoachTourOffer', async (o) => h.stub(await o()));
vi.mock('@/components/academy/AcademyHome', async (o) => h.stub(await o()));

const OLD = '2026-12-20', NEW = '2026-12-27';
const OLD_DAYS = '26.12', NEW_DAYS = '2.1';
const t = he.academyShell, tp = he.plansWeekStatus, tc = he.academyPlanComposer;
const person = (id: string, name: string) => ({
  athleteId: id, name, approved: true, weekRuns: 2, weekKm: 20, attention: [], avatarUrl: null, band: null, academyCoachId: 'c1', academyCoachIds: ['c1'],
  academyCoachNames: ['Dana Levi'], hasPersonalPlan: true, hasGarmin: true, plannedCount: 3, completedCount: 2, daysSinceActivity: 1,
});
const MEMBERS = {
  weekStart: OLD, scope: 'academy', members: [person('a', 'Noa Barak'), person('b', 'Yoav Cohen')], groups: [], bands: [], coaches: [],
  team: { members: 2, approved: 2, activeThisWeek: 2, weekKm: 40, completionRate: 0.7 }, pending: { registrations: 0, results: 0 },
};
/** Noa: a plan that never left. Yoav: no plan. */
const report = (weekStart: string) => ({
  weekStart, rows: failed ? [FAILED(weekStart)] : [], needsAttention: failed ? [FAILED(weekStart)] : [], summary: {},
  roster: [
    { athleteId: 'a', name: 'Noa Barak', hasGarmin: true, connection: 'connected', planWorkouts: 3, sendableWorkouts: 3 },
    { athleteId: 'b', name: 'Yoav Cohen', hasGarmin: true, connection: 'connected', planWorkouts: 0, sendableWorkouts: 0 },
  ],
});
let notRead: string[];
let resends: Array<{ athleteId: string; weekStart: string }>;
let answerResend: () => void;
/** The days of Noa's saved week, or 'none' = no plan, 'unread' = the read failed. By week; else one workout on Tuesday. */
let saved: Record<string, number[] | 'none' | 'unread'>;
/** Noa's Tuesday did not reach the watch. */
let failed: boolean;
let asked: string[];
const FAILED = (weekStart: string) => ({ athleteId: 'a', name: 'Noa Barak', date: weekStart, state: 'send_failed', detail: null, blame: 'ours', connection: 'connected', sentAt: null, confirmedAt: null });

beforeAll(async () => { await import('@/components/academy/AcademyShell'); }, 120_000);
beforeEach(() => {
  notRead = []; resends = []; saved = {}; failed = false; asked = [];
  h.read = (url) => {
    if (!asked.includes(url)) asked.push(url);
    const roster = /^\/api\/academy\/members\?weekStart=([\d-]+)/.exec(url)?.[1];
    if (roster) return notRead.includes(roster) ? undefined : { ...MEMBERS, weekStart: roster };
    const week = /^\/api\/academy\/dispatch\?weekStart=([\d-]+)/.exec(url)?.[1];
    return week && !notRead.includes(week) ? report(week) : undefined;
  };
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    if (url === '/api/academy/dispatch/resend') {
      resends.push(JSON.parse(init!.body!));
      await new Promise<void>((r) => { answerResend = r; });
      return Response.json({ status: 'success' });
    }
    const q = new URLSearchParams(url.split('?')[1]);
    if (url.startsWith('/api/academy/dispatch?')) return Response.json(report(q.get('weekStart')!));
    if (url.startsWith('/api/plans?') && q.get('athlete_id')) {
      const week = q.get('week_start_date')!;
      const days = saved[week] ?? [2];
      if (days === 'unread') return Response.json({}, { status: 500 });
      if (days === 'none') return Response.json({ plans: [] });
      return Response.json({ plans: [{ id: 'p', week_start_date: week, weekVersion: 'v1', parsed_workouts: { workouts: days.map((dayOfWeek) => ({ dayOfWeek, name: `run of ${week}`, steps: [] })) } }] });
    }
    return Response.json({});
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); window.history.replaceState(null, ''); });

const text = () => document.body.textContent ?? '';
const settle = () => act(async () => { for (let i = 0; i < 15; i += 1) await new Promise((r) => setTimeout(r, 0)); });
async function open(at: string, tab: string | null = 'plans') {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(at) });
  const { AcademyShell } = await import('@/components/academy/AcademyShell');
  render(
    <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
      <AcademyShell isManager scopeCoach={false} canEditRoles={false} canViewAs={false} myAthleteId={null} linkTab={tab} linkThread={null} />
    </NextIntlClientProvider>,
  );
  await settle();
}
const pass = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); await settle(); };
const TWO_MINUTES = 120_000;
const button = (name: string | RegExp) => screen.getAllByRole('button', { name })[0];
const press = async (name: string | RegExp) => { fireEvent.click(button(name)); await settle(); };
const next = () => screen.queryByRole('button', { name: t.toNextWeek }) as HTMLButtonElement | null;
/** The title, and the board by the day it read. The list is told by what its resend sends. */
const on = (week: string) => {
  const [is, not] = week === OLD ? [OLD_DAYS, NEW_DAYS] : [NEW_DAYS, OLD_DAYS];
  const title = [...document.querySelectorAll('bdi')].map((b) => b.textContent ?? '').filter((x) => x.includes(OLD_DAYS) || x.includes(NEW_DAYS));
  expect(title.length).toBeGreaterThan(0);
  for (const x of title) { expect(x).toContain(is); expect(x).not.toContain(not); }
};

describe('the clock goes from 19:59 to 20:01 on Saturday', () => {
  const BEFORE = '2026-12-26T17:59:00Z';
  it('nothing on the board: all three move, and the list never shows the old week under the new one', async () => {
    await open(BEFORE);
    on(OLD);
    expect(text()).toContain(`run of ${OLD}`);
    notRead = [NEW];
    await pass(TWO_MINUTES);
    on(NEW);
    expect(text()).toContain(`run of ${NEW}`);
    expect(next()).toBeNull();
    expect(screen.queryByRole('button', { name: tp.resend })).toBeNull();
    notRead = [];
    await press(tc.removeWorkout); // the answer landed, and any redraw
    await press(tp.resend);
    expect(resends).toEqual([{ athleteId: 'a', weekStart: NEW }]);
  });
  it('edits: all three stay, and the button moves them with the edits kept', async () => {
    await open(BEFORE);
    await press(tc.removeWorkout);
    await pass(TWO_MINUTES);
    on(OLD);
    expect(text()).toContain('שינויים שלא נשמרו');
    await press(tp.resend);
    expect(resends).toEqual([{ athleteId: 'a', weekStart: OLD }]);
    expect(next()!.disabled).toBe(true); // a send is on its way
    await act(async () => { answerResend(); }); await settle();
    expect(next()!.disabled).toBe(false);
    await press(t.toNextWeek);
    on(NEW);
    expect(next()).toBeNull();
    expect(screen.queryByText(tp.sent)).toBeNull();
    expect(text()).not.toContain('run of'); // the day that was taken off did not come back
    await press(tp.resend);
    expect(resends[1]).toEqual({ athleteId: 'a', weekStart: NEW });
  });
  it('a resend on its way: it is of the old week, its answer is seen, and then the coach moves', async () => {
    await open(BEFORE);
    await press(tp.resend);
    await pass(TWO_MINUTES);
    on(OLD);
    expect(next()!.disabled).toBe(true);
    await act(async () => { answerResend(); }); await settle();
    expect(resends).toEqual([{ athleteId: 'a', weekStart: OLD }]);
    expect(screen.queryByText(tp.sent)).not.toBeNull();
    on(OLD);
    await press(t.toNextWeek);
    on(NEW);
    expect(screen.queryByText(tp.sent)).toBeNull();
  });
  it('the arrows of the board move the title and the list too', async () => {
    await open(BEFORE);
    await press(tc.nextWeek);
    on(NEW);
    await press(tp.resend);
    expect(resends).toEqual([{ athleteId: 'a', weekStart: NEW }]);
  });
  it('from the watches screen "build" opens the week that screen shows', async () => {
    await open('2026-12-26T18:01:00Z', 'dispatch');
    on(OLD);
    await press(he.plansWeekStatus.build);
    on(OLD);
    expect(text()).toContain(`run of ${OLD}`);
  });
});

it('Sunday 00:00: the plans are on the new week since 20:00, and nothing moves', async () => {
  await open('2026-12-26T21:59:00Z');
  on(NEW);
  await press(tp.resend);
  await pass(TWO_MINUTES);
  on(NEW);
  expect(next()).toBeNull();
  await act(async () => { answerResend(); }); await settle();
  expect(resends).toEqual([{ athleteId: 'a', weekStart: NEW }]);
  expect(screen.queryByText(tp.sent)).not.toBeNull();
});

describe('Sunday 00:00, the home and the watches screen', () => {
  const BEFORE = '2026-12-26T21:59:00Z';
  it('the home turns by itself, asks for the new week once, and until then only its own clock ran', async () => {
    await open(BEFORE, null);
    on(OLD);
    const before = [...asked];
    await pass(40_000);
    expect(asked).toEqual(before);
    notRead = [NEW];
    await pass(TWO_MINUTES);
    on(OLD); // the numbers on screen are still last week's, and so is their title
    expect(asked).toContain(`/api/academy/members?weekStart=${NEW}`);
    expect(asked).toContain(`/api/academy/dispatch?weekStart=${NEW}`);
    notRead = [];
    fireEvent.click(button(he.academyShell.search)); await settle(); // the answer landed, and any redraw
    on(NEW);
  });
  it('coming back to the page is enough', async () => {
    await open(BEFORE, null);
    vi.setSystemTime(new Date('2026-12-27T07:00:00Z'));
    on(OLD);
    await act(async () => { window.dispatchEvent(new Event('focus')); }); await settle();
    on(NEW);
  });
  it('a trainee is open: the home waits, and turns when it is closed', async () => {
    window.history.replaceState({ mcAcademy: true, section: 'overview', thread: null, plan: null, member: 'a' }, '');
    await open(BEFORE, null);
    await pass(TWO_MINUTES);
    on(OLD);
    expect(asked.some((u) => u.includes(NEW))).toBe(false);
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate', { state: { mcAcademy: true, section: 'overview', thread: null, plan: null, member: null } })); });
    await settle();
    on(NEW);
  });
  it('somebody is typing: it waits', async () => {
    await open(BEFORE, null);
    const box = document.body.appendChild(document.createElement('input'));
    box.focus();
    await pass(TWO_MINUTES);
    on(OLD);
    box.remove(); (document.activeElement as HTMLElement | null)?.blur?.();
    await pass(20_000);
    on(NEW);
  });
  it('the watches screen turns too, and a week the coach went to stays', async () => {
    await open(BEFORE, 'dispatch');
    on(OLD);
    await pass(TWO_MINUTES);
    on(NEW);
    cleanup();
    await open(BEFORE, 'dispatch');
    await press(t.prevWeek);
    expect(text()).toContain('13–19.12');
    await pass(TWO_MINUTES);
    expect(text()).toContain('13–19.12');
  });
  it('a resend on its way: the watches screen stays on its week, the answer is seen, and the arrow goes on', async () => {
    failed = true;
    await open(BEFORE, 'dispatch');
    await press(tp.resend);
    await pass(TWO_MINUTES);
    on(OLD);
    await act(async () => { answerResend(); }); await settle();
    expect(resends).toEqual([{ athleteId: 'a', weekStart: OLD }]);
    expect(screen.queryByText(tp.sent)).not.toBeNull();
    await pass(TWO_MINUTES);
    on(OLD);
    await press(t.nextWeek);
    on(NEW);
    await press(tp.resend);
    expect(resends[1]).toEqual({ athleteId: 'a', weekStart: NEW });
  });
});

it('a board that waited past Sunday 00:00: the new week has begun, it is not "next week" any more', async () => {
  await open('2026-12-26T17:59:00Z');
  await press(tc.removeWorkout);
  await pass(TWO_MINUTES);
  expect(text()).toContain('אפשר כבר לתכנן את השבוע הבא');
  vi.setSystemTime(new Date('2026-12-26T22:00:30Z'));
  await pass(20_000);
  on(OLD);
  expect(text()).not.toContain('אפשר כבר לתכנן את השבוע הבא');
  expect(text()).toContain('השבוע החדש כבר התחיל. הלוח נשאר על');
  expect(next()).toBeNull();
  await press(t.toNewWeek);
  on(NEW);
  expect(text()).not.toContain('השבוע החדש כבר התחיל');
});

describe('the question before sending, when the edits came from another week', () => {
  const SAYS = 'כבר יש תוכנית לשבוע הזה ל: Noa Barak';
  const ask = async (there: number[] | 'none' | 'unread', move = true) => {
    saved = { [OLD]: [2, 4], [NEW]: there };
    await open('2026-12-24T10:00:00Z');
    await press(tc.removeWorkout);
    if (move) await press(tc.nextWeek);
    await press(tc.sendTo.replace('{name}', 'Noa'));
    expect(text()).toContain('Noa Barak. הוא מחליף'); // the question is open
  };
  it('that week has a plan: said, with the week the board was built on', async () => {
    await ask([1]);
    expect(text()).toContain(SAYS);
    expect(text()).toContain('הלוח נבנה בשבוע של');
  });
  it.each(['none', 'unread'] as const)('%s: nothing is said', async (there) => {
    await ask(there);
    expect(text()).not.toContain('כבר יש תוכנית');
  });
  it('edits on the week they were made on: nothing is said', async () => {
    await ask([1], false);
    expect(text()).not.toContain('כבר יש תוכנית');
  });
});
