// @vitest-environment happy-dom
// The screens that approve, when the approval is refused with a reason. Synthetic data only.
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { emailMismatchResponse, managerAcceptsResponse } from '@/lib/academy/accept-address';
import { approveRefusal } from '@/lib/academy/approve-refusal';

const h = vi.hoisted(() => ({ reads: {} as Record<string, unknown>, q: '' }));
vi.mock('@/lib/api', () => ({ useApi: (k: string | null) => ({ data: k ? h.reads[k] : undefined, error: undefined, isLoading: false, mutate: async () => undefined }), apiHeaders: async () => ({}) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), canApprove: () => true }));
vi.mock('@/lib/features/use-feature', async (orig) => ({ ...(await orig<object>()), useFeature: () => false }));
vi.mock('@/components/ui', async (orig) => ({ ...(await orig<object>()), Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }), usePathname: () => '/dashboard', useSearchParams: () => new URLSearchParams(h.q),
}));

const { default: Settings } = await import('@/app/(app)/dashboard/settings/page');
const { default: People } = await import('@/app/(app)/dashboard/people/page');
const { default: EntryQueue } = await import('@/app/(app)/dashboard/entry-queue/page');
const { AcademyRegistrations } = await import('@/components/AcademyRegistrations');
const { OnboardingFunnel } = await import('@/components/admin/OnboardingFunnel');

const text = () => document.body.textContent ?? '';
const link = () => [...document.querySelectorAll('a')].find((a) => a.textContent === he.entryQueue.twoAddressesLink);
let refusal: () => Response;
const press = async (label: string, exact = true) => {
  const find = () => [...document.querySelectorAll('button')].find((b) => (exact ? b.textContent!.trim() === label : b.textContent!.includes(label)) && !(b as HTMLButtonElement).disabled);
  await waitFor(() => expect(find()).toBeTruthy());
  fireEvent.click(find()!);
};
const show = (ui: React.ReactElement) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);

beforeEach(() => {
  h.reads = {}; h.q = '';
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/admin/approve' ? refusal()
    : Response.json(url.startsWith('/api/academy/registrations') ? { registrations: [{ id: 'a', name: 'Applicant One', email: null, phone: null, approved: false }] }
      : url === '/api/admin/users' ? { maintenance: false, users: [{ id: 'm1', name: 'Runner One', email: 'one@example.test', role: 'runner', approved: false, groupId: 'g1', status: 'active' }] } : {}))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const now = new Date().toISOString();
const SCREENS: Array<[string, () => Promise<void>, string | null]> = [
  ['entry queue', async () => {
    h.reads = { '/api/admin/entry-queue': { maintenance: false, canApprove: true, groups: [{ id: 'g1', name: 'Pack 1' }], orphanRequests: [], members: [{
      id: 'm1', name: 'Runner One', email: null, groupId: 'g1', groupName: 'Pack 1', approved: false, blocked: false, academy: false, removed: false, lastSeenAt: null, createdAt: now,
      hasGarmin: false, hasStrava: false, hasPush: false, setupDone: 0, setupTotal: 0, setupMissing: [],
    }] } };
    show(<EntryQueue />); await press(he.entryQueue.approveEntry);
  }, he.entryQueue.resultFailed],
  ['people', async () => {
    h.reads = { '/api/admin/people': { today: '2026-12-25', people: [{
      id: 'm1', name: 'Runner One', role: 'runner', groupId: 'g1', groupName: 'Pack 1', status: 'invited', approved: false, source: null, lastRunDay: null, lastSeenAt: null, pushDevices: 0, joinedAt: null, setupMissing: [],
    }] } };
    show(<People />); await press('Runner', false); await press(he.people.actApprove);
  }, he.people.actFailed],
  ['academy registrations', async () => { show(<AcademyRegistrations />); await press(he.academyRegistrations.approve); }, he.notificationRouting.actionFailed],
  ['onboarding funnel', async () => {
    const lane = { stages: [{ key: 'approved', reached: 1, at: 1, stuck: 0, medianHours: null }], people: [{
      key: 'k', lane: 'club', name: 'Runner One', source: null, startedAt: now, at: 'approved', owner: null, waitingSince: now, waitingHours: 1, stuck: true, reached: {}, sent: [], groupId: 'g1', athleteId: 'm1', requestId: null,
    }] };
    h.reads = { '/api/admin/onboarding-funnel': { eventsRecording: true, journey: { club: lane, academy: { stages: [], people: [] } } } };
    show(<OnboardingFunnel />); await press(he.onbFunnel.j.actApproveNow);
  }, he.onbFunnel.j.actFailed],
  ['settings', async () => {
    h.reads = { '/api/auth/me': { canApprove: true }, '/api/groups': { groups: [{ id: 'g1', name: 'Group 1' }] } }; h.q = 'tab=users';
    show(<Settings />); await press(he.settings.approve);
  }, null],
];

describe.each(SCREENS)('%s', (_n, approve, general) => {
  it('two addresses: the words and the way there, and neither address', async () => {
    refusal = () => emailMismatchResponse('card@example.test', 'form@example.test');
    await approve();
    await waitFor(() => expect(text()).toContain(he.entryQueue.twoAddresses));
    expect(link()!.getAttribute('href')).toBe('/dashboard/academy?tab=funnel');
    for (const a of ['card@example.test', 'form@example.test']) expect(document.body.innerHTML).not.toContain(a);
  });
  it('for the academy manager: the server\'s sentence', async () => {
    refusal = managerAcceptsResponse;
    await approve();
    const { message } = await managerAcceptsResponse().json();
    await waitFor(() => expect(text()).toContain(message));
    expect(link()).toBeUndefined();
  });
  it.runIf(general)('no reason: as before', async () => {
    refusal = () => Response.json({ error: 'x' }, { status: 500 });
    await approve();
    await waitFor(() => expect(text()).toContain(general!));
  });
});

it('the rule', () => {
  const said = 'צריך לנסות שוב.';
  expect(approveRefusal(409, { message: said })).toEqual({ kind: 'said', text: said });
  expect(approveRefusal(400, { message: said })).toBeNull();
  expect(approveRefusal(409, { code: 'email_mismatch' })).toEqual({ kind: 'twoAddresses' });
  expect(approveRefusal(403, { code: 'protected', message: said })).toEqual({ kind: 'said', text: said });
  expect(approveRefusal(403, { message: said })).toBeNull();
  for (const a of [null, {}, { message: 'duplicate key' }, { message: 'רשום a@example.test' }, { message: 'א'.repeat(201) }]) expect(approveRefusal(409, a)).toBeNull();
});
