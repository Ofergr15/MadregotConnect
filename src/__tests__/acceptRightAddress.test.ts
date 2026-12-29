// Whose address an accept lets in: the card's own, or the one staff chose. The real form route and the real accept, over
// an in-memory database; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, uid } from './helpers/memory-db';

type Q = { table: string; op: string; payload: unknown };
let db: ReturnType<typeof createMemoryDb>;
let before: ((q: Q) => Promise<unknown> | null) | null = null;
let fail: ((q: Q) => { code: string; message: string } | null) | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const mails: Array<{ kind: string; email?: string; cardEmail?: string }> = [];
vi.mock('@/lib/email', async (orig) => {
  const real = await orig<Record<string, unknown>>();
  return Object.fromEntries(Object.keys(real).map((k) => [k, k.startsWith('notify') ? async (m: { email?: string; cardEmail?: string; candidateId?: string }) => {
    mails.push({ kind: k, email: m.email, cardEmail: m.cardEmail });
    // The send log the form's ten minutes are read from.
    if (k === 'notifyAcademyFormReceived') db.tables.email_log.push({ id: uid(), template: 'academy_form_received', candidate_id: m.candidateId, created_at: new Date().toISOString() });
    return { ok: true };
  } : real[k]]));
});
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => {} }));
const pushes = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: pushes, academyManagerIds: async () => [] }));
vi.mock('@/lib/athletes/test-accounts', () => ({ isTestAccount: async () => false }));
const letThrough: Array<{ email: string; approved: unknown }> = [];
vi.mock('@/lib/maintenance-release', () => ({ releaseFromMaintenance: async (a: { email: string }) => { letThrough.push({ email: a.email, approved: row().approved }); return { released: false }; } }));
vi.mock('@/lib/onboarding/approval-sync', () => ({ syncApprovedJoiner: async () => {} }));
vi.mock('@/lib/academy/registration', () => ({ mayRegister: async () => true }));
vi.mock('@/lib/academy/link-server', () => ({ likelyClubMember: async () => null }));
vi.mock('@/lib/academy/membership-server', () => ({ applyAcademyMembership: async () => {} }));
const mayAccept = vi.hoisted(() => ({ yes: true }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: manager }), requireStaffCaller: async () => ({ denied: null, caller: manager }) }));
vi.mock('@/lib/academy/pairing-server', () => ({ isAcademyManager: () => true, canAdmitToAcademy: () => mayAccept.yes, setPairCoaches: async () => ({ ok: true }) }));

const { POST } = await import('@/app/api/academy/register/route');
const { acceptAction } = await import('@/lib/academy/admit-server');

const LINK = 'c'.repeat(32), OWN = 'own@example.test', OTHER = 'other@example.test', COACH = uid(), ROW = uid(), CARD = uid();
const manager = { email: 'manager@example.test', isSuperUser: false, canApprove: false, isStaff: true, athleteId: COACH, role: 'academy_manager', roles: ['academy_manager'] };
const row = () => db.tables.athletes.find((a) => a.id === ROW)!;
const card = () => db.tables.academy_candidates[0];
const send = async (email: string) => {
  const r = await POST(new Request('https://x.test/f', { method: 'POST', headers: { 'x-forwarded-for': uid() }, body: JSON.stringify({ name: 'Dana Gal', email, phone: '0500000000', inviteToken: LINK, intake: { firstName: 'Dana' } }) }));
  return { status: r.status, body: await r.json() };
};
const accept = async (body: object = {}) => { const r = await acceptAction(CARD, manager as never, { coachIds: [COACH], ...body }); return { status: r.status, body: await r.json() }; };
const sent = (kind: string) => mails.filter((m) => m.kind === kind);
const staffMails = () => sent('notifyAdminNewAcademyRegistration');
const installMails = () => [...sent('notifyAcademyMoveIn'), ...sent('notifyAcademyAccepted')].map((m) => m.email);
const notIn = () => { expect(row().approved).toBe(false); expect(card().accepted_at).toBeNull(); expect(installMails()).toEqual([]); };
/** Runs `job` once, just before the first query that matches. */
const justBefore = (match: (q: Q) => boolean, job: () => Promise<unknown>) => { before = (q) => { if (!match(q)) return null; before = null; return job(); }; };
const rowWrite = (key: string, value: unknown) => (q: Q) => q.table === 'athletes' && q.op === 'update' && (q.payload as Record<string, unknown>)[key] === value;

beforeEach(() => {
  mails.length = 0; letThrough.length = 0; pushes.mockClear(); before = null; fail = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    wait: (q) => before?.(q as Q) ?? null, fail: (q) => fail?.(q as Q) ?? null,
    schema: {
      athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'role', 'extra_roles', 'status', 'approved', 'approved_at', 'approved_by', 'removed_at', 'created_at', 'first_seen_at', 'last_seen_at', 'invite_token', 'onboarding_status',
        'is_academy', 'academy_intake', 'academy_coach_id', 'is_super_user', 'is_approver', 'is_story_editor'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'athlete_id', 'invite_token', 'invited_at', 'source', 'intake', 'accepted_at', 'archived_at', 'updated_at', 'created_at', 'form_mail_claimed_at'],
      academy_candidate_events: ['id', 'candidate_id', 'stage', 'occurred_at', 'recorded_by', 'note', 'created_at'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'], onboarding_events: ['id', 'step', 'athlete_id'], coaches: ['id', 'email'], app_settings: ['key', 'value'],
      email_log: ['id', 'template', 'candidate_id', 'created_at'],
    },
    unique: { athletes: [['email']], academy_candidate_events: [['candidate_id', 'stage']] },
  });
  const base = { coach_id: COACH_ID, extra_roles: [], created_at: '2026-12-01T00:00:00Z', first_seen_at: null, last_seen_at: null, phone: null, academy_intake: null };
  db.tables.athletes.push(
    { ...base, id: COACH, name: 'Coach', email: 'coach@example.test', role: 'academy_coach', status: 'active', approved: true, onboarding_status: 'complete', invite_token: null },
    { ...base, id: ROW, name: 'Dana', email: OWN, role: 'academy_user', status: 'invited', approved: false, onboarding_status: 'academy_pending', invite_token: 'j'.repeat(32), is_academy: true, academy_coach_id: COACH },
  );
  db.tables.academy_candidates.push({ id: CARD, name: 'Dana', email: OWN, phone: null, athlete_id: ROW, invite_token: LINK, invited_at: new Date().toISOString(), source: 'existing', accepted_at: null, archived_at: null, form_mail_claimed_at: null,
    intake: { _import: { invitedBy: { athleteId: COACH, email: 'coach@example.test' } } } });
});

describe('the form and its own accept', () => {
  it.each([OWN, ' Own@Example.TEST '])('the card\'s own address, written "%s": let in, and the mail goes to it', async (email) => {
    Object.assign(card(), { email: 'Own@example.test' });
    expect((await send(email)).body).toEqual({ success: true, letIn: true, mailed: true });
    expect(row()).toMatchObject({ approved: true, status: 'active', email: OWN });
    expect(installMails()).toEqual(['Own@example.test']);
  });

  it('another address is written just before the accept writes: nobody is let in, and staff decide', async () => {
    let second: unknown;
    justBefore(rowWrite('approved', true), async () => { second = (await send(OTHER)).status; });
    expect((await send(OWN)).body).toEqual({ success: true, letIn: false });
    expect(second).toBe(200);
    expect(row().email).toBe(OTHER);
    notIn();
    expect(staffMails()).toHaveLength(1);
    expect((await accept()).body).toMatchObject({ code: 'email_mismatch', cardEmail: OWN, accountEmail: OTHER });
  });

  it('another address is written before the accept starts: the same', async () => {
    justBefore((q) => q.table === 'academy_candidates' && q.op === 'select' && row().phone === '0500000000', () => send(OTHER));
    expect((await send(OWN)).body).toEqual({ success: true, letIn: false });
    notIn();
  });

  it.each(['the write', 'the shorter second write'])('the accept lands just before %s of another address: the account stays as accepted', async (which) => {
    if (which !== 'the write') fail = (q) => (rowWrite('email', OTHER)(q) && 'academy_intake' in (q.payload as object) ? { code: '42703', message: 'column x does not exist' } : null);
    let first: unknown;
    justBefore((q) => rowWrite('email', OTHER)(q) && (which === 'the write' || !('academy_intake' in (q.payload as object))), async () => { first = (await send(OWN)).body; });
    expect((await send(OTHER)).body).toEqual({ success: true, letIn: true, mailed: false, alreadyIn: true, addressKept: true });
    expect(first).toEqual({ success: true, letIn: true, mailed: true });
    expect(row()).toMatchObject({ approved: true, status: 'active', email: OWN });
    expect(installMails()).toEqual([OWN]);
  });

  it('removed just before the write: as before, staff hear and nothing is written', async () => {
    justBefore(rowWrite('email', OWN), async () => { row().status = 'removed'; });
    expect((await send(OWN)).body).toEqual({ success: true, letIn: false });
    expect(row()).toMatchObject({ status: 'removed', approved: false, name: 'Dana' });
  });

  it.each([[OWN, OTHER], [OTHER, OWN]])('both at once (%s first): whoever is let in has the card\'s address', async (a, b) => {
    await Promise.all([send(a), send(b)]);
    if (row().approved) expect(row().email).toBe(OWN); else notIn();
    expect(installMails().every((m) => m === OWN)).toBe(true);
  });

  it.each([false, true])('an account that signed in with another address and is left as it is (approved: %s): not accepted by the form', async (approved) => {
    Object.assign(row(), { email: OTHER, approved, last_seen_at: '2026-12-20T00:00:00Z' });
    expect((await send(OWN)).body).toEqual({ success: true, letIn: false });
    expect(row()).toMatchObject({ email: OTHER, approved });
    expect(card().accepted_at).toBeNull();
    expect(installMails()).toEqual([]);
  });
});

describe('staff accept', () => {
  it('two addresses: refused in words that name both, nothing written; the preview offers the two', async () => {
    row().email = OTHER;
    const was = JSON.stringify([row(), card()]);
    const r = await accept();
    expect(r).toMatchObject({ status: 409, body: { code: 'email_mismatch', cardEmail: OWN, accountEmail: OTHER } });
    for (const s of [OWN, OTHER]) { expect(r.body.error).toContain(s); expect(r.body.message).toContain(s); expect(r.body.question).not.toContain(s); }
    expect(r.body.question).toMatch(/[א-ת].*\?$/);
    expect((await accept({ confirmedEmail: 'third@example.test' })).status).toBe(409);
    expect((await accept({ preview: true })).body).toMatchObject({ emailChoice: { cardEmail: OWN, accountEmail: OTHER } });
    expect((await accept({ preview: true, confirmedEmail: OTHER })).body).toMatchObject({ to: OTHER });
    expect(JSON.stringify([row(), card()])).toBe(was);
    expect(mails).toEqual([]);
  });

  it('a phone shows a sentence for every address: `message` stays short and plain, `error` has both', async () => {
    row().email = 'other_one@example.test';
    const { body } = await accept();
    expect(body.error).toContain('other_one@example.test');
    expect(body.message).not.toMatch(/[_{}]|error|null/i);
    expect(body.message).toMatch(/[א-ת]/);
    expect(body.message.length).toBeLessThanOrEqual(200);
  });

  it.each([OWN, OTHER])('%s confirmed: that one is on the account, on the card and on the mail', async (email) => {
    row().email = OTHER;
    const r = await accept({ confirmedEmail: ` ${email.toUpperCase()} ` });
    expect(r.status).toBe(200);
    expect(r.body.signInEmailChanged).toBe(email === OWN ? true : undefined); // only when the account's own was replaced
    expect(JSON.stringify(r.body)).not.toContain('@');
    expect(row()).toMatchObject({ email, approved: true });
    expect(card().email).toBe(email);
    expect(card().accepted_at).toBeTruthy();
    expect(installMails()).toEqual([email]);
  });

  it('capitals and spaces are not another address; one address, or an account opened through Strava, asks nothing', async () => {
    for (const [cardEmail, email] of [[' Own@Example.test ', OWN], [null, OTHER], [OWN, 'strava_1@strava.madregot.local']]) {
      Object.assign(card(), { email: cardEmail, accepted_at: null }); Object.assign(row(), { email, approved: false, status: 'invited' });
      const r = await accept();
      expect(r.status).toBe(200);
      expect(r.body).not.toHaveProperty('signInEmailChanged');
      expect(row()).toMatchObject({ email, approved: true });
    }
  });

  it('the account\'s address changes while it is accepted: nobody is let in', async () => {
    justBefore(rowWrite('approved', true), async () => { row().email = OTHER; });
    expect((await accept()).body).toMatchObject({ code: 'email_mismatch', accountEmail: OTHER });
    notIn();
  });

  it.each(['returns an error', 'throws'])('the account write %s: 500, the claim is handed back, no mail, and a later accept goes through', async (how) => {
    if (how === 'throws') justBefore(rowWrite('approved', true), async () => { throw new Error('down'); });
    else fail = (q) => (rowWrite('approved', true)(q) ? { code: 'XX000', message: 'boom' } : null);
    expect((await accept()).status).toBe(500);
    notIn();
    fail = null;
    expect((await accept()).status).toBe(200);
    expect(installMails()).toEqual([OWN]);
  });

  it('the two addresses are answered only to whoever may accept', async () => {
    row().email = OTHER;
    const { PATCH } = await import('@/app/api/academy/candidates/route');
    const patch = async (more: object) => { const r = await PATCH(new Request('https://x.test/c', { method: 'PATCH', body: JSON.stringify({ id: CARD, action: 'accept', coachIds: [COACH], ...more }) })); return { status: r.status, text: await r.text() }; };
    expect((await patch({})).status).toBe(409);
    mayAccept.yes = false;
    for (const more of [{}, { preview: true }, { confirmedEmail: OWN }]) {
      const r = await patch(more);
      expect(r.status).toBe(403);
      expect(r.text).not.toContain('@');
    }
    mayAccept.yes = true;
    notIn();
  });

  it('confirmed, and no longer one of the two; another account has it; it carries staff powers: refused, nothing written', async () => {
    expect((await accept({ confirmedEmail: OTHER })).body.code).toBe('email_changed');
    row().email = OTHER;
    db.tables.athletes.push({ ...row(), id: uid(), email: OWN });
    expect(await accept({ confirmedEmail: OWN })).toMatchObject({ status: 409, body: { code: 'email_in_use' } });
    db.tables.athletes.pop();
    db.tables.coaches.push({ id: uid(), email: OWN });
    expect((await accept({ confirmedEmail: OWN })).body.error).toBe('email-not-allowed');
    expect(row().email).toBe(OTHER);
    notIn();
    expect(letThrough).toEqual([]);
    db.tables.coaches.length = 0;
    await accept({ confirmedEmail: OWN });
    expect(letThrough).toEqual([{ email: OWN, approved: true }]);
  });
});

describe('staff hear of another address', () => {
  it('the second send, within the ten minutes, has another address: one more staff mail with the line, once; nothing else goes twice', async () => {
    card().source = 'new';
    await send(OWN);
    expect(staffMails()).toEqual([{ kind: 'notifyAdminNewAcademyRegistration', email: OWN, cardEmail: undefined }]);
    await send(OTHER); await send(OTHER); await send('third@example.test');
    expect(staffMails().slice(1)).toEqual([{ kind: 'notifyAdminNewAcademyRegistration', email: OTHER, cardEmail: OWN }]);
    expect(sent('notifyAcademyFormReceived')).toHaveLength(1);
    expect(pushes).toHaveBeenCalledTimes(1);
    expect((await accept()).status).toBe(409);
  });

  it('the note that staff were told cannot be written: the ordinary mails still go', async () => {
    before = (q) => { if (q.table === 'academy_candidate_events' && q.op === 'insert') throw new Error('down'); return null; };
    expect((await send(OTHER)).body).toEqual({ success: true, letIn: false });
    expect(staffMails()).toEqual([{ kind: 'notifyAdminNewAcademyRegistration', email: OTHER, cardEmail: OWN }]);
    expect(sent('notifyAcademyFormReceived')).toHaveLength(1);
  });

  it('the first mail had the line: no extra one; two more at once: at most one extra', async () => {
    await send(OTHER); await send(OTHER);
    expect(staffMails()).toHaveLength(1);
    // The first one told staff of the card's own address only.
    mails.length = 0; db.tables.academy_candidate_events.length = 0;
    await Promise.all([send(OTHER), send(OTHER)]);
    expect(staffMails()).toHaveLength(1);
  });
});

describe('accepted already, and the form comes with another address', () => {
  const asks = () => db.tables.academy_candidate_events.filter((e) => e.stage === 'asked_address').map((e) => e.note);
  const again = async (email: string, over: object = {}) => (await (await POST(new Request('https://x.test/f', { method: 'POST', headers: { 'x-forwarded-for': uid() },
    body: JSON.stringify({ name: 'Dana Gal', email, phone: '0500000000', inviteToken: LINK, intake: { goal: 'half' }, ...over }) }))).json());

  it.each(['not signed in yet', 'signed in'])('%s: the answer says so, the card keeps it, nobody is told and no address changes', async (when) => {
    await send(OWN);
    if (when === 'signed in') row().last_seen_at = new Date().toISOString();
    mails.length = 0; pushes.mockClear();
    expect(await again(OTHER)).toMatchObject({ success: true, alreadyIn: true, addressKept: true });
    expect(await again('third@example.test')).toMatchObject({ addressKept: true });
    expect(asks()).toEqual(['third@example.test']);
    expect([row().email, card().email]).toEqual([OWN, OWN]);
    expect([mails, pushes.mock.calls]).toEqual([[], []]);
    expect(await again(` ${OWN.toUpperCase()} `)).not.toHaveProperty('addressKept');
  });

  it("without the card's link nothing is said and nothing is kept, whatever name and phone are typed", async () => {
    await send(OWN);
    for (const inviteToken of [undefined, 'd'.repeat(32)]) {
      expect(await again(OWN, { inviteToken })).toEqual({ success: true });
      expect(await again(`x${uid()}@example.test`, { inviteToken })).toEqual({ success: true });
    }
    expect(asks()).toEqual([]);
    expect(row().email).toBe(OWN);
  });

  it('the same answer when somebody else has that address, when it is no address, and when it could not be kept', async () => {
    await send(OWN);
    const free = await again(OTHER);
    expect(await again('coach@example.test')).toEqual(free);
    expect(await again('not an address')).toEqual(free);
    expect(asks()).toEqual(['coach@example.test']);
    fail = (q) => (q.table === 'academy_candidate_events' ? { code: '57014', message: 'timeout' } : null);
    expect(await again(OTHER)).toEqual(free);
  });
});
