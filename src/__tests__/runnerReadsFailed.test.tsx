// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/** What a runner or a trainee sees when a read failed: that it was not loaded, with a retry, and never "there is none". */
type Read = { data?: unknown; error?: unknown; isValidating?: boolean };
const h = vi.hoisted(() => ({ reads: {} as Record<string, Read>, retried: [] as string[], fetch: (_u: string): Response | null => null, features: true as boolean }));
// Monday weeks here, as with the switch off; the club's Sunday week is in weekSundayWeb.test.tsx.
vi.mock('@/lib/week-choice-client', async (orig) => ({ ...(await orig<object>()), useWeekPlan: () => false }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (k: string | null) => ({
    data: undefined, error: undefined, isLoading: false, isValidating: false,
    mutate: async () => { if (k) h.retried.push(k.split('?')[0]); },
    ...(k ? h.reads[k.split('?')[0]] ?? {} : {}),
  }),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}), invalidateBearerToken: () => {} }));
vi.mock('@/lib/auth/authed-fetch', () => ({ authedFetch: (u: string, i?: RequestInit) => fetch(i?.method ? `${i.method} ${u}` : u) }));
vi.mock('@/lib/features/use-feature', () => ({ useFeatureKnown: () => false, useFeatureState: () => h.features, useFeature: () => false }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } }) }));
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => 'a1' }));
vi.mock('@/components/trainee/FormCard', () => ({ FormCard: () => null }));
vi.mock('@/components/home/HomeToday', () => ({ HomeToday: () => null }));
// On the screen only the day before a team practice and on its day, with reads of its own: on a Monday it answered for the program.
vi.mock('@/components/AttendanceConfirmCard', () => ({ AttendanceConfirmCard: () => null }));
vi.mock('@/components/academy/GuideEntryCard', () => ({ GuideEntryCard: () => null }));
vi.mock('@/components/onboarding/SetupPill', () => ({ SetupPill: () => null }));
vi.mock('@/components/trainee/TodayWorkoutCard', () => ({ TodayWorkoutCard: () => null, RestCard: () => null }));
vi.mock('@/components/academy/book/TraineeWorkout', () => ({ TraineeWorkout: () => <p>opened</p> }));
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div>{children}</div> : null) }));
const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/', useSearchParams: () => new URLSearchParams(), useParams: () => ({ id: 'x1', bucket: '10k', activityId: 'x1' }) }));

const W = he.loadError;
const FAIL: Read = { error: Object.assign(new Error('boom'), { status: 500 }) };
const draw = (ui: ReactNode) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const text = () => document.body.textContent ?? '';
const retry = async () => { fireEvent.click(screen.getAllByRole('button', { name: W.retry })[0]); await flush(); };

beforeEach(() => {
  h.reads = {}; h.retried = []; h.fetch = () => null; h.features = true;
  localStorage.setItem('athlete_id', 'a1');
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('fetch', vi.fn(async (u: string) => { const r = h.fetch(String(u)); if (!r) throw new TypeError('offline'); return r; }));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

describe("the trainee's home", () => {
  const TODAY = '/api/academy/today', WEEK = '/api/academy/week-board', POLLS = '/api/surveys/open';
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
  const today = {
    isMember: true, date: day, weekStart: day, focus: 'today', athlete: { id: 'a1', name: 'Noa', gender: null }, coach: null, unread: 0, dayState: 'workout', card: { date: day, done: false },
    next: null, test: null, canWatch: true, form: null, body: { sleep: null, rhr: null, missing: null }, race: null, yesterday: null, invitation: null, paceUpdate: null,
  };
  const show = async () => { const { TraineeToday } = await import('@/components/trainee/TraineeToday'); draw(<TraineeToday athleteId="a1" firstName="Noa" academyOnly />); };
  const openIt = () => screen.getByRole<HTMLButtonElement>('button', { name: he.trainee.home.open });

  it('a survey waiting for an answer is on it', async () => {
    h.reads = { [TODAY]: { data: today }, [POLLS]: { data: { polls: [{ id: 'p1', question: 'When?', closesAt: null }] } } };
    await show();
    expect(document.querySelector('a[href="/dashboard/surveys/p1"]')!.textContent).toContain(he.dashboard.pollWaiting);
  });
  it('the workout was not read: the button is not left turning, says so, and works again', async () => {
    h.reads = { [TODAY]: { data: today }, [WEEK]: FAIL };
    await show();
    fireEvent.click(openIt());
    expect(screen.getByRole('alert').textContent).toBe(he.workoutBook.error.load);
    expect(openIt().disabled).toBe(false);
    h.retried = [];
    fireEvent.click(openIt());
    expect(h.retried).toEqual([WEEK]);
  });
  it('while it is read again: turning, and no error', async () => {
    h.reads = { [TODAY]: { data: today }, [WEEK]: { ...FAIL, isValidating: true } };
    await show();
    fireEvent.click(openIt());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.querySelector('.animate-spin')).toBeTruthy();
  });
  it('the day not read: a retry; not a member: said, not "loading"', async () => {
    h.reads = { [TODAY]: FAIL };
    await show();
    expect(text()).toContain(W.title);
    await retry();
    expect(h.retried).toContain(TODAY);
    cleanup();
    h.reads = { [TODAY]: { data: { isMember: false } } };
    await show();
    expect(text()).toContain(he.academy.notMemberTitle);
    expect(text()).not.toContain(he.trainee.home.loading);
  });
});

describe('one read, one screen', () => {
  const none = he.trainee;
  it.each<[string, string, string, () => Promise<ReactNode>]>([
    ['the body', '/api/academy/body', none.body.noNights, async () => { const { BodyScreen } = await import('@/components/trainee/BodyScreen'); return <BodyScreen athleteId="a1" coachName={null} />; }],
    ['the load of a run', '/api/academy/activity-load', none.loadSheetUi.none, async () => { const { LoadSheet } = await import('@/components/trainee/LoadSheet'); return <LoadSheet open onOpenChange={() => {}} athleteId="a1" activityId="r1" />; }],
    ['the progress', '/api/academy/load', none.loadSheetUi.none, async () => { const { ProgressScreen } = await import('@/components/trainee/ProgressScreen'); return <ProgressScreen {...({ athleteId: 'a1', gender: null } as unknown as Parameters<typeof ProgressScreen>[0])} />; }],
    ['the threshold', '/api/academy/tests', none.tests.none, async () => { const { ThresholdScreen } = await import('@/components/trainee/ThresholdScreen'); return <ThresholdScreen {...({ athleteId: 'a1', home: null, focusTests: false } as unknown as Parameters<typeof ThresholdScreen>[0])} />; }],
    ['the month', '/api/academy/month', none.month.error, async () => { const { MonthBoard } = await import('@/components/trainee/MonthBoard'); return <MonthBoard athleteId="a1" onView={() => {}} onOpenDay={() => {}} />; }],
    ['a record', '/api/athletes/x1/stats', he.profile.recNone.split('{')[0], async () => { const { default: P } = await import('@/app/(app)/dashboard/teammate/[id]/records/[bucket]/page'); return <P />; }],
    ["a teammate's profile", '/api/athletes/x1/public', he.teammate.notFound, async () => { const { default: P } = await import('@/app/(app)/dashboard/teammate/[id]/page'); return <P />; }],
    ['my week', '/api/week-story/card', he.weekCard.empty, async () => { const { default: P } = await import('@/app/(app)/dashboard/my-week/page'); return <P />; }],
    ['the chats', '/api/group-chat', he.groupChat.empty, async () => { const { default: P } = await import('@/app/(app)/chat/page'); return <P />; }],
  ])('%s: not loaded, with a retry, and never "none"', async (_n, key, noneText, ui) => {
    h.reads = { [key]: FAIL };
    draw(await ui());
    await flush();
    expect(text()).toContain(W.title);
    expect(text()).not.toContain(noneText);
    await retry();
    expect(h.retried).toContain(key);
  });
  it('a teammate who is not there is still "not found"', async () => {
    h.reads = { '/api/athletes/x1/public': { error: Object.assign(new Error('x'), { status: 404 }) } };
    const { default: P } = await import('@/app/(app)/dashboard/teammate/[id]/page');
    draw(<P />);
    expect(text()).toContain(he.teammate.notFound);
  });
  it('the test card: the screens leave "a test is missing" to it, so it says it could not check', async () => {
    h.reads = { '/api/academy/tests/entry': FAIL };
    const { TestEntryCard } = await import('@/components/academy/completion/TestEntryCard');
    draw(<TestEntryCard athleteId="a1" onSent={() => {}} />);
    expect(text()).toContain(he.completion.self.notRead);
    await retry();
    expect(h.retried).toEqual(['/api/academy/tests/entry']);
  });
});

describe('screens with a read of their own', () => {
  it('a survey: a failure has a retry; 404 is "not found"', async () => {
    const { default: P } = await import('@/app/(app)/dashboard/surveys/[id]/page');
    h.fetch = () => Response.json({}, { status: 500 });
    draw(<P />); await flush();
    expect(text()).toContain(W.title);
    expect(text()).not.toContain(he.surveys.notFound);
    h.fetch = () => Response.json({}, { status: 401 }); // the session ended: not "no such survey"
    await retry();
    expect(text()).toContain(W.title);
    expect(text()).not.toContain(he.surveys.notFound);
    h.fetch = () => Response.json({}, { status: 404 });
    await retry();
    expect(text()).toContain(he.surveys.notFound);
  });
  it('the AI coach: no network and a server error are not "loading" and not "unavailable"', async () => {
    const { default: P } = await import('@/app/(app)/dashboard/coach-chat/page');
    draw(<P />); await flush();
    expect(text()).toContain(W.title);
    h.fetch = () => Response.json({}, { status: 500 });
    await retry();
    expect(text()).toContain(W.title);
    expect(text()).not.toContain(he.aiCoachChat.unavailable);
    h.fetch = () => Response.json({}, { status: 404 });
    await retry();
    expect(text()).toContain(he.aiCoachChat.unavailable);
  });
  it('a run: a failure is not "deleted", and asks again; 404 is "not found"', async () => {
    const { default: P } = await import('@/app/(app)/dashboard/activities/[activityId]/page');
    draw(<P />); await flush();
    expect(text()).toContain(W.title);
    expect(text()).not.toContain(he.activities.detailNotFoundHint);
    h.fetch = () => Response.json({}, { status: 404 });
    await retry();
    expect(text()).toContain(he.activities.detailNotFound);
  });
  it('an event: who is registered was not read, so no "nobody" and no register button', async () => {
    h.reads = { '/api/events/x1': { data: { event: { id: 'x1', kind: 'race', name: 'Race', date: '2027-01-10', location: null, description: null, capacity: null, distances: [], status: 'published' } } } };
    const { default: P } = await import('@/app/(app)/dashboard/calendar/[id]/page');
    draw(<P />); await flush();
    expect(text()).toContain(W.title);
    expect(text()).not.toContain(he.eventDetail.noParticipants);
    expect(screen.queryByRole('button', { name: he.eventDetail.registerCta })).toBeNull();
    h.fetch = (u) => (u.endsWith('/registrations') ? Response.json({ participants: [], registeredCount: 0, waitlistCount: 0, capacity: null }) : Response.json({}));
    await retry();
    expect(text()).toContain(he.eventDetail.noParticipants);
    expect(screen.getByRole('button', { name: he.eventDetail.registerCta })).toBeTruthy();
  });
  it('an event: a saved sign-up or cancel whose list was not read again shows as saved, over the list from before', async () => {
    h.reads = { '/api/events/x1': { data: { event: { id: 'x1', kind: 'race', name: 'Race', date: '2027-01-10', location: null, description: null, capacity: 20, distances: [], status: 'published' } } } };
    const other = { athleteId: 'b2', name: 'Dana', avatarUrl: null, status: 'registered', createdAt: '2026-12-01' };
    const list = (participants: unknown[]) => Response.json({ participants, registeredCount: participants.length, waitlistCount: 0, capacity: 20 });
    const E = he.eventDetail;
    h.fetch = (u) => (u.endsWith('/registrations') ? list([other]) : null);
    const { default: P } = await import('@/app/(app)/dashboard/calendar/[id]/page');
    draw(<P />); await flush();
    h.fetch = (u) => (u.startsWith('POST') ? Response.json({ registration: { status: 'registered' } }) : u.startsWith('DELETE') ? Response.json({ success: true }) : null);
    fireEvent.click(screen.getByRole('button', { name: E.registerCta })); await flush();
    expect(text()).toContain(E.youAreRegistered);
    expect(text()).toContain(E.notRefreshed);
    expect(text()).toContain('1/20');
    expect(text()).not.toContain(W.title);
    expect(text()).not.toContain(E.actionError);
    fireEvent.click(screen.getByRole('button', { name: E.cancelRegistration })); await flush();
    expect(text()).not.toContain(E.youAreRegistered);
    expect(screen.getByRole('button', { name: E.registerCta })).toBeTruthy();
    h.fetch = (u) => (u.endsWith('/registrations') ? list([other, { ...other, athleteId: 'a1' }]) : null);
    await retry();
    expect(text()).not.toContain(E.notRefreshed);
    expect(text()).toContain(E.youAreRegistered);
  });
});

describe('the feedback form with no run named', () => {
  const show = async () => { const { default: P } = await import('@/app/(app)/dashboard/feedback/page'); draw(<P />); await flush(); };
  const F = he.workoutFeedback;
  it('staff: the way to what the runners wrote, and no form', async () => {
    localStorage.setItem('coach_email', 'coach@example.com');
    await show();
    expect(screen.getByRole('link', { name: F.staffOpen }).getAttribute('href')).toBe('/dashboard/workout-feedback');
    expect(screen.queryByRole('button', { name: F.submit })).toBeNull();
  });
  it('a runner: the form, as before', async () => {
    await show();
    expect(screen.getByRole('button', { name: F.submit })).toBeTruthy();
    expect(screen.queryByRole('link', { name: F.staffOpen })).toBeNull();
  });
});

describe('the program', () => {
  const plan = { data: { weekStart: '2026-12-27', hasPlan: false, sessions: [] } };
  const show = async () => { const { default: P } = await import('@/app/(app)/dashboard/program/page'); draw(<P />); await flush(); fireEvent.click(screen.getByText(he.program.training)); await flush(); };
  it('the uploaded sheets were not read: not "no plan"', async () => {
    h.reads = { '/api/program-weeks': FAIL, '/api/plans/weeks': { data: { weekStarts: [] } }, '/api/plans/week': plan };
    await show();
    expect(text()).toContain(W.title);
    expect(text()).not.toContain(he.program.noStructuredPlan);
    await retry();
    expect(h.retried).toContain('/api/program-weeks');
  });
  it.each([[false, 0], [true, 6], [undefined, 6]])('one session in the week, the plan is out: %s. Days called rest: %s', async (hasClubPlan, rest) => {
    const run = { dayOfWeek: 2, key: 'k', name: 'קל', type: 'easy', kind: 'single', optional: false, kmMin: 10, kmMax: 10, durationSec: 3000, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'no_target' }] };
    h.reads = { '/api/program-weeks': { data: [] }, '/api/plans/weeks': { data: { weekStarts: [] } }, '/api/plans/week': { data: { weekStart: '2026-12-27', hasPlan: true, hasClubPlan, dailyDistances: [], sessions: [run] } } };
    await show();
    expect(screen.queryAllByText(he.program.restDay)).toHaveLength(rest);
  });
  it('only the list of weeks was not read: said above, and the rest is as it was', async () => {
    h.reads = { '/api/program-weeks': { data: [] }, '/api/plans/weeks': FAIL, '/api/plans/week': plan };
    await show();
    expect(text()).toContain(W.partial);
    expect(text()).toContain(he.program.noStructuredPlan);
    expect(text()).not.toContain(W.title);
  });
});
