import { beforeEach, describe, expect, it, vi } from 'vitest';
import { blockOf, follows, mailChoice, whoStays, type JoinAccount } from '@/lib/admin/account-join';
import { COACH_ID } from '@/lib/constants';
import { hashOfEmail } from '@/lib/join-flow/tokens';
import { clearYouthCache } from '@/lib/youth/world';
import { createMemoryDb, uid } from './helpers/memory-db';
import { ROLES } from './helpers/roleGateMatrix';

/** `native_mgmt_account_join` (off): a second account, or a form, of somebody who is in. The writing itself is SQL (supabase/drafts/account_joins). Made-up people. */
const [OLD, NEW, FORM, REQ, OTHER, P2] = Array.from({ length: 6 }, () => uid());
const h = vi.hoisted(() => ({ user: null as unknown, on: true, chat: [] as string[] }));
vi.mock('@/lib/auth-session', async (o) => ({ ...(await o<object>()), requireSession: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/features/server', async (o) => ({
  ...(await o<object>()),
  isFeatureEnabled: async (key: string) => ['native_inquiries_card', 'native_mgmt_signup_twins'].includes(key) || (key === 'native_mgmt_account_join' && h.on),
}));
vi.mock('@/lib/maintenance', async (o) => ({ ...(await o<object>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
vi.mock('@/lib/stream/end-chat', async (o) => ({ ...(await o<object>()), endChatSession: async (id: string) => { h.chat.push(id); } }));
let db: ReturnType<typeof createMemoryDb>;
let calls: Array<{ fn: string; args: Record<string, unknown> }>;
let answer: { data: unknown; error: unknown };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => Object.assign(db.client, { rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return answer; } }) }));
const route = await import('@/app/api/admin/account-join/route');
const leads = await import('@/app/api/admin/leads/route');

const row = (t: string, id: string) => db.tables[t].find((r) => r.id === id)!;
beforeEach(() => {
  clearYouthCache(); vi.spyOn(console, 'error').mockImplementation(() => {});
  process.env.ENCRYPTION_KEY = 'k'.repeat(40);
  Object.assign(h, { on: true, chat: [], user: { ...ROLES.admin, canApprove: true } });
  calls = []; answer = { data: { id: uid(), runs: 1 }, error: null };
  const at = '2026-12-30T10:00:00Z';
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'], app_settings: ['key', 'value'],
      athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'approved', 'last_seen_at', 'garmin_auth', 'strava_auth', 'strava_athlete_id', 'apple_sub', 'is_youth', 'is_test_account', 'is_academy', 'academy_coach_id', 'academy_intake', 'academy_track', 'group_id', 'status', 'onboarding_status', 'created_at', 'role', 'extra_roles', 'is_super_user', 'is_approver', 'is_story_editor'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'strava_activity_id'], pack_leaders: ['id', 'athlete_id', 'group_id'],
      signup_requests: ['id', 'email', 'status', 'source', 'created_at', 'athlete_id', 'full_name', 'phone', 'channel', 'decision_note', 'decided_by_id', 'notify_email', 'intake', 'group_id'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'goal', 'source', 'athlete_id', 'archived_at', 'archived_reason', 'created_at', 'updated_at', 'invited_at', 'accepted_at', 'intake'],
      academy_candidate_events: ['id', 'candidate_id', 'stage', 'occurred_at'], groups: ['id', 'name', 'coach_id'],
      push_subscriptions: ['id', 'athlete_id', 'endpoint', 'p256dh', 'auth'],
      email_log: ['id', 'template', 'subject', 'status', 'recipients', 'athlete_id', 'signup_request_id', 'candidate_id', 'created_at'],
      onboarding_events: ['id', 'athlete_id', 'signup_request_id', 'step', 'meta', 'created_at'],
      account_joins: ['id', 'kept_id', 'other_id', 'request_id', 'verdict', 'decided_by', 'decided_at', 'undone_at', 'undone_by'],
    },
    defaults: { account_joins: () => ({ id: uid(), decided_at: new Date().toISOString(), undone_at: null }) },
  });
  const acc = { coach_id: COACH_ID, is_youth: false, is_test_account: false, role: 'runner', extra_roles: [], is_super_user: false, is_approver: false, is_academy: false, approved: true, status: 'active', garmin_auth: null, strava_auth: null, strava_athlete_id: null, apple_sub: null };
  db.tables.feature_enablements.push({ feature: 'inquiries_access', scope_type: 'athlete', scope_id: ROLES.runner.athleteId, enabled: true });
  db.tables.groups.push({ id: P2, name: 'Group B - SUB 2:35', coach_id: COACH_ID });
  db.tables.athletes.push(
    { ...acc, id: OLD, name: 'Ido Example', email: 'strava_9@strava.madregot.local', strava_auth: 'x', strava_athlete_id: 9, group_id: P2, created_at: '2025-03-01T10:00:00Z', last_seen_at: at },
    { ...acc, id: NEW, name: 'עידו אקסמפל', email: 'ido@example.com', phone: '0501112222', approved: false, status: 'invited', created_at: at, last_seen_at: at },
    { ...acc, id: OTHER, name: 'Tal Member', email: 'tal@example.com', phone: '0507777777', created_at: at, last_seen_at: at },
  );
  const run = (athlete_id: string, start_time: string) => ({ id: uid(), athlete_id, start_time, strava_activity_id: null });
  db.tables.athlete_activities.push(run(OLD, '2026-12-01T06:00:00Z'), run(OLD, '2026-12-02T06:00:00Z'), run(NEW, '2026-12-02T06:03:00Z'));
  const req = { source: 'public-form', status: 'pending', created_at: at, notify_email: null, intake: null, group_id: null };
  db.tables.signup_requests.push(
    { ...req, id: REQ, full_name: 'עידו אקסמפל', email: 'ido@example.com', phone: '0501112222', athlete_id: NEW },
    { ...req, id: FORM, full_name: 'Tal Member', email: 'tal.new@example.com', phone: '0507777777', athlete_id: null },
  );
});
const see = async (ref: string, member: string) => { const r = await route.GET(new Request(`http://x/a?ref=signup:${ref}&member=${member}`)); return { status: r.status, body: await r.json() }; };
const send = async (fn: (r: Request) => Promise<Response>, method: string, body: object) => { const r = await fn(new Request('http://x/a', { method, body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
const join = async (ref: string, member: string, mail = 'kept', mark?: string) => send(route.POST, 'POST', { ref: `signup:${ref}`, member, verdict: 'joined', mail, mark: mark ?? (await see(ref, member)).body.mark });

describe('the two side by side', () => {
  it('the account with the history stays, and the proven address may come along', async () => {
    const { status, body } = await see(REQ, OLD);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      kept: { athleteId: OLD, runs: 2, connections: ['strava'] }, other: { kind: 'account', athleteId: NEW, runs: 1 }, stays: { pack: { id: P2 }, role: 'runner' },
      runs: { moves: 0, inBoth: 1 }, mail: { kept: null, other: 'ido@example.com', may: true, start: 'other' }, follows: ['phone'], blocked: null,
    });
    expect(JSON.stringify(body)).not.toMatch(/0501112222|strava\.madregot/);
  });
  it('a form alone: its address only when a code was typed for it', async () => {
    expect((await see(FORM, OTHER)).body).toMatchObject({ kept: { athleteId: OTHER }, other: { kind: 'form', athleteId: null }, mail: { may: false, unproven: true, start: 'kept' } });
    expect((await join(FORM, OTHER, 'other')).status).toBe(400);
    row('signup_requests', FORM).intake = { joiner: { birthDate: null, guardianPhone: null, proven: hashOfEmail('tal.new@example.com') } };
    expect((await see(FORM, OTHER)).body.mail).toMatchObject({ may: true, unproven: false, start: 'kept' });
  });
  it('only an admin who approves, never while viewing as somebody, and only when it is on', async () => {
    for (const u of [{ ...ROLES.coach, canApprove: true }, ROLES.academyManager, ROLES.runner, { ...ROLES.admin, canApprove: true, viewingAsBy: 'x', viewingAsById: uid() }]) { h.user = u; expect((await see(REQ, OLD)).status).toBe(403); }
    h.user = { ...ROLES.admin, canApprove: true }; h.on = false;
    expect((await see(REQ, OLD)).status).toBe(404);
    expect((await join(REQ, OLD, 'kept', 'x')).status).toBe(404);
    expect(calls).toEqual([]);
  });
  it('somebody under 21, or a test account, is not found', async () => {
    row('athletes', OLD).is_youth = true;
    expect((await see(REQ, OLD)).status).toBe(404);
    Object.assign(row('athletes', OLD), { is_youth: false, is_test_account: true }); clearYouthCache();
    expect((await see(REQ, OLD)).status).toBe(404);
  });
});

describe('joining', () => {
  it('asks the database once, with what was on the screen, and sends nothing', async () => {
    const { mark } = (await see(REQ, OLD)).body;
    expect(await join(REQ, OLD, 'other', mark)).toMatchObject({ status: 200, body: { ok: true, athleteId: OLD, runs: 1 } });
    expect(calls).toEqual([{ fn: 'join_accounts', args: { p_kept: OLD, p_other: NEW, p_request: null, p_swapped: ['email', 'phone'], p_by: ROLES.admin.athleteId ?? null } }]);
    expect(h.chat).toEqual([NEW]);
    expect(db.tables.email_log).toEqual([]);
  });
  it('something changed since the screen: nothing is asked', async () => {
    const { mark } = (await see(REQ, OLD)).body;
    row('athletes', NEW).email = 'else@example.com';
    expect(await join(REQ, OLD, 'other', mark)).toMatchObject({ status: 409, body: { code: 'changed' } });
    expect(calls).toEqual([]);
  });
  it('an account with any right never goes to sleep, and neither does one with its own Garmin beside another', async () => {
    db.tables.pack_leaders.push({ id: uid(), athlete_id: NEW, group_id: P2 });
    expect(await join(REQ, OLD)).toMatchObject({ status: 409, body: { code: 'by_hand', why: 'rights' } });
    db.tables.pack_leaders.length = 0;
    for (const id of [OLD, NEW]) row('athletes', id).garmin_auth = 'x';
    expect(await join(REQ, OLD)).toMatchObject({ status: 409, body: { why: 'two_connections' } });
    expect(calls).toEqual([]);
  });
  it('the SQL was not run, or the database said no', async () => {
    answer = { data: null, error: { code: 'PGRST202', message: 'x' } };
    expect(await join(REQ, OLD)).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    answer = { data: null, error: { code: '23505', message: 'x' } };
    expect(await join(REQ, OLD)).toMatchObject({ status: 409, body: { code: 'by_hand' } });
    answer = { data: { refused: 'changed' }, error: null };
    expect(await join(REQ, OLD)).toMatchObject({ status: 409, body: { code: 'changed' } });
    expect(h.chat).toEqual([]);
  });
  it('the way back, and what stops it', async () => {
    const j = { id: uid(), kept_id: OLD, other_id: NEW, request_id: null, verdict: 'joined', decided_at: new Date().toISOString(), undone_at: null };
    db.tables.account_joins.push(j);
    for (const [data, status] of [[{ ok: true }, 200], [{ refused: 'too_late' }, 409], [{ refused: 'changed' }, 409], [{ refused: 'not_found' }, 404]] as const) { answer = { data, error: null }; expect((await send(route.DELETE, 'DELETE', { id: j.id })).status).toBe(status); }
    expect((await send(route.DELETE, 'DELETE', { id: uid() })).status).toBe(404);
  });
});

describe('the mark on the list', () => {
  const list = async () => (await (await leads.GET(new Request('http://x/api/admin/leads?card=1'))).json()) as { may: object; leads: Array<{ refs: string[]; athleteIds?: string[]; card: { twins?: Array<{ kind: string; athleteId: string }>; joinedAccounts?: object[] } }> };
  const card = async (ref: string) => (await list()).leads.find((l) => l.refs.includes(`signup:${ref}`))?.card;
  it('also on somebody who was let in, and only when this is on', async () => {
    Object.assign(row('athletes', NEW), { approved: true, status: 'active' }); row('signup_requests', REQ).status = 'approved';
    expect((await card(REQ))?.twins).toMatchObject([{ kind: 'member', athleteId: OLD }]);
    expect((await list()).may).toMatchObject({ accountJoin: true });
    h.on = false;
    expect(await card(REQ)).not.toHaveProperty('twins');
    expect((await list()).may).not.toHaveProperty('accountJoin');
  });
  it('"not the same person" takes it away', async () => {
    expect((await card(REQ))?.twins?.some((t) => t.athleteId === OLD)).toBe(true);
    expect((await send(route.POST, 'POST', { ref: `signup:${REQ}`, member: OLD, verdict: 'different' })).status).toBe(200);
    expect((await card(REQ))?.twins?.some((t) => t.athleteId === OLD) ?? false).toBe(false);
    expect((await send(route.POST, 'POST', { ref: `signup:${FORM}`, member: OTHER, verdict: 'different' })).status).toBe(200);
    expect((await card(FORM))?.twins).toBeUndefined();
  });
  it('after it: on the card of the one that stayed, and the one that sleeps is nobody\'s match', async () => {
    db.tables.account_joins.push({ id: uid(), kept_id: OLD, other_id: NEW, request_id: null, verdict: 'joined', decided_at: new Date().toISOString(), undone_at: null });
    Object.assign(row('athletes', NEW), { approved: true, status: 'removed' }); Object.assign(row('signup_requests', REQ), { status: 'member', athlete_id: OLD });
    const c = await card(REQ);
    expect(c?.joinedAccounts).toMatchObject([{ kind: 'account', undoUntil: expect.any(String) }]);
    expect(c).not.toHaveProperty('twins');
  });
});

describe('the rules', () => {
  const a = (x: Partial<JoinAccount>): JoinAccount => ({ id: 'a', name: 'A', email: null, phone: null, status: 'active', approved: true, role: 'runner', extraRoles: [], superUser: false, approver: false, packLeader: false, isAcademy: false, garmin: false, strava: false, stravaId: null, apple: false, lastSeenAt: null, createdAt: '2026-01-01T00:00:00Z', runs: 0, ...x });
  it('who stays: in the club, then rights, then runs, then the older one', () => {
    const stays = (x: Partial<JoinAccount>, y: Partial<JoinAccount>) => whoStays(a({ id: 'x', ...x }), a({ id: 'y', ...y }))?.[0].id;
    expect(stays({ approved: false, runs: 9 }, {})).toBe('y');
    expect(stays({ role: 'coach' }, { runs: 300 })).toBe('x');
    expect(stays({ runs: 1 }, { runs: 2 })).toBe('y');
    expect(stays({}, { createdAt: '2025-01-01T00:00:00Z' })).toBe('y');
    expect(stays({ approved: false }, { status: 'removed' })).toBeUndefined();
  });
  it('a trainee of the academy is not put to sleep behind somebody who is not one', () => {
    expect(blockOf(a({}), a({ isAcademy: true }))).toBe('academy');
    expect(blockOf(a({ isAcademy: true }), a({ isAcademy: true }))).toBeNull();
    expect(blockOf(a({}), a({ isAcademy: true, approved: false }))).toBeNull();
  });
  it('only what is missing follows', () => {
    expect(follows(a({}), a({ phone: '1', garmin: true, strava: true, stravaId: '3', apple: true }))).toEqual(['phone', 'garmin', 'strava', 'apple']);
    expect(follows(a({ phone: '2', stravaId: '4', apple: true }), a({ phone: '1', stravaId: '3', apple: true }))).toEqual([]);
  });
  it('an address with powers is never offered', () => {
    expect(mailChoice(null, 'x@e.com', true)).toMatchObject({ may: true, start: 'other' });
    expect(mailChoice('y@e.com', 'x@e.com', true)).toMatchObject({ may: true, start: 'kept' });
    expect(mailChoice('x@e.com', 'X@e.com', true)).toMatchObject({ may: false, unproven: false });
  });
});
