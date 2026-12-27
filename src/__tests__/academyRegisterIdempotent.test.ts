import { describe, expect, it, vi, beforeEach } from 'vitest';

// 2026-11-18: an imported trainee, accepted at 18:06, got two "academy_form_received" mails and
// staff two heads-ups (18:14, 18:15). A repeat submit inside FORM_RESEND_WINDOW_MS saves but
// mails nobody; a submit after acceptance never says "קיבלנו".

let athlete: Record<string, unknown> | null;
let card: Record<string, unknown>;
let mailLog: { candidate_id: string; template: string; created_at: string }[];
const notify = vi.fn();
const received = vi.fn((u: { candidateId?: string }) => {
  mailLog.push({ candidate_id: u.candidateId!, template: 'academy_form_received', created_at: new Date().toISOString() });
});
const staffPush = vi.fn();
const accept = vi.fn();

vi.mock('@/lib/email', () => ({
  notifyAdminNewAcademyRegistration: (u: unknown) => notify(u),
  notifyAcademyFormReceived: (u: any) => received(u),
}));
vi.mock('@/lib/notifications/staff', () => ({
  notifyStaff: (o: unknown) => { staffPush(o); return Promise.resolve({ recipients: 1, sent: 1 }); },
  academyManagerIds: () => Promise.resolve([]),
}));
let mailWent: boolean | null = null;
let mailTo: string | null = null;
/** Unset: outside a request, as in every other test. */
const later = vi.hoisted(() => ({ run: null as null | ((job: () => Promise<void>) => void) }));
vi.mock('next/server', async (orig) => {
  const real = await orig<typeof import('next/server')>();
  return { ...real, after: (job: () => Promise<void>) => { if (!later.run) throw new Error('outside a request scope'); later.run(job); } };
});
vi.mock('@/lib/academy/intake-server', () => ({
  recordFormCandidate: () => Promise.resolve('cand-1'),
  invitePrefill: () => Promise.resolve(null),
}));
vi.mock('@/lib/academy/registration', () => ({ mayRegister: () => Promise.resolve(true) }));
vi.mock('@/lib/academy/link-server', () => ({ likelyClubMember: () => Promise.resolve(null) }));
vi.mock('@/lib/academy/sheet-import-server', () => ({
  acceptImported: async () => { accept(); card.accepted_at = new Date().toISOString(); return { accepted: true, ...(mailWent === null ? {} : { mailed: mailWent, to: mailTo }) }; },
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const f: Record<string, unknown> = {};
      const chain: any = {
        select: () => chain,
        eq: (k: string, v: unknown) => { f[k] = v; return chain; },
        gte: (k: string, v: unknown) => { f[`${k}>=`] = v; return chain; },
        in: () => chain,
        limit: () => chain,
        update: () => chain,
        or: () => chain,
        insert: () => chain,
        single: () => Promise.resolve({ data: { id: 'new-1' }, error: null }),
        maybeSingle: () => Promise.resolve({ data: table === 'academy_candidates' ? card : athlete, error: null }),
        then: (resolve: (v: unknown) => unknown) => {
          if (table === 'email_log') {
            const data = mailLog.filter(r => r.candidate_id === f.candidate_id && r.template === f.template && r.created_at >= String(f['created_at>=']));
            return Promise.resolve({ data, error: null }).then(resolve);
          }
          return Promise.resolve({ error: null }).then(resolve);
        },
      };
      return chain;
    },
  }),
}));

const { POST, FORM_RESEND_WINDOW_MS } = await import('@/app/api/academy/register/route');

let ipSeq = 0;
const post = async (payload: Record<string, unknown> = {}) => (await POST(new Request('https://x.test/api/academy/register', {
  method: 'POST', headers: { 'x-forwarded-for': `10.9.0.${++ipSeq}` },
  body: JSON.stringify({ name: 'Ofir Hayun', email: 'ofir@example.com', ...payload }),
}))).json();

const IMPORTED = { invited_at: new Date().toISOString(), id: 'cand-1', email: 'ofir@example.com', source: 'existing', intake: { _import: { invitedBy: { athleteId: 'mgr' } } }, athlete_id: 'a-1' };

beforeEach(() => {
  athlete = null; card = { source: 'new' }; mailLog = []; mailWent = null; mailTo = 'ofir@example.com'; later.run = null;
  [notify, received, staffPush, accept].forEach(m => m.mockClear());
});

describe('academy register idempotency', () => {
  it('a 10-minute window, as a constant', () => {
    expect(FORM_RESEND_WINDOW_MS).toBe(10 * 60_000);
  });

  it('the first submit still sends everything', async () => {
    expect(await post()).toEqual({ success: true });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(received).toHaveBeenCalledTimes(1);
    expect(staffPush).toHaveBeenCalledTimes(1);
  });

  it('a double submit inside the window sends once', async () => {
    await post();
    await post();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(received).toHaveBeenCalledTimes(1);
    expect(staffPush).toHaveBeenCalledTimes(1);
  });

  it('sends again once the window has passed', async () => {
    mailLog.push({ candidate_id: 'cand-1', template: 'academy_form_received', created_at: new Date(Date.now() - FORM_RESEND_WINDOW_MS - 60_000).toISOString() });
    await post();
    expect(received).toHaveBeenCalledTimes(1);
  });

  it('a submit after acceptance (no ?i=, the 11-18 path) sends no "received" mail, and the answer is the ordinary one', async () => {
    athlete = { id: 'a-1', approved: true, onboarding_status: 'active' };
    card = { ...IMPORTED, accepted_at: '2026-11-18T18:06:50Z' };
    expect(await post()).toEqual({ success: true });
    expect(received).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(staffPush).not.toHaveBeenCalled();
  });

  it('the auto-accept of an imported card runs exactly once across repeat submits', async () => {
    athlete = { id: 'a-1', approved: false, onboarding_status: 'academy_pending' };
    card = { ...IMPORTED, accepted_at: null };
    const token = 'a'.repeat(32);
    expect(await post({ inviteToken: token })).toMatchObject({ success: true, letIn: true });
    expect(await post({ inviteToken: token })).toMatchObject({ success: true, letIn: true, alreadyIn: true });
    expect(accept).toHaveBeenCalledTimes(1);
    expect(received).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([[true, true], [false, false], [null, false]])('the holder of an imported card hears whether the install mail went (%s)', async (went, said) => {
    athlete = { id: 'a-1', approved: false, onboarding_status: 'academy_pending' };
    card = { ...IMPORTED, accepted_at: null };
    mailWent = went;
    const token = 'a'.repeat(32);
    expect(await post({ inviteToken: token })).toEqual({ success: true, letIn: true, mailed: said });
    // Again, after they are in: nothing goes this time, so nothing is said to have gone.
    expect(await post({ inviteToken: token })).toEqual({ success: true, letIn: true, alreadyIn: true, mailed: false });
  });

  it.each([
    ['the typed one, written another way', ' Ofir@Example.com ', true],
    ['the one before it was corrected', 'before@example.com', false],
    ['nobody', null, false],
  ])('the install mail went to %s: said only when it is the typed address, and no address is in the answer', async (_n, to, said) => {
    athlete = { id: 'a-1', approved: false, onboarding_status: 'academy_pending' };
    card = { ...IMPORTED, accepted_at: null };
    mailWent = true; mailTo = to;
    const answer = await post({ inviteToken: 'a'.repeat(32) });
    expect(answer).toEqual({ success: true, letIn: true, mailed: said });
    expect(JSON.stringify(answer)).not.toContain('@');
  });

  it.each([
    ['its own, written another way', ' Ofir@Example.com ', 1],
    ['none', null, 1],
    ['another one', 'card@example.com', 0],
    ['not known', undefined, 0],
  ])('the address on an imported card is %s: let in, or left to staff', async (_n, email, times) => {
    athlete = { id: 'a-1', approved: false, onboarding_status: 'academy_pending' };
    card = { ...IMPORTED, email, accepted_at: null };
    const said = times ? { success: true, letIn: true, mailed: false } : { success: true, letIn: false };
    expect(await post({ inviteToken: 'a'.repeat(32) })).toEqual(said);
    expect(accept).toHaveBeenCalledTimes(times);
    expect(notify).toHaveBeenCalledTimes(1 - times);
    if (!times) expect(notify.mock.calls[0][0].cardEmail).toBe(email);
  });

  it('a link of one card and the address of another: nothing is said of the other card', async () => {
    athlete = { id: 'a-1', approved: true, onboarding_status: 'active' };
    card = { ...IMPORTED, id: 'cand-2', source: 'new', accepted_at: '2026-11-18T18:06:50Z' }; // the link's; the form was kept on cand-1
    expect(await post({ inviteToken: 'a'.repeat(32) })).toEqual({ success: true });
  });

  it('the mails and the push go once the answer is out', async () => {
    const kept: Array<() => Promise<void>> = [];
    later.run = (job) => { kept.push(job); };
    expect(await post()).toEqual({ success: true });
    expect([notify, received, staffPush].map((m) => m.mock.calls.length)).toEqual([0, 0, 0]);
    for (const job of kept) await job();
    expect([notify, received, staffPush].map((m) => m.mock.calls.length)).toEqual([1, 1, 1]);
  });

  it.each([['staff mail', 0], ['receipt mail', 1], ['staff push', 2]])('the %s fails: the other two still go, and so does the answer', async (_n, at) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    [notify, received, staffPush][at].mockImplementationOnce(() => { throw new Error('down'); });
    expect(await post()).toEqual({ success: true });
    expect([notify, received, staffPush].map((m) => m.mock.calls.length)).toEqual([1, 1, 1]);
    vi.restoreAllMocks();
  });

  it('accepted and not signed in yet: the own link hears it, a typed address the ordinary answer', async () => {
    athlete = { id: 'a-1', approved: true, onboarding_status: 'academy_pending' };
    const link = { inviteToken: 'a'.repeat(32) };
    card = { id: 'cand-1', invited_at: new Date().toISOString(), source: 'new', athlete_id: 'a-1', accepted_at: '2026-11-18T18:06:50Z' };
    expect(await post(link)).toEqual({ success: true, alreadyIn: true });
    expect(await post()).toEqual({ success: true });
    card = { ...IMPORTED, accepted_at: '2026-11-18T18:06:50Z' };
    expect(await post(link)).toEqual({ success: true, letIn: true, mailed: false, alreadyIn: true });
    expect(await post()).toEqual({ success: true });
    card = { id: 'cand-1', invited_at: new Date().toISOString(), source: 'new', athlete_id: 'a-1', accepted_at: null }; // approved, and the card is not accepted
    expect(await post(link)).toEqual({ success: true });
    for (const m of [notify, received, staffPush, accept]) expect(m).not.toHaveBeenCalled();
  });

  it('a typed address alone: one answer for a new, a waiting and a member address, with no word of a mail', async () => {
    mailWent = true;
    for (const row of [null, { id: 'a-1', approved: false, onboarding_status: 'academy_pending' }, { id: 'a-2', approved: true, onboarding_status: 'active' }]) {
      athlete = row as typeof athlete; card = { source: 'new' };
      expect(await post()).toEqual({ success: true });
    }
  });
});
