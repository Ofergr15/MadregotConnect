// @vitest-environment happy-dom
// The other screens that approve: when the mail to them did not go, they say it in the entry queue's words. Synthetic data only.
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { mailNotSentKey, mailWent, reminderWent, requestAnswer } from '@/lib/onboarding/approve-mail';

const h = vi.hoisted(() => ({ reads: {} as Record<string, unknown>, again: 0 }));
const mutate = async () => { h.again += 1; };
vi.mock('@/lib/api', () => ({ useApi: (k: string | null) => ({ data: k ? h.reads[k] : undefined, error: undefined, isLoading: false, mutate }), apiHeaders: async () => ({}) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), canApprove: () => true }));
vi.mock('@/lib/features/use-feature', async (orig) => ({ ...(await orig<object>()), useFeature: () => false }));
vi.mock('@/components/ui', async (orig) => ({ ...(await orig<object>()), Sheet: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null) }));
const params = vi.hoisted(() => ({ q: '' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }), usePathname: () => '/dashboard', useSearchParams: () => new URLSearchParams(params.q),
}));

const { default: Settings } = await import('@/app/(app)/dashboard/settings/page');
const { default: People } = await import('@/app/(app)/dashboard/people/page');
const { AcademyRegistrations } = await import('@/components/AcademyRegistrations');
const { default: EntryQueue } = await import('@/app/(app)/dashboard/entry-queue/page');
const { JoinersInProgressList } = await import('@/components/admin/JoinersInProgress');
const { default: RegistrationsQueue } = await import('@/components/RegistrationsQueue');
const { OnboardingFunnel } = await import('@/components/admin/OnboardingFunnel');

const NOT_SENT = he.entryQueue.resultApprovedMailFailed, RELEASED = he.entryQueue.resultReleasedMailFailed;
/** Nothing in an answer says that a notification went. */
const PUSHED = 'נשלחה התראה';
const text = () => document.body.textContent ?? '';
const answer = (emailReason: string | null, released = false) => ({ success: true, released, sync: { closedRequests: 0, emailed: emailReason === null, emailReason } });
let approveAnswer: unknown;
const asked: string[] = [];
const press = async (label: string, exact = true) => {
  const find = () => [...document.querySelectorAll('button')].find((b) => (exact ? b.textContent!.trim() === label : b.textContent!.includes(label)) && !(b as HTMLButtonElement).disabled);
  await waitFor(() => expect(find()).toBeTruthy());
  fireEvent.click(find()!);
};
const framed = (ui: React.ReactElement) => <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>;
const show = (ui: React.ReactElement) => render(framed(ui));

beforeEach(() => {
  h.reads = {}; params.q = ''; asked.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    asked.push(url);
    const body = /\/(approve|resend|nudge|remind)$/.test(url) ? approveAnswer
      : url.startsWith('/api/academy/registrations') ? { registrations: [{ id: 'a', name: 'Applicant One', email: 'a@x', phone: null, approved: false }] }
        : url === '/api/admin/users' ? { maintenance: false, users: [{ id: 'm1', name: 'Runner One', email: 'one@example.test', role: 'runner', approved: false, groupId: 'g1', status: 'active' }] } : {};
    return new Response(JSON.stringify(body), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const SCREENS: Array<[string, () => Promise<void>, string]> = [
  ['settings', async () => {
    h.reads = { '/api/auth/me': { canApprove: true }, '/api/groups': { groups: [{ id: 'g1', name: 'Group 1' }] } }; params.q = 'tab=users';
    show(<Settings />); await press(he.settings.approve);
  }, he.settings.approvedClubOpen],
  ['academy registrations', async () => {
    show(<AcademyRegistrations />); await press(he.academyRegistrations.approve);
  }, 'Applicant One'],
  ['people', async () => {
    h.reads = { '/api/admin/people': { today: '2026-12-25', people: [{
      id: 'm1', name: 'Runner One', role: 'runner', groupId: 'g1', groupName: 'Pack 1', status: 'invited', approved: false, source: null, lastRunDay: null, lastSeenAt: null, pushDevices: 0, joinedAt: null, setupMissing: [],
    }] } };
    show(<People />); await press('Runner', false); await press(he.people.actApprove);
  }, `✓ ${he.people.actApproved}`],
  ['onboarding funnel', () => funnel({ athleteId: 'm1', requestId: null }), `✓ ${he.people.actApproved}`],
];

async function funnel(over: object, label = he.onbFunnel.j.actApproveNow) {
    const lane = { stages: [{ key: 'approved', reached: 1, at: 1, stuck: 0, medianHours: null }], people: [{
      key: 'k', lane: 'club', name: 'Runner One', source: null, startedAt: new Date().toISOString(), at: 'approved', owner: null,
      waitingSince: new Date().toISOString(), waitingHours: 1, stuck: true, reached: {}, sent: [], groupId: 'g1', ...over,
    }] };
    h.reads = { '/api/admin/onboarding-funnel': { eventsRecording: true, journey: { club: lane, academy: { stages: [], people: [] } } } };
    show(<OnboardingFunnel />); await press(label);
}

describe.each(SCREENS)('%s', (_name, approve, plain) => {
  it.each([['failed', false, NOT_SENT], ['no-address', false, NOT_SENT], ['failed', true, RELEASED]] as const)('%s (released: %s): not sent', async (reason, released, words) => {
    approveAnswer = answer(reason, released);
    await approve();
    await waitFor(() => expect(text()).toContain(words));
    expect(text()).not.toContain(he.onbFunnel.j.actApproved);
    if (_name === 'academy registrations') expect(document.querySelector('[role="alert"]')!.textContent).toBe(`${words} (Applicant One)`);
  });
  it.each([[null], ['signed-in']])('%s: as before', async (reason) => {
    approveAnswer = answer(reason);
    await approve();
    await waitFor(() => { expect(asked).toContain('/api/admin/approve'); expect(text()).toContain(plain); });
    await new Promise((r) => setTimeout(r, 20));
    expect(text()).not.toContain(NOT_SENT);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
});

it('the rule, on answers without the field', () => {
  for (const a of [null, undefined, {}, { sync: null }, { sync: {} }, { released: true, sync: { emailReason: null } }]) expect(mailNotSentKey(a)).toBeNull();
});

describe('onboarding funnel: what it claims', () => {
  const LINK_SENT = `✓ ${he.onbFunnel.j.actApproved}`, APPROVED = `✓ ${he.people.actApproved}`, SENT = `✓ ${he.onbFunnel.j.actDone}`;
  const button = () => [...document.querySelectorAll('button')].map((b) => b.textContent!.trim()).filter((x) => x.startsWith('✓'));
  const ok = { ok: true, status: 'approved', activated: false };
  it.each([
    ['the mail went', { ...ok, emailed: true, emailReason: null }, LINK_SENT, SENT],
    ['no address', { ...ok, emailed: false, emailReason: 'no-address' }, APPROVED, NOT_SENT],
    ['mail is not set up', { ...ok, emailed: false, emailReason: 'email-not-configured' }, APPROVED, NOT_SENT],
    ['refused, with the service\'s own words', { ...ok, emailed: false, emailReason: 'You can only send testing emails' }, APPROVED, NOT_SENT],
    ['did not go, no reason given', { ...ok, emailed: false, emailReason: null }, APPROVED, NOT_SENT],
    ['let straight in', { ...ok, activated: true, emailed: false, emailReason: 'no-address' }, APPROVED, NOT_SENT],
    ['let straight in, the mail failed', { ...ok, activated: true, emailed: false, emailReason: 'boom' }, APPROVED, NOT_SENT],
    ['let straight in, and mailed', { ...ok, activated: true, emailed: true, emailReason: null }, APPROVED, null],
    ['approved before by somebody else', { ok: true, alreadyHandled: 'approved' }, APPROVED, null],
    ['an answer that says nothing', {}, APPROVED, null],
  ] as Array<[string, object, string, string | null]>)('only a request, %s', async (_n, answered, onButton, line) => {
    approveAnswer = answered;
    await funnel({ athleteId: null, requestId: 'q1' });
    await waitFor(() => expect(button()).toEqual([onButton]));
    expect(asked).toEqual(['/api/admin/registrations/approve']);
    for (const l of [SENT, NOT_SENT]) expect(text().includes(l), l).toBe(l === line);
    expect(text()).not.toContain('testing emails');
    expect(text()).not.toContain(PUSHED);
  });
  it.each(['rejected', 'missing'])('only a request, already %s: not said to be approved', async (alreadyHandled) => {
    approveAnswer = { ok: true, alreadyHandled };
    await funnel({ athleteId: null, requestId: 'q1' });
    await waitFor(() => expect(text()).toContain(he.onbFunnel.j.actFailed));
    expect(button()).toEqual([]);
  });
  it.each([
    ['a request', { athleteId: null, requestId: 'q1' }, { id: 'q1', groupId: 'g1' }],
    ['a member', { athleteId: 'm1', requestId: null }, { athleteId: 'm1' }],
  ])('%s: its mark goes along; one that changed is said, and the list is read again', async (_n, who, body) => {
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ error: 'request-changed', message: 'x' }), { status: 409 });
    }));
    h.again = 0;
    await funnel({ ...who, requestMark: 'm-1' });
    await waitFor(() => expect(text()).toContain(he.registrationsQueue.errorRequestChanged));
    expect(sent).toEqual([{ ...body, shownMark: 'm-1' }]);
    expect(h.again).toBe(1);
    expect(button()).toEqual([]);
  });
  it('a member: the link is said to be sent only when a mail went', async () => {
    approveAnswer = answer(null);
    await funnel({ athleteId: 'm1', requestId: null });
    await waitFor(() => expect(button()).toEqual([LINK_SENT]));
    cleanup();
    approveAnswer = { approved: true, message: 'Already approved', sync: null };
    await funnel({ athleteId: 'm1', requestId: null });
    await waitFor(() => expect(button()).toEqual([APPROVED]));
    expect(text()).not.toContain(SENT);
  });
});

it('the request route\'s answer, read by the same rule', () => {
  expect(mailWent(requestAnswer({ emailed: true }))).toBe(true);
  for (const a of [null, {}, { ok: true, alreadyHandled: 'approved' }]) { expect(mailWent(requestAnswer(a))).toBe(false); expect(mailNotSentKey(requestAnswer(a))).toBeNull(); }
});

describe('entry queue, a request', () => {
  const t = he.entryQueue, BANNER = 'המייל כבר יצא';
  const ok = { ok: true, status: 'approved', activated: false, joinUrl: 'https://x.test/join/t', fullName: 'Applicant One' };
  const request = (id: string, fullName: string) => ({ id, email: `${id}@example.test`, groupId: 'g1', createdAt: '2030-01-01T10:00:00Z', fullName });
  const open = (...orphanRequests: object[]) => {
    h.reads = { '/api/admin/entry-queue': { maintenance: false, canApprove: true, members: [], groups: [{ id: 'g1', name: 'Pack 1' }], orphanRequests } };
    show(<EntryQueue />);
  };
  it.each([
    ['the mail went', { ...ok, emailed: true, emailReason: null }, t.orphanApproved, 'sent'],
    ['no address', { ...ok, emailed: false, emailReason: 'no-address' }, NOT_SENT, 'not'],
    ['refused, with the service\'s own words', { ...ok, emailed: false, emailReason: 'You can only send testing emails' }, NOT_SENT, 'not'],
    ['did not go, no reason given', { ...ok, emailed: false, emailReason: null }, NOT_SENT, 'not'],
    ['let straight in', { ...ok, activated: true, emailed: false, emailReason: 'no-address' }, NOT_SENT, 'not'],
    ['let straight in, and mailed', { ...ok, activated: true, emailed: true, emailReason: null }, he.people.actApproved, 'sent'],
    ['approved before by somebody else', { ok: true, alreadyHandled: 'approved' }, he.people.actApproved, 'none'],
  ] as Array<[string, object, string, 'sent' | 'not' | 'none']>)('%s', async (_n, answered, line, banner) => {
    approveAnswer = answered;
    open(request('r1', 'Applicant One'));
    await press(t.orphanApprove);
    await waitFor(() => expect([...document.querySelectorAll('p')].map((p) => p.textContent)).toContain(line));
    expect(text().includes(BANNER)).toBe(banner === 'sent');
    expect(text().includes(`${NOT_SENT} (Applicant One)`)).toBe(banner === 'not');
    if (line !== t.orphanApproved) expect(text()).not.toContain(t.orphanApproved);
    expect(text()).not.toContain('testing emails');
    expect(text()).not.toContain(PUSHED);
  });
  it('two approved, one mail did not go: the banner names that one and does not say that it went', async () => {
    open(request('r1', 'Applicant One'), request('r2', 'Applicant Two'));
    const buttons = () => [...document.querySelectorAll('button')].filter((b) => b.textContent!.trim() === t.orphanApprove);
    approveAnswer = { ...ok, emailed: true };
    fireEvent.click(buttons()[0]);
    await waitFor(() => expect(text()).toContain(BANNER));
    approveAnswer = { ...ok, fullName: 'Applicant Two', emailed: false };
    fireEvent.click(buttons().at(-1)!);
    await waitFor(() => expect(text()).toContain(`${NOT_SENT} (Applicant Two)`));
    expect(text()).not.toContain(BANNER);
  });
});

describe('a reminder, and the link again: sent only when the answer says so', () => {
  const j = he.onbFunnel.j, ip = he.onbFunnel.ip, SENT = `✓ ${j.actDone}`;
  const link = { at: 'link', athleteId: null, requestId: 'q1' }, stuck = { at: 'watch', athleteId: 'm1', requestId: null };
  it.each([
    ['the link, mailed', link, j.actResend, { ok: true, emailed: true, emailReason: null }, true],
    ['the link, not mailed', link, j.actResend, { ok: true, emailed: false, emailReason: 'boom' }, false],
    ['the link, nothing said', link, j.actResend, { ok: true }, false],
    ['a reminder to a device', stuck, j.actNudge, { ok: true, reachable: true, emailed: false }, true],
    ['a reminder by mail', stuck, j.actNudge, { ok: true, reachable: false, emailed: true }, true],
    ['a reminder that reached nobody', stuck, j.actNudge, { ok: true, reachable: false, emailed: false }, false],
  ] as Array<[string, object, string, object, boolean]>)('funnel: %s', async (_n, who, label, answered, went) => {
    approveAnswer = answered;
    await funnel(who, label);
    await waitFor(() => expect(text()).toContain(went ? SENT : ip.failed));
    expect(text()).not.toContain(went ? ip.failed : SENT);
    expect(text()).not.toContain('boom');
  });
  it.each([[true, false, true], [false, true, true], [false, false, false]])('people (reachable %s, emailed %s)', async (reachable, emailed, went) => {
    approveAnswer = { ok: true, reachable, emailed };
    h.reads = { '/api/admin/people': { today: '2026-12-25', people: [{
      id: 'm1', name: 'Runner One', role: 'runner', groupId: 'g1', groupName: 'Pack 1', status: 'active', approved: true, source: null, lastRunDay: null, lastSeenAt: null, pushDevices: 0, joinedAt: null, setupMissing: [],
    }] } };
    show(<People />); await press('Runner', false); await press(he.people.actRemind);
    await waitFor(() => expect(text()).toContain(went ? `✓ ${he.people.actSent}` : he.entryQueue.reminderFailed));
    expect(text()).not.toContain(went ? he.entryQueue.reminderFailed : `✓ ${he.people.actSent}`);
  });
  it.each([
    [{ ok: true, emailed: true }, true], [{ ok: true, reachable: true, emailed: false }, true], [{ ok: true, reachable: false, emailed: false }, false],
  ])('on the way in: %j', async (answered, went) => {
    approveAnswer = answered;
    const onSent = vi.fn();
    const person = { key: 'k', name: 'Runner One', athleteId: null, stage: 'watch', waitingHours: 1, stuck: false, reminder: 'entry', remindedToday: false };
    show(<JoinersInProgressList board={{ total: 1, lists: [{ world: 'adult', total: 1, steps: [{ step: 'watch', count: 1, stuck: 0, people: [person] }] }] } as never} dur={() => ''} onSent={onSent} />);
    await press(ip.remind);
    await waitFor(() => expect(text()).toContain(went ? `✓ ${ip.sentToday}` : ip.failed));
    expect(onSent).toHaveBeenCalledTimes(went ? 1 : 0);
    if (went) return;
    // The server counts that try as today's: still not "reminded".
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 429 })));
    await press(ip.remind);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await waitFor(() => expect(text()).toContain(ip.failed));
    expect(text()).not.toContain(ip.sentToday);
  });
  it('an answer that says nothing is not "sent"', () => { for (const a of [null, undefined, {}, { ok: true }]) expect(reminderWent(a)).toBe(false); });
});

describe('people: the card stays open while the list comes back', () => {
  const p = he.people, REMINDED = `✓ ${p.actSent}`;
  const list = (approved: boolean) => ({ '/api/admin/people': { today: '2026-12-25', people: [{
    id: 'm1', name: 'Runner One', role: 'runner', groupId: 'g1', groupName: 'Pack 1', status: approved ? 'active' : 'invited', approved, source: null, lastRunDay: null, lastSeenAt: null, pushDevices: 0, joinedAt: null, setupMissing: [],
  }] } });
  const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent!.trim() === label) as HTMLButtonElement | undefined;
  it.each([[null], ['failed']])('approved (mail: %s), and the reminder is not said to be sent', async (reason) => {
    h.reads = list(false); approveAnswer = answer(reason);
    const view = show(<People />); await press('Runner', false); await press(p.actApprove);
    await waitFor(() => expect(button(`✓ ${p.actApproved}`)?.disabled).toBe(true));
    h.reads = list(true); view.rerender(framed(<People />));
    await waitFor(() => expect(button(p.actRemind)?.disabled).toBe(false));
    expect(text()).not.toContain(REMINDED);
    expect(text().includes(NOT_SENT)).toBe(reason === 'failed');
    approveAnswer = { ok: true, reachable: true, emailed: false };
    await press(p.actRemind);
    await waitFor(() => expect(button(REMINDED)?.disabled).toBe(true));
    expect(asked).toContain('/api/admin/entry-queue/nudge');
    expect(text()).not.toContain(NOT_SENT);
  });
});

describe('settings: how long the words stay', () => {
  const s = he.settings;
  const later = () => {
    const due: Array<() => void> = [], real = globalThis.setTimeout;
    vi.stubGlobal('setTimeout', ((fn: () => void, ms?: number, ...a: unknown[]) => (ms === 8000 ? (due.push(fn), 0) : real(fn, ms, ...a))) as never);
    return due;
  };
  const open = async () => {
    h.reads = { '/api/auth/me': { canApprove: true }, '/api/groups': { groups: [{ id: 'g1', name: 'Group 1' }] } }; params.q = 'tab=users';
    show(<Settings />); await press(s.approve);
  };
  it('the plain line goes after 8 seconds, "not sent" stays until the next action on that person', async () => {
    const due = later();
    approveAnswer = answer(null); await open();
    await waitFor(() => { expect(text()).toContain(s.approvedClubOpen); expect(due).toHaveLength(1); });
    due[0]();
    await waitFor(() => expect(text()).not.toContain(s.approvedClubOpen));
    approveAnswer = answer('failed'); await press(s.approve);
    await waitFor(() => { expect(text()).toContain(NOT_SENT); expect(due).toHaveLength(2); });
    due[1]();
    await new Promise((r) => setTimeout(r, 30));
    expect(text()).toContain(NOT_SENT);
    approveAnswer = answer(null); await press(s.approve);
    await waitFor(() => expect(text()).not.toContain(NOT_SENT));
  });
});

describe('registrations: let straight in', () => {
  it.each([[false, true], [true, false]])('emailed %s', async (emailed, said) => {
    approveAnswer = { ok: true, status: 'approved', activated: true, emailed, emailReason: emailed ? null : 'no-address' };
    h.reads = { '/api/auth/me': { canApprove: true }, '/api/groups': { groups: [{ id: 'g1', name: 'Group 1' }] } };
    const requests = [{
      id: 'r1', email: 'r1@example.test', groupId: 'g1', groupName: 'Group 1', status: 'pending', createdAt: new Date().toISOString(), approvedAt: null, approvedBy: null, rejectedAt: null, rejectedBy: null,
      athleteId: null, stage: 'pending', athleteName: null, fullName: 'Applicant One', hasStrava: true, hasGarmin: false, inviteToken: null, unplaced: false, matchCandidates: [],
    }];
    h.reads = new Proxy(h.reads, { get: (o, k: string) => (String(k).startsWith('/api/admin/registrations') ? { requests, migrated: true } : o[k]) });
    show(<RegistrationsQueue />);
    const row = [...document.querySelectorAll('button')].find((b) => b.textContent!.includes('Applicant One'))!;
    fireEvent.click(row);
    await press(he.registrationsQueue.approve);
    await waitFor(() => expect(asked).toContain('/api/admin/registrations/approve'));
    await new Promise((r) => setTimeout(r, 30));
    expect(text().includes(`${NOT_SENT} (Applicant One)`)).toBe(said);
    expect(text()).not.toContain(PUSHED);
  });
});
