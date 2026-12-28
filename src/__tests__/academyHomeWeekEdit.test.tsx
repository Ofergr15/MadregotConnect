// @vitest-environment happy-dom
// The academy home turns to the new week on Sunday 00:00 while a card on it is being edited (a level's pace, what a level means):
// what was typed stays. The real shell, home and card; the shell's sheets are left out. Synthetic data only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { useRef } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';

const NEW = '2026-12-27';
const h = vi.hoisted(() => ({ asked: new Set<string>(), landed: true }));
const person = (id: string, name: string) => ({
  athleteId: id, name, approved: true, weekRuns: 2, weekKm: 20, attention: [], avatarUrl: null, band: null, academyCoachId: 'c1', academyCoachIds: ['c1'],
  academyCoachNames: ['Dana Levi'], hasPersonalPlan: true, hasGarmin: true, plannedCount: 3, completedCount: 2, daysSinceActivity: 1,
});
/** A new answer every week, as the server gives: new objects, the same levels. */
const members = (weekStart: string) => ({
  weekStart, scope: 'academy', members: [person('a', 'Noa Barak')], groups: [], coaches: [], pending: { registrations: 0, results: 0 },
  bands: [{ id: 'b4', name: 'דבוקה 4', bandNumber: 4, trainees: 1, paceProfile: { offsetSeconds: 30 } }, { id: 'b5', name: 'דבוקה 5', bandNumber: 5, trainees: 0, paceProfile: null }],
  team: { members: 1, approved: 1, activeThisWeek: 1, weekKm: 20, completionRate: 0.7 },
});
const answers = new Map<string, unknown>();
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
// As the real one: the last answer stays while another key loads, unless the caller says no.
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  useApi: (url: string | null, o?: { keepPreviousData?: boolean }) => {
    const last = useRef<unknown>(undefined);
    if (url) h.asked.add(url);
    const week = url && /^\/api\/academy\/members\?weekStart=([\d-]+)/.exec(url)?.[1];
    if (week && !answers.has(week) && (week !== NEW || h.landed)) answers.set(week, members(week));
    const now = week ? answers.get(week) : undefined;
    if (now !== undefined) last.current = now;
    return { data: now ?? (o?.keepPreviousData === false ? undefined : last.current), error: undefined, isLoading: now === undefined, mutate: async () => {} };
  },
}));
vi.mock('@/lib/impersonation', async (orig) => ({ ...(await orig<object>()), useIsSuperUser: () => false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/dashboard/academy' }));
vi.mock('@/components/academy/MemberSheet', () => ({ MemberSheet: () => null }));
vi.mock('@/components/academy/AcademyQuickSheets', () => ({ PeopleSearchSheet: () => null, QuickActionSheet: () => null, SuggestionSheet: () => null, SHEET_HANDOFF_MS: 0 }));
vi.mock('@/components/tour/CoachTourOffer', () => ({ CoachTourOffer: () => null }));
import { AcademyShell } from '@/components/academy/AcademyShell';

const t = he.academy;
const settle = () => act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const pass = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); await settle(); };
const title = () => [...document.querySelectorAll('bdi')].map((b) => b.textContent).join(' ');
const shell = () => (
  <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
    <AcademyShell isManager scopeCoach={false} canEditRoles={false} canViewAs={false} myAthleteId={null} linkTab={null} linkThread={null} />
  </NextIntlClientProvider>
);

beforeEach(() => {
  h.asked.clear(); h.landed = true; answers.clear();
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date('2026-12-26T21:59:00Z') });
});
afterEach(() => { cleanup(); vi.useRealTimers(); window.history.replaceState(null, ''); });

it.each([['the answer is there at once', true], ['the answer comes later', false]])('a level\'s pace typed and left: it is still there after the week turned (%s)', async (_name, landed) => {
  h.landed = landed;
  const { rerender } = render(shell());
  await settle();
  expect(title()).toContain('20–26.12');
  fireEvent.click(screen.getByRole('button', { name: t.setPace })); // the level with no pace; the list is open because of it
  const box = () => document.querySelector('input[type="number"]') as HTMLInputElement | null;
  box()!.focus();
  fireEvent.change(box()!, { target: { value: '47' } });
  await pass(120_000);
  expect(title()).toContain('20–26.12'); // still in the field: it waits
  box()!.blur();
  const before = box();
  await pass(20_000);
  if (!landed) {
    expect(h.asked.has(`/api/academy/members?weekStart=${NEW}`)).toBe(true);
    expect(box()!.value).toBe('47');
    h.landed = true;
    rerender(shell()); await settle();
  }
  expect(title()).toContain('27.12–2.1');
  expect(box()).toBe(before); // the same field, not a new one
  expect(box()!.value).toBe('47');
});

it('what a level means, typed and left: it is still there too', async () => {
  render(shell());
  await settle();
  fireEvent.click(screen.getAllByRole('button', { name: t.bandMeaningEdit })[0]);
  const box = () => screen.queryByLabelText(t.bandMeaningLabel) as HTMLInputElement | null;
  fireEvent.change(box()!, { target: { value: 'Half in 1:45' } });
  box()!.blur();
  await pass(120_000);
  expect(title()).toContain('27.12–2.1');
  expect(box()!.value).toBe('Half in 1:45');
});
