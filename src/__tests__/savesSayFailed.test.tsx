// @vitest-environment happy-dom
// Two academy saves that failed in silence: taking a trainee out from their card, and the one-tap suggestion. The real
// shell, card and home are asked in turn; what the server answers is set here. Synthetic data only.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ answer: { status: 200, body: {} as unknown }, sent: [] as Array<{ action: string }> }));
const person = (id: string, name: string) => ({
  athleteId: id, name, approved: true, weekRuns: 3, weekKm: 30, attention: [], avatarUrl: null, band: null,
  academyCoachId: null, academyCoachIds: [], academyCoachNames: [], hasPersonalPlan: true, hasGarmin: true, hasTest: true, lastSeenAt: null,
});
const MEMBERS = {
  members: [person('t1', 'Dana Test'), person('t2', 'Omer Test')], coaches: [], bands: [], scope: 'manager',
  pending: { registrations: 0, results: 0 },
  team: { members: 2, approved: 2, activeThisWeek: 0, weekKm: 0, completionRate: null },
};
const SUGGESTION = { kind: 'pair', coachId: 'c1', people: [{ id: 't1', name: 'Dana Test' }], title: 'Pair one', sub: 'sub', primary: 'go' };
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  useApi: (key: string | null) => ({
    data: (key ?? '').split('?')[0] === '/api/academy/members' ? MEMBERS : undefined, isLoading: false, mutate: async () => {},
  }),
}));
vi.mock('@/lib/impersonation', async (orig) => ({ ...(await orig<object>()), useIsSuperUser: () => false }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(), usePathname: () => '/dashboard/academy',
}));
// The parts below the shell are asked for their props: what they draw has its own cases underneath.
vi.mock('@/components/academy/AcademyHome', () => ({
  AcademyHome: (p: { onSuggestion: (s: unknown) => void; onTrainee: (id: string) => void; suggestionFailed?: string | null }) => (
    <><button onClick={() => p.onSuggestion(SUGGESTION)}>suggest</button><button onClick={() => p.onTrainee('t1')}>dana</button>
      <button onClick={() => p.onTrainee('t2')}>omer</button><i data-testid="suggestion">{p.suggestionFailed ?? ''}</i></>
  ),
}));
vi.mock('@/components/academy/MemberSheet', () => ({
  MemberSheet: (p: { member: { athleteId: string } | null; onRemove?: (id: string) => void; removeFailed?: string | null; onOpenChange: (o: boolean) => void }) => (
    <><button onClick={() => p.onRemove?.('t1')}>remove</button><button onClick={() => p.onOpenChange(false)}>close</button>
      <i data-testid="card">{p.member?.athleteId ?? ''}</i><i data-testid="removal">{p.removeFailed ?? ''}</i></>
  ),
}));
vi.mock('@/components/academy/AcademyQuickSheets', () => ({
  PeopleSearchSheet: () => null, QuickActionSheet: () => null, SuggestionSheet: () => null, SHEET_HANDOFF_MS: 0,
}));
vi.mock('@/lib/academy/suggestions', async (orig) => ({ ...(await orig<object>()), buildSuggestions: () => [], nextSuggestion: () => SUGGESTION }));
vi.mock('@/components/tour/CoachTourOffer', () => ({ CoachTourOffer: () => null }));
import { AcademyShell } from '@/components/academy/AcademyShell';
import { SaveFailed } from '@/components/ui';

const wrap = (node: React.ReactNode) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
const open = () => wrap(<AcademyShell isManager scopeCoach={false} canEditRoles={false} canViewAs={false} myAthleteId={null} linkTab={null} linkThread={null} />);
beforeEach(() => {
  h.sent = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { body?: string }) => {
    if (init?.body) h.sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify(h.answer.body), { status: h.answer.status });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('the one-tap suggestion: said when it was not saved, gone after a good try', async () => {
  const v = open();
  h.answer = { status: 503, body: { error: 'not_ready' } };
  await act(async () => { v.getByText('suggest').click(); });
  expect([h.sent.map((b) => b.action), v.getByTestId('suggestion').textContent]).toEqual([['addCoach'], he.manageMembersSheets.saveFailed]);
  h.answer = { status: 200, body: { failed: 0, results: [] } };
  await act(async () => { v.getByText('suggest').click(); });
  expect(v.getByTestId('suggestion').textContent).toBe('');
});

it('taking a trainee out: said on that card only, and not after it was closed', async () => {
  const v = open();
  const failed = () => v.getByTestId('removal').textContent;
  h.answer = { status: 503, body: { error: 'not_ready' } };
  await act(async () => { v.getByText('dana').click(); });
  await act(async () => { v.getByText('remove').click(); });
  expect([h.sent.map((b) => b.action), failed()]).toEqual([['remove'], he.manageMembersSheets.saveFailed]);
  await act(async () => { v.getByText('omer').click(); });
  expect([v.getByTestId('card').textContent, failed()]).toEqual(['t2', '']);
  await act(async () => { v.getByText('dana').click(); });
  await act(async () => { v.getByText('close').click(); });
  await act(async () => { v.getByText('dana').click(); });
  expect(failed()).toBe('');
});

it('the words are drawn as an alert, a save or an action', () => {
  const v = wrap(<><SaveFailed /><SaveFailed action /><SaveFailed text="own words" /></>);
  expect(v.getAllByRole('alert').map((e) => e.textContent)).toEqual([he.manageMembersSheets.saveFailed, he.notificationRouting.actionFailed, 'own words']);
});
