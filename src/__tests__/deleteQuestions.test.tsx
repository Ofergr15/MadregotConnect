// @vitest-environment happy-dom
// What a delete takes with it is said before it happens, and nothing is sent before "yes". The real screens; the sheets are plain.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { splitIntoGroups } from '@/lib/ai/splitGroups';

const Confirm = ({ open, title, description, confirmLabel, cancelLabel, onConfirm, onOpenChange }: { open: boolean; title: string; description?: string; confirmLabel: string; cancelLabel?: string; onConfirm: () => void; onOpenChange: (o: boolean) => void }) => (open
  ? <div role="alertdialog"><h2>{title}</h2><p>{description}</p><button onClick={() => { onOpenChange(false); onConfirm(); }}>{`yes: ${confirmLabel}`}</button><button onClick={() => onOpenChange(false)}>{`no: ${cancelLabel}`}</button></div> : null);
vi.mock('@/components/ui', async (orig) => ({
  ...(await orig<object>()), ConfirmSheet: Confirm,
  Sheet: ({ open, title, children }: { open: boolean; title?: ReactNode; children: ReactNode }) => (open ? <div>{title}{children}</div> : null),
}));
/** What `useApi` answers, by the start of the path. */
let read: Record<string, unknown> = {};
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}), useApi: (k: string | null) => ({ data: k ? read[Object.keys(read).find((p) => k.startsWith(p)) ?? ''] : undefined, mutate: async () => {}, isLoading: false }) }));
vi.mock('@/lib/auth/authed-fetch', () => ({ authedFetch: (url: string, init?: RequestInit) => fetch(url, init) }));
vi.mock('@/components/podium/ReceivePanels', () => ({ ReceivePanel: () => null, DistributePanel: () => null }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/impersonation', async (orig) => ({ ...(await orig<object>()), useIsSuperUser: () => false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('') }));
vi.mock('@/components/WeekView', () => ({ WeekView: () => <output data-testid="week" /> }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanVerifyCard', () => ({ PlanVerifyCard: () => null }));
vi.mock('@/app/(app)/dashboard/plan/new/PlanNamesCard', () => ({ PlanNamesCard: () => null }));
/** What the watch reads say of the week. */
let watch: { data?: object; error?: unknown } = {};
vi.mock('@/components/plans/PlanWatchTrack', async (orig) => ({ ...(await orig<object>().catch(() => ({}))), usePlanWatch: () => watch }));

let answers: Array<[string, string, number, unknown]> = [];
const sent: Array<[string, string, unknown]> = [];
beforeEach(() => {
  read = {}; answers = []; sent.length = 0; watch = {};
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    const m = init?.method ?? 'GET';
    if (m !== 'GET') sent.push([m, url, init?.body ? JSON.parse(init.body) : null]);
    const a = answers.find(([am, u]) => am === m && url.startsWith(u));
    return Response.json(a ? a[3] : {}, { status: a?.[2] ?? 200 });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const show = (ui: ReactNode) => act(async () => { render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>); });
const question = () => screen.getByRole('alertdialog').querySelector('p')?.textContent ?? '';
const tap = (text: string | RegExp) => act(async () => { fireEvent.click(screen.getByText(text)); });
const say = (ns: string, k: string, v?: Record<string, string | number>) => createTranslator({ locale: 'he', messages: he, namespace: ns as never })(k as never, v as never) as string;

describe('a draft that waits for approval', () => {
  const draft = { id: 'd', kind: 'cheers', path: '/api/admin/cheers', body: {}, byId: 'w', byName: 'W', at: '2026-12-20T10:00:00Z', title: 'go' };
  it('"לא לפרסם" says the text goes for good, and only then it goes', async () => {
    read = { '/api/admin/content/drafts': { drafts: [draft] } };
    const { DraftsWaiting } = await import('@/components/content/DraftsWaiting');
    await show(<DraftsWaiting />);
    await tap('לא לפרסם');
    expect(question()).toBe(say('draftsWaiting', 'rejectAsk', { title: 'go' }));
    await tap(/^no:/);
    expect(sent).toEqual([]);
    await tap('לא לפרסם'); await tap(/^yes:/);
    expect(sent).toEqual([['POST', '/api/admin/content/drafts', { id: 'd', action: 'reject' }]]);
  });
  it('one that may be out already says that the published one stays', async () => {
    read = { '/api/admin/content/drafts': { drafts: [{ ...draft, publishing: { at: '2026-12-20T11:00:00Z', unclear: true } }] } };
    const { DraftsWaiting } = await import('@/components/content/DraftsWaiting');
    await show(<DraftsWaiting />);
    await tap('לא לפרסם');
    expect(question()).toBe(say('draftsWaiting', 'rejectAskMaybeOut', { title: 'go' }));
  });
});

it('a test a trainee entered: rejecting asks first', async () => {
  const { PendingTests } = await import('@/components/academy/PendingTests');
  await show(<PendingTests onDecided={() => {}} pending={[{ testId: 't1', athleteId: 'a', name: 'Dana', date: '2026-12-10', protocol: '30min', durationSec: 1800, distanceM: 6500, avgHr: null, paceSec: 277, submittedAt: null, implausible: false }]} />);
  await tap(he.academy.pendingTests.reject);
  expect(screen.getByRole('alertdialog').querySelector('h2')?.textContent).toBe('לדחות את הטסט של Dana מ־10.12?');
  expect(sent).toEqual([]);
  await tap(/^yes:/);
  expect(sent).toEqual([['PATCH', '/api/academy/tests', { testId: 't1', action: 'reject' }]]);
});

it.each([[null, 'rejectAsk'], ['with wind', 'rejectAskNote']])('a result a member sent (note: %s): rejecting asks first', async (notes, key) => {
  const r = { id: 'r', test_name: '2000m', athlete_name: 'Dana', athlete_id: 'a', time_seconds: 363, notes, recorded_on: null, rank: null };
  answers = [['GET', '/api/academy/benchmarks?status=pending', 200, { results: [r] }], ['GET', '/api/academy/benchmarks', 200, { results: [], tests: ['2000m'] }]];
  const { AcademyResults } = await import('@/components/AcademyResults');
  await show(<AcademyResults />);
  await act(async () => { fireEvent.click(await screen.findByTitle(he.academyResults.reject)); });
  expect(question()).toContain('6:03');
  expect(question().includes('ההערה')).toBe(key === 'rejectAskNote');
  expect(sent).toEqual([]);
  await tap(/^yes:/);
  expect(sent).toEqual([['PATCH', '/api/academy/benchmarks', { id: 'r', action: 'reject', seenSeconds: 363 }]]);
});

it('undoing a payment mark says the amount goes', async () => {
  const { PaymentsView } = await import('@/components/academy/AcademyPayments');
  const row = { athleteId: 'a', name: 'Dana', bandNumber: null, coachId: null, coachName: null, state: 'paid', status: 'active', monthlyAmountIls: 400, paidAmountIls: 350, paidSource: 'manual', daysSinceLink: null, coachedForFree: false, needsAttention: false, note: null };
  const onAction = vi.fn();
  await show(<PaymentsView payouts={[]} economics={null} onAction={onAction} board={{ period: '2026-12-01', rows: [row], unpaid: [], paid: [row], kpi: { trainees: 1, activeStandingOrders: 0, unpaid: 0, awaitingLink: 0, coachedForFree: 0, collectedIls: 350, expectedIls: 400 }, freeRiders: [], needsAttention: 0 } as never} />);
  await tap(he.academyPayments.unmarkPaid);
  expect(question()).toBe(he.academyPayments.unmarkAsk);
  expect(onAction).not.toHaveBeenCalled();
  await tap(/^yes:/);
  expect(onAction).toHaveBeenCalledWith(row, 'unmark_paid');
});

it('the bin in the workout library asks, by name', async () => {
  answers = [['GET', '/api/academy/workouts', 200, { workouts: [{ id: 'w1', name: 'Hills', workout: { steps: [] }, created_at: '' }] }]];
  const { AcademyPlanComposer } = await import('@/components/AcademyPlanComposer');
  await show(<AcademyPlanComposer athletes={[{ id: 'a1', name: 'Noa', hasGarmin: true, band: null, paceOffsetSec: null }] as never} initialAthleteId="a1" />);
  await act(async () => { fireEvent.click(screen.getAllByText(he.academyPlanComposer.choose)[0]); });
  await tap(he.academyPlanComposer.sourceLibrary);
  await act(async () => { fireEvent.click(await screen.findByLabelText(he.academyPlanComposer.libraryRemove)); });
  expect(screen.getByRole('alertdialog').textContent).toContain('למחוק את ״Hills״?');
  expect(sent).toEqual([]);
  await tap(/^yes:/);
  expect(sent).toEqual([['DELETE', '/api/academy/workouts?id=w1', null]]);
});

describe('a badge', () => {
  const open = async (rule_type: string) => {
    answers = [...answers, ['GET', '/api/badges', 200, { badges: [{ id: 'b', code: 'b', name_he: 'תג', name_en: 'Badge', description_he: null, description_en: null, icon: 'x', icon_url: null, rule_type, rule_params: {}, active: true, created_at: '' }] }]];
    const { BadgeManager } = await import('@/components/BadgeManager');
    await show(<BadgeManager />);
    await act(async () => { fireEvent.click(await screen.findByText('תג')); });
    await tap(he.badgeManager.delete);
  };
  it('of a challenge says the challenge goes too', async () => { await open('challenge_completed'); expect(question()).toBe(he.badgeManager.deleteChallengeBadgeDesc); });
  it('of its own: as before', async () => { await open('cumulative_distance'); expect(question()).toBe(he.badgeManager.deleteBadgeDesc); });
  it('refused by the server: its reason, in the words of the screen', async () => {
    answers = [['DELETE', '/api/admin/badges/b', 409, { code: 'badge-has-challenge', error: 'x', message: 'y' }]];
    await open('challenge_completed'); await tap(/^yes:/);
    await waitFor(() => expect(screen.getByText(he.badgeManager.badgeHasChallenge)).toBeTruthy());
  });
});

describe('the planner', () => {
  const page = async (status: string, w: typeof watch, refusal?: [number, object]) => {
    watch = w;
    const week = splitIntoGroups({ workouts: [{ dayOfWeek: 0, name: 'sun', steps: [] }] } as never);
    if (refusal) answers.push(['DELETE', '/api/plans', ...refusal]);
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
      if (url.startsWith('/api/plans?')) return Response.json({ plans: [{ id: 'p', week_start_date: new URLSearchParams(url.split('?')[1]).get('week_start_date'), status, created_at: '2026-12-01T00:00:00Z', parsed_workouts: week, weekVersion: 'v' }] });
      if (init?.method === 'DELETE') { sent.push(['DELETE', url, JSON.parse(init.body!)]); return Response.json(refusal?.[1] ?? {}, { status: refusal?.[0] ?? 200 }); }
      return Response.json({}, { status: 404 });
    });
    const { default: Page } = await import('@/app/(app)/dashboard/plan/new/page');
    await show(<Page />);
    await screen.findByTestId('week');
    await act(async () => { fireEvent.click(screen.getByLabelText(he.planner.remove)); });
  };
  const start = (k: keyof typeof he.planner) => String(he.planner[k]).split('{group}')[1];
  it.each([
    ['on a watch', 'pushed', { data: { delivered: true, runners: [], notSent: [] } }, 'removeConfirmSent'],
    ['a draft of a week that is on a watch', 'draft', { data: { delivered: true, runners: [], notSent: [] } }, 'removeConfirmSent'],
    ['published in the app only', 'pushed', { data: { delivered: false, runners: [], notSent: [] } }, 'removeConfirmPublished'],
    ['a draft', 'draft', { data: { delivered: false, runners: [], notSent: [] } }, 'removeConfirm'],
    ['not known', 'pushed', { error: new Error('x') }, 'removeConfirmUnknown'],
  ] as const)('%s', async (_n, status, w, key) => {
    await page(status, w);
    expect(question()).toContain(start(key));
    expect(sent).toEqual([]);
  });
  it('a draft says that of a week published before, the links to runs go too; one on a watch, that it leaves the app', () => {
    expect(he.planner.removeConfirm).toContain('אם השבוע כבר פורסם פעם, יימחק גם החיבור בין הריצות לאימונים, כולל מה שתוקן ידנית.');
    expect(en.planner.removeConfirm).toContain('If the week was ever published');
    expect(he.planner.removeConfirmSent).toContain('התוכנית תיעלם מהאפליקציה לכולם');
  });
  it('refused by the server: says why, and the week stays on the screen', async () => {
    await page('pushed', { data: { delivered: true, runners: [], notSent: [] } }, [409, { code: 'week-sent', message: 'server' }]);
    await tap(/^yes:/);
    expect(screen.getAllByText(he.planner.errors.weekSent).length).toBeGreaterThan(0);
    expect(screen.getByTestId('week')).toBeTruthy();
  });
});

describe('Podium', () => {
  const page = async (state: string, deliveredAt: string | null, receivedAt: string | null = null, group = false) => {
    const round = { id: 'r', title: 'Dec', state, sentAt: state === 'sent' ? '2026-12-01T00:00:00Z' : null, receivedAt, budget: 150, budgets: {}, opensAt: '2026-12-01T00:00:00Z', locksAt: '2026-12-10T00:00:00Z', audience: 'core', audienceIds: [], expectedCount: null };
    read = { '/api/admin/podium': { rounds: [round], round, products: [], orders: [{ id: 'o', athleteId: group ? null : 'a', label: group ? 'Extras' : null, items: {}, submittedAt: '2026-12-02T00:00:00Z', approval: 'none', updatedAt: '2026-12-02T00:00:00Z', deliveredAt }], core: ['a'], people: { a: { name: 'Dana', avatarUrl: null } } } };
    const { default: Page } = await import('@/app/(app)/dashboard/store/podium/admin/page');
    await show(<Page />);
  };
  it.each([['open', 'deleteRound'], ['sent', 'deleteSentRound']])('a round that is %s', async (state, key) => {
    await page(state, null);
    await tap('עריכה'); await tap('מחיקת הסבב');
    expect(screen.getByRole('alertdialog').textContent).toContain(say('podiumAdmin', key, { count: 1 }));
    expect(sent).toEqual([]);
  });
  it.each([['arrived', null, '2026-12-05T00:00:00Z'], ['handed out', '2026-12-06T00:00:00Z', null]])('a round marked back to "not sent" that was %s: its record goes too', async (_n, delivered, received) => {
    await page('locked', delivered, received);
    await tap('עריכה'); await tap('מחיקת הסבב');
    expect(screen.getByRole('alertdialog').textContent).toContain(say('podiumAdmin', 'deleteSentRound', { count: 1 }));
  });
});

it('the photos of a session: taking the card out of the feed asks first', async () => {
  read = { '/api/quality-session/photos': { card: { id: 'c', link: 'https://photos.app.goo.gl/x', media: [] } } };
  const { SessionPhotos } = await import('@/components/quality-session/SessionPhotos');
  await show(<SessionPhotos date="2026-12-22" />);
  await tap(he.sessionPhotos.remove);
  expect(question()).toBe('הכרטיס יירד מהפיד לכולם. אי אפשר לבטל.');
  await tap(/^no:/);
  expect(sent).toEqual([]);
  await tap(he.sessionPhotos.remove); await tap(/^yes:/);
  expect(sent).toEqual([['DELETE', '/api/quality-session/photos?date=2026-12-22', null]]);
});

it('nothing here promises that the server refuses', () => {
  const asks = [he.planner.removeConfirmSent, he.planner.removeConfirmPublished, he.planner.removeConfirmUnknown, he.podiumAdmin.deleteSentRound, he.podiumAdmin.deleteDeliveredOrder, he.badgeManager.deleteChallengeBadgeDesc];
  for (const a of asks) expect(a).not.toMatch(/אי אפשר למחוק/);
  for (const n of [0, 1, 3]) expect(createTranslator({ locale: 'en', messages: en, namespace: 'podiumAdmin' })('deleteSentRound', { count: n })).toMatch(/cannot be undone/);
});

it('a rejected result is listed for staff and can go back to approval', async () => {
  const r = { id: 'rj', test_name: '2000m', athlete_name: 'Dana', athlete_id: 'a', time_seconds: 363, notes: null, recorded_on: null, rank: null, status: 'rejected' };
  answers = [
    ['GET', '/api/academy/benchmarks?status=rejected', 200, { results: [r] }],
    ['GET', '/api/academy/benchmarks?status=pending', 200, { results: [] }],
    ['GET', '/api/academy/benchmarks', 200, { results: [], tests: ['2000m'] }],
    ['PATCH', '/api/academy/benchmarks', 200, { result: { ...r, status: 'pending' } }],
  ];
  const { AcademyResults } = await import('@/components/AcademyResults');
  await show(<AcademyResults />);
  expect(await screen.findByText(he.academyResults.rejectedTitle.replace('{count}', '1'))).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByTitle(he.academyResults.restore)); });
  expect(sent).toEqual([['PATCH', '/api/academy/benchmarks', { id: 'rj', action: 'restore', seenSeconds: 363 }]]);
});
