import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TWIN_ASIDE_REASON } from '@/lib/admin/leads';
import { findTwins, mayTake, pairKey, type TwinForm, type TwinLead } from '@/lib/admin/signup-twins';
import { accountsSetAsTwin, statusOfKept } from '@/lib/admin/signup-twins-server';
import { COACH_ID } from '@/lib/constants';
import { clearYouthCache } from '@/lib/youth/world';
import { createMemoryDb, uid } from './helpers/memory-db';
import { ROLES } from './helpers/roleGateMatrix';

/** `native_mgmt_signup_twins` (off): the mark "maybe the same person", two sign-ups side by side, joining them and the way back. Made-up people. */
const [CLUB, TYPO, ACAD, ACC, STRAVA, SACC, MEMBER, YOUNG, YREQ, P2, P3] = Array.from({ length: 11 }, () => uid());
const h = vi.hoisted(() => ({ user: null as unknown, on: true }));
vi.mock('@/lib/auth-session', async (o) => ({ ...(await o<object>()), requireSession: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/features/server', async (o) => ({
  ...(await o<object>()),
  isFeatureEnabled: async (key: string) => key === 'native_inquiries_card' || (key === 'native_mgmt_signup_twins' && h.on),
}));
vi.mock('@/lib/maintenance', async (o) => ({ ...(await o<object>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
let db: ReturnType<typeof createMemoryDb>;
let fails: { table: string; op: string; code: string; nth?: number } | null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const leads = await import('@/app/api/admin/leads/route');
const route = await import('@/app/api/admin/signup-twins/route');

const s = (id: string) => `signup:${id}`; const a = (id: string) => `academy:${id}`;
const T = 'signup_twins';
function build(withTable = true) {
  const at = new Date(Date.now() - 2 * 86_400_000).toISOString();
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'approved', 'last_seen_at', 'garmin_auth', 'strava_auth', 'is_youth', 'is_test_account', 'is_academy', 'academy_coach_id', 'academy_intake', 'academy_track', 'group_id', 'status', 'onboarding_status', 'created_at'],
      signup_requests: ['id', 'email', 'status', 'source', 'created_at', 'athlete_id', 'full_name', 'phone', 'channel', 'decision_note', 'decided_by_id', 'notify_email', 'intake', 'group_id'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'goal', 'source', 'athlete_id', 'archived_at', 'archived_reason', 'created_at', 'updated_at', 'invited_at', 'accepted_at', 'intake'],
      academy_candidate_events: ['id', 'candidate_id', 'stage', 'occurred_at'],
      groups: ['id', 'name', 'coach_id'],
      push_subscriptions: ['id', 'athlete_id', 'endpoint', 'p256dh', 'auth'],
      email_log: ['id', 'template', 'subject', 'status', 'recipients', 'athlete_id', 'signup_request_id', 'candidate_id', 'created_at'],
      onboarding_events: ['id', 'athlete_id', 'signup_request_id', 'step', 'meta', 'created_at'],
      ...(withTable ? { [T]: ['id', 'kept_ref', 'other_ref', 'verdict', 'swapped', 'decided_by', 'decided_at', 'undone_at'] } : {}),
    },
    defaults: { [T]: () => ({ id: uid(), decided_at: new Date().toISOString(), undone_at: null }) },
    fail: (q) => {
      if (!fails || q.table !== fails.table || q.op !== fails.op) return null;
      if (fails.nth && --fails.nth > 0) return null;
      const code = fails.code; fails = fails.nth === undefined ? fails : null;
      return { code, message: 'x' };
    },
  });
  db.tables.feature_enablements.push({ feature: 'inquiries_access', scope_type: 'athlete', scope_id: ROLES.runner.athleteId, enabled: true });
  db.tables.groups.push({ id: P2, name: 'Group B - SUB 2:35', coach_id: COACH_ID }, { id: P3, name: 'Group C - SUB 2:45', coach_id: COACH_ID });
  const acc = { coach_id: COACH_ID, is_youth: false, status: 'invited', approved: false, last_seen_at: null, created_at: at };
  db.tables.athletes.push(
    { ...acc, id: ACC, name: 'Lior Example', email: 'lior.ex@example.com', is_academy: true, onboarding_status: 'academy_pending' },
    { ...acc, id: SACC, name: 'Dana Strava', email: 'strava_77@strava.madregot.local', onboarding_status: null },
    { ...acc, id: MEMBER, name: 'Gal Member', email: 'gal@example.com', phone: '+972 50 777 7777', approved: true, status: 'active', onboarding_status: null },
    { ...acc, id: YOUNG, name: 'Noga Young', email: 'noga@example.com', phone: '0501112222', approved: true, status: 'active', is_youth: true },
  );
  const req = { source: 'public-form', status: 'pending', created_at: at, athlete_id: null, notify_email: null };
  db.tables.signup_requests.push(
    { ...req, id: CLUB, full_name: 'Lior Example', email: 'lior@example.com', phone: '050-111-2222', group_id: P2, intake: { noRace: true } },
    { ...req, id: TYPO, full_name: 'ליאור אקסמפל', email: 'liro@example.com', phone: null, group_id: P3 },
    { ...req, id: STRAVA, full_name: 'Dana Strava', email: 'strava_77@strava.madregot.local', athlete_id: SACC, notify_email: 'dana@example.com' },
  );
  db.tables.academy_candidates.push({ id: ACAD, name: 'Lior Example', email: 'lior.ex@example.com', phone: '+972-50-1112222', source: 'form', athlete_id: ACC, archived_at: null, archived_reason: null, accepted_at: null, created_at: at, intake: {} });
}
beforeEach(() => {
  clearYouthCache(); vi.spyOn(console, 'error').mockImplementation(() => {});
  process.env.ENCRYPTION_KEY = 'k'.repeat(40);
  h.on = true; fails = null; h.user = { ...ROLES.admin, canApprove: true };
  build();
});
type Card = { twins?: Array<{ ref: string | null; reasons: string[]; kind: string; otherName: boolean; athleteId: string | null }>; joined?: Array<{ id: string; ref: string; undoUntil: string | null }> };
const list = async () => (await (await leads.GET(new Request('http://x/api/admin/leads?card=1'))).json()) as { leads: Array<{ ref: string; refs: string[]; card: Card }>; notRead: string[] };
const cardOf = async (ref: string) => (await list()).leads.find((l) => l.ref === ref)?.card;
const send = async (fn: (r: Request) => Promise<Response>, method: string, body: object) => { const r = await fn(new Request('http://x/api/admin/signup-twins', { method, body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
const see = async (x: string, y: string) => { const r = await route.GET(new Request(`http://x/api/admin/signup-twins?a=${x}&b=${y}`)); return { status: r.status, body: await r.json() }; };
const join = async (keep: string, other: string, take: string[] = []) => send(route.POST, 'POST', { keep, other, verdict: 'merged', take, mark: (await see(keep, other)).body.mark });
const row = (table: string, id: string) => db.tables[table].find((r) => r.id === id)!;
const forms = () => JSON.stringify([db.tables.signup_requests, db.tables.academy_candidates.map(({ updated_at: _, ...r }) => r), db.tables.athletes]);

describe('the mark', () => {
  it('the same phone however it is written, the same name in Hebrew, and both sides are marked', async () => {
    const club = (await cardOf(s(CLUB)))!.twins!;
    expect(club.find((t) => t.ref === a(ACAD))).toMatchObject({ kind: 'signup', reasons: ['phone', 'name'], otherName: false });
    expect(club.find((t) => t.ref === s(TYPO))?.reasons).toContain('mail');
    expect((await cardOf(a(ACAD)))!.twins!.map((t) => t.ref)).toContain(s(CLUB));
    expect(JSON.stringify(club)).not.toMatch(/example\.com|1112222|111-2222/);
  });
  it('somebody under 21 is never named, not even to an admin', async () => {
    db.tables.signup_requests.push({ id: YREQ, full_name: 'Noga Young', email: 'noga@example.com', phone: '0501112222', status: 'pending', source: 'public-form', created_at: '2026-12-31T10:00:00Z', athlete_id: YOUNG });
    expect((await cardOf(s(CLUB)))!.twins!.some((t) => t.athleteId === YOUNG || t.ref === s(YREQ))).toBe(false);
    expect((await cardOf(s(YREQ)))).not.toHaveProperty('twins');
    expect((await see(s(CLUB), s(YREQ))).status).toBe(404);
  });
  it('a member who is in already, by phone', async () => {
    row('signup_requests', TYPO).phone = '0507777777';
    expect((await cardOf(s(TYPO)))!.twins!.find((t) => t.kind === 'member')).toMatchObject({ athleteId: MEMBER, ref: null, reasons: ['phone'], otherName: true });
  });
  it('off, or for whoever does not approve: nothing', async () => {
    h.on = false;
    expect(await cardOf(s(CLUB))).not.toHaveProperty('twins');
    expect((await see(s(CLUB), a(ACAD))).status).toBe(404);
    h.on = true; h.user = ROLES.academyManager;
    expect(await cardOf(a(ACAD))).not.toHaveProperty('twins');
    for (const u of [ROLES.academyManager, ROLES.coach, { ...ROLES.admin, canApprove: true, viewingAsBy: 'x', viewingAsById: ROLES.runner.athleteId }]) { h.user = u; expect((await see(s(CLUB), a(ACAD))).status).toBe(403); }
  });
  it('the decisions were not read: said, not shown as nobody', async () => {
    fails = { table: T, op: 'select', code: '57014' };
    expect((await list()).notRead).toContain('twins');
  });
  const lead = (ref: string, name: string, phone: string | null, mail: string): TwinLead => ({ ref, refs: [ref], track: 'club', tracks: ['club'], stage: 'pending', name, phone, athleteId: null, athleteIds: [], emails: [mail], since: '' });
  const find = (...leadsIn: TwinLead[]) => findTwins({ leads: leadsIn, members: [], approved: new Set(), left: new Map(), different: new Set() }).get('a');
  it('a family is said as another name; mails that are alike with different names, or a first name alone, are nobody', () => {
    expect(find(lead('a', 'Dan Cohen', '0501234567', 'x@e.com'), lead('b', 'Yael Cohen', '972501234567', 'y@e.com'))?.[0]).toMatchObject({ reasons: ['phone'], otherName: true });
    expect(find(lead('a', 'Dan Levi', null, 'run1@e.com'), lead('b', 'Tal Peretz', null, 'run2@e.com'))).toBeUndefined();
    expect(find(lead('a', 'David', null, 'x@e.com'), lead('b', 'David', null, 'yy@e.com'))).toBeUndefined();
    expect(find(lead('a', 'Dan Levi', '050', 'x@e.com'), lead('b', 'Tal Peretz', '050', 'yy@e.com'))).toBeUndefined();
  });
});

describe('joining two sign-ups', () => {
  it('club and academy: the other is set aside, the details that were chosen change places, nothing is deleted, and back', async () => {
    const before = forms();
    const view = (await see(a(ACAD), s(CLUB))).body;
    expect(view).toMatchObject({ a: { track: 'academy', from: 'form' }, b: { track: 'club', email: 'lior@example.com', phone: '050-111-2222', pack: { id: P2 } }, blocked: null, decision: null });
    expect(view.keep).toEqual({ [a(ACAD)]: ['email', 'phone'], [s(CLUB)]: ['phone'] });
    const done = await join(a(ACAD), s(CLUB), ['email']);
    expect(done).toMatchObject({ status: 200, body: { ok: true, ref: a(ACAD) } });
    expect(row('signup_requests', CLUB)).toMatchObject({ status: 'moved', email: 'lior.ex@example.com' });
    expect([row('academy_candidates', ACAD).email, row('athletes', ACC).email, row('athletes', ACC).approved]).toEqual(['lior@example.com', 'lior@example.com', false]);
    expect(JSON.stringify(db.tables[T])).not.toMatch(/example\.com|Lior|1112222/);
    const card = (await cardOf(a(ACAD)))!;
    expect(card.joined).toEqual([expect.objectContaining({ id: done.body.id, ref: s(CLUB), undoUntil: expect.any(String) })]);
    expect((await see(a(ACAD), s(CLUB))).body).toMatchObject({ b: { state: 'aside' }, decision: { id: done.body.id, verdict: 'merged', keptRef: a(ACAD) }, keep: {} });
    expect(await statusOfKept(db.client as never, CLUB)).toBe('pending');
    row('academy_candidates', ACAD).accepted_at = '2027-01-02T10:00:00Z';
    expect(await statusOfKept(db.client as never, CLUB)).toBe('approved');
    expect((await send(route.DELETE, 'DELETE', { id: done.body.id })).body.code).toBe('decided');
    row('academy_candidates', ACAD).accepted_at = null;
    expect((await send(route.DELETE, 'DELETE', { id: done.body.id })).status).toBe(200);
    expect(forms()).toBe(before);
    expect((await cardOf(s(CLUB)))!.twins).toBeTruthy();
    expect(db.log.some((q) => q.op === 'delete' || ['email_log', 'push_subscriptions'].includes(q.table) && q.op !== 'select')).toBe(false);
  });
  it('the academy card is set aside: it and the account its form opened are on no waiting list', async () => {
    expect((await join(s(CLUB), a(ACAD))).status).toBe(200);
    expect(row('academy_candidates', ACAD).archived_reason).toBe(TWIN_ASIDE_REASON);
    expect([...await accountsSetAsTwin(db.client as never)]).toEqual([ACC]);
    expect((await list()).leads.some((l) => l.refs.includes(a(ACAD)))).toBe(false);
  });
  it('two club forms with a slip in the mail: the pack can be taken too', async () => {
    expect((await join(s(CLUB), s(TYPO), ['pack', 'email'])).status).toBe(200);
    expect(row('signup_requests', CLUB)).toMatchObject({ status: 'pending', email: 'liro@example.com', group_id: P3 });
    expect(row('signup_requests', TYPO)).toMatchObject({ status: 'moved', email: 'lior@example.com', group_id: P2 });
  });
  it('a Strava sign-in: marked by the address they left, and it is always the one that stays', async () => {
    Object.assign(row('signup_requests', TYPO), { full_name: 'D S', email: 'dana@example.com', phone: '0503334444' });
    expect((await cardOf(s(STRAVA)))!.twins).toEqual([expect.objectContaining({ ref: s(TYPO), reasons: ['left_mail'] })]);
    const view = (await see(s(STRAVA), s(TYPO))).body;
    expect(view).toMatchObject({ a: { from: 'strava', email: null, leftEmail: 'dana@example.com' }, keep: { [s(STRAVA)]: ['phone', 'pack'] } });
    expect((await join(s(TYPO), s(STRAVA))).body.code).toBe('by_hand');
    expect((await join(s(STRAVA), s(TYPO), ['phone'])).status).toBe(200);
    expect(row('signup_requests', STRAVA).phone).toBe('0503334444');
  });
  it('what was on the screen is what is joined: a detail that changed since is a 409, and nothing moved', async () => {
    const mark = (await see(s(CLUB), s(TYPO))).body.mark;
    row('signup_requests', TYPO).email = 'other@example.com';
    const before = forms();
    expect((await send(route.POST, 'POST', { keep: s(CLUB), other: s(TYPO), verdict: 'merged', take: [], mark })).body.code).toBe('changed');
    expect((await send(route.POST, 'POST', { keep: s(CLUB), other: s(TYPO), verdict: 'merged', take: ['role'], mark })).status).toBe(400);
    expect(forms()).toBe(before);
  });
  it('a step that fails takes back the ones before it', async () => {
    for (const nth of [1, 2, 3]) {
      build(); const before = forms();
      const mark = (await see(s(CLUB), s(TYPO))).body.mark;
      fails = { table: 'signup_requests', op: 'update', code: '57014', nth };
      expect((await send(route.POST, 'POST', { keep: s(CLUB), other: s(TYPO), verdict: 'merged', take: ['email'], mark })).status).toBe(500);
      expect(forms()).toBe(before);
      expect(db.tables[T].every((d) => d.undone_at)).toBe(true);
    }
  });
  it('before the SQL: marks are shown, a decision is a 503, and nothing changed', async () => {
    build(false); const before = forms();
    expect((await cardOf(s(CLUB)))!.twins).toBeTruthy();
    expect(await join(s(CLUB), a(ACAD))).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    expect(forms()).toBe(before);
  });
  it('an approver who does not run the academy joins club forms alone', async () => {
    h.user = ROLES.approver;
    expect((await see(s(CLUB), a(ACAD))).body).toMatchObject({ keep: {}, blocked: 'academy_manager' });
    expect((await join(s(CLUB), a(ACAD))).status).toBe(403);
    expect((await join(s(CLUB), s(TYPO))).status).toBe(200);
  });
  it('whoever is in is not joined here', async () => {
    row('athletes', SACC).approved = true;
    expect((await join(s(STRAVA), s(TYPO))).body.code).toBe('by_hand');
  });
  it('no way back after 30 days', async () => {
    const { body } = await join(s(CLUB), s(TYPO));
    db.tables[T][0].decided_at = new Date(Date.now() - 31 * 86_400_000).toISOString();
    expect((await send(route.DELETE, 'DELETE', { id: body.id })).body.code).toBe('too_late');
    expect((await cardOf(s(CLUB)))!.joined![0].undoUntil).toBeNull();
  });
});

it('"not the same person": the mark goes away for that pair alone, and comes back', async () => {
  const r = await send(route.POST, 'POST', { keep: s(CLUB), other: a(ACAD), verdict: 'different' });
  expect(r.status).toBe(200);
  expect((await cardOf(s(CLUB)))!.twins!.map((t) => t.ref)).toEqual([s(TYPO)]);
  await send(route.DELETE, 'DELETE', { id: r.body.id });
  expect((await cardOf(s(CLUB)))!.twins!.map((t) => t.ref)).toContain(a(ACAD));
  expect(pairKey('b', 'a')).toBe(pairKey('a', 'b'));
});

it('an address is not taken from a form whose account still holds it', () => {
  const f = (o: Partial<TwinForm>): TwinForm => ({ ref: 'signup:x', source: 'signup', name: 'A', email: 'a@e.com', phone: null, groupId: null, account: null, state: 'waiting', ...o });
  expect(mayTake(f({}), f({ source: 'academy', email: 'b@e.com', account: { id: 'x', kind: 'academy' } }))).toEqual([]);
  expect(mayTake(f({}), f({ email: 'b@e.com' }))).toEqual(['email']);
});
