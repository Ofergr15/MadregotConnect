import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { ROLES } from './helpers/roleGateMatrix';
import { clearYouthCache } from '@/lib/youth/world';

/**
 * 'פניות' (owner 25.12, Q9): GET /api/admin/leads, POST .../touch and `inquiries` in /api/me/capabilities open by a
 * PERSONAL `inquiries_access` row and by nothing else; what a person on the list gets follows their role. The real gate
 * and routes run on the memory database; only the session is faked.
 */

const ME = ROLES.runner.athleteId, ADMIN = uid(), MEMBER = uid(), YOUTH = uid();
const R1 = uid(), R2 = uid(), R3 = uid(), U1 = uid(), U2 = uid();

const h = vi.hoisted(() => ({ user: null as unknown }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => (h.user ? { ok: true, user: h.user } : { ok: false, status: 401, error: 'Missing bearer token' }),
}));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<typeof import('@/lib/maintenance')>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
let db: ReturnType<typeof createMemoryDb>;
let broken: string | null = null;
let brokenOp: string | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const leads = await import('@/app/api/admin/leads/route');
const touch = await import('@/app/api/admin/leads/touch/route');
const caps = await import('@/app/api/me/capabilities/route');
const flags = await import('@/app/api/features/[feature]/enablements/route');

const get = async (qs = '') => { const r = await leads.GET(new Request(`http://x/api/admin/leads${qs}`)); return { status: r.status, body: await r.json() }; };
const log = async (ref = `signup:${R1}`) => {
  const r = await touch.POST(new Request('http://x/api/admin/leads/touch', { method: 'POST', body: JSON.stringify({ leadRef: ref, kind: 'call' }) }));
  return { status: r.status, body: await r.json() };
};
const level = async () => (await (await caps.GET(new Request('http://x/api/me/capabilities'))).json()).inquiries;
const put = async (body: unknown) => {
  const r = await flags.PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify(body) }), { params: Promise.resolve({ feature: 'inquiries_access' }) });
  return { status: r.status, body: await r.json() };
};
const list = (scope_id: string = ME, scope_type = 'athlete', enabled = true) =>
  db.tables.feature_enablements.push({ feature: 'inquiries_access', scope_type, scope_id, enabled, set_by: 'x', set_at: 'now' });
const names = (b: { leads: Array<{ name: string }> }) => b.leads.map((l) => l.name).sort();
const EVERYONE = Object.keys(ROLES) as Array<keyof typeof ROLES>;

beforeEach(() => {
  clearYouthCache();
  broken = null; brokenOp = null;
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      feature_enablement_audit: ['feature', 'scope_type', 'scope_id', 'enabled', 'previous', 'set_by', 'set_by_name', 'set_at'],
      app_settings: ['key', 'value', 'updated_at'],
      athletes: ['id', 'name', 'email', 'phone', 'approved', 'last_seen_at', 'garmin_auth', 'strava_auth', 'is_youth', 'is_academy', 'academy_coach_id', 'group_id', 'status'],
      signup_requests: ['id', 'email', 'status', 'source', 'created_at', 'athlete_id', 'full_name', 'phone', 'channel', 'decision_note', 'decided_by_id', 'notify_email'],
      u21_registrations: ['id', 'track', 'first_name', 'last_name', 'email', 'phone', 'status', 'red_flag', 'created_at'],
      email_log: ['id', 'template', 'subject', 'status', 'recipients', 'athlete_id', 'signup_request_id', 'candidate_id', 'created_at'],
      push_subscriptions: ['id', 'athlete_id', 'endpoint', 'p256dh', 'auth'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'goal', 'source', 'athlete_id', 'archived_at', 'archived_reason', 'created_at', 'invited_at', 'accepted_at'],
      academy_candidate_events: ['id', 'candidate_id', 'stage', 'occurred_at'],
      onboarding_events: ['id', 'athlete_id', 'signup_request_id', 'step', 'meta', 'created_at'],
      lead_touches: ['id', 'lead_ref', 'kind', 'by_id', 'at', 'note'],
    },
    unique: { feature_enablements: [['feature', 'scope_type', 'scope_id']] },
    fail: (q) => (q.table === broken && (!brokenOp || q.op === brokenOp) ? { code: '57014', message: 'timeout' } : null),
  });
  db.tables.athletes.push(
    { id: MEMBER, name: 'Member', email: 'm@example.com', is_youth: false },
    { id: YOUTH, name: 'Young', email: 'young@example.com', is_youth: true },
  );
  const at = '2026-12-01T08:00:00Z';
  db.tables.signup_requests.push(
    { id: R1, email: 'grown@example.com', status: 'pending', source: 'public-form', created_at: at, full_name: 'Grown Up', phone: '050-1111111', decision_note: 'SECRETNOTE' },
    // No name anywhere: only an approver may see the one made of the mail address.
    { id: R2, email: 'hiddenmail@example.com', status: 'pending', source: 'public-form', created_at: at },
    // Under 21, by the mark on the athlete row alone.
    { id: R3, email: 'young@example.com', status: 'approved', source: 'public-form', created_at: at, athlete_id: YOUTH, full_name: 'Young Club' },
  );
  db.tables.u21_registrations.push(
    { id: U1, track: 'basic', first_name: 'Teen', last_name: 'One', email: 'teen@example.com', phone: '050-3333333', status: 'pending_review', red_flag: true, created_at: at },
  );
  db.tables.lead_touches.push({ id: 't1', lead_ref: `signup:${R1}`, kind: 'note', by_id: ADMIN, at, note: 'SECRETNOTE' });
  h.user = ROLES.coach;
});

describe('the door', () => {
  it('no session is 401; with no rows it is closed for everyone, the owner included', async () => {
    h.user = null;
    expect([(await get()).status, (await log()).status]).toEqual([401, 401]);
    for (const r of EVERYONE) {
      h.user = ROLES[r];
      expect([r, (await get()).body.code, (await log()).body.code, await level()]).toEqual([r, 'not_on_list', 'not_on_list', 'none']);
      expect((await get()).status).toBe(403);
    }
  });

  it('a role, pack, academy or club row opens nothing, nor another person\'s row, nor a row that is off', async () => {
    for (const r of ['admin', 'coach', 'runner']) list(r, 'role');
    list('g1', 'squad'); list('academy', 'academy'); list('*', 'club'); list(MEMBER); list(ME, 'athlete', false);
    for (const r of EVERYONE) {
      h.user = { ...ROLES[r], groupId: 'g1' };
      expect([r, (await get()).status, (await log()).status, await level()]).toEqual([r, 403, 403, 'none']);
    }
    expect(db.tables.lead_touches).toHaveLength(1);
  });

  it('a row that cannot be read is closed', async () => {
    list();
    h.user = ROLES.super;
    broken = 'feature_enablements';
    expect([(await get()).status, (await log()).status, await level()]).toEqual([403, 403, 'none']);
    broken = null;
    expect([(await get()).status, await level()]).toEqual([200, 'act']);
  });

  it('view-as: both people must be on the list, and it is looking only', async () => {
    const asMe = (role: keyof typeof ROLES, by: string | null = ADMIN) => { h.user = { ...ROLES[role], isSuperUser: false, canApprove: false, viewingAsBy: 'admin@example.com', viewingAsById: by }; };
    list();
    asMe('coach');
    expect([(await get()).status, await level()]).toEqual([403, 'none']); // the admin is not on it
    asMe('coach', null);
    expect((await get()).status).toBe(403);
    list(ADMIN);
    asMe('coach');
    expect([(await get()).status, await level()]).toEqual([200, 'read']);
    expect((await log()).body.code).toBe('view_as');
    // An approver viewing as an approver is still shown no contact.
    h.user = { ...ROLES.approver, isStaff: true, viewingAsBy: 'admin@example.com', viewingAsById: ADMIN };
    expect(JSON.stringify((await get()).body)).not.toMatch(/@example|050-|SECRETNOTE/);
    db.tables.feature_enablements = db.tables.feature_enablements.filter((r) => r.scope_id !== ME);
    asMe('admin');
    expect((await get()).status).toBe(403); // the viewed person is not on it
  });
});

describe('what each person on the list gets', () => {
  beforeEach(() => { list(); });

  it('an approver: the whole row, without anybody under 21, and may log a touch', async () => {
    h.user = ROLES.approver;
    const { body } = await get();
    expect(names(body)).toEqual(['Grown Up', 'hiddenmail']);
    expect(body.canApprove).toBe(true);
    const row = body.leads.find((l: { name: string }) => l.name === 'Grown Up');
    expect(row).toMatchObject({ email: 'grown@example.com', phone: '050-1111111', decisionNote: 'SECRETNOTE', timeline: [{ kind: 'touch', note: 'SECRETNOTE' }] });
    expect(row).not.toHaveProperty('redFlag');
    expect((await get('?track=u21')).body.leads).toEqual([]);
    expect(await level()).toBe('act');
    expect((await log()).status).toBe(200);
    expect(db.tables.lead_touches[1]).toMatchObject({ lead_ref: `signup:${R1}`, by_id: ME });
    expect((await log(`u21:${U1}`)).status).toBe(403);
    expect(db.tables.lead_touches).toHaveLength(2);
  });

  it('other staff: no phone, mail or free note anywhere, a mail-made name included; look only', async () => {
    for (const r of ['coach', 'academyCoach', 'academyManager'] as const) {
      h.user = ROLES[r];
      const { body } = await get();
      expect(names(body)).toEqual(['Grown Up', '—']);
      expect(JSON.stringify(body)).not.toMatch(/@example|hiddenmail|050-|SECRETNOTE|redFlag|u21/);
      expect(body.canApprove).toBe(false);
      expect(await level()).toBe('read');
      expect((await log()).body.code).toBe('look_only');
    }
    expect(db.tables.lead_touches).toHaveLength(1);
  });

  it('a plain runner: name, track, stage and waiting since, and not one field more; the timeline is not even read', async () => {
    h.user = ROLES.runner;
    const { body } = await get();
    expect(body.leads).toHaveLength(2);
    for (const l of body.leads) expect(Object.keys(l).sort()).toEqual(['name', 'ref', 'since', 'stage', 'track']);
    // A key the phone needs for its row, and not the id of the request.
    expect(new Set(body.leads.map((l: { ref: string }) => l.ref)).size).toBe(2);
    for (const id of [R1, R2, 'signup:']) expect(JSON.stringify(body)).not.toContain(id);
    expect(body.leads).toContainEqual({ ref: expect.stringMatching(/^row:[0-9a-f]{16}$/), name: 'Grown Up', track: 'club', stage: 'pending', since: '2026-12-01T08:00:00Z' });
    expect(JSON.stringify(body)).not.toMatch(/@example|hiddenmail|050-|SECRETNOTE/);
    expect(db.log.filter((q) => ['email_log', 'lead_touches', 'onboarding_events'].includes(q.table))).toEqual([]);
    expect([await level(), (await log()).status]).toEqual(['read', 403]);
  });

  it('under-21 rows and redFlag: an admin on the list only; an admin who does not approve still gets no contact', async () => {
    h.user = ROLES.admin;
    const { body } = await get();
    expect(names(body)).toEqual(['Grown Up', 'Teen One', 'Young Club', '—']);
    expect(body.leads.find((l: { name: string }) => l.name === 'Teen One')).toMatchObject({ redFlag: true, phone: null, email: null });
    expect(await level()).toBe('read');
    h.user = ROLES.super;
    expect((await log(`u21:${U1}`)).status).toBe(200);
  });

  it('one person who came through the club form and the under-21 form is an under-21 person', async () => {
    db.tables.u21_registrations.push({ id: U2, track: 'basic', first_name: 'G', last_name: 'U', email: 'GROWN@example.com', status: 'pending_review', created_at: '2026-12-02T08:00:00Z' });
    h.user = ROLES.approver;
    expect(names((await get()).body)).toEqual(['hiddenmail']);
  });

  it('under 21 by mail alone: a sign-up or a candidate with no athlete id on it, any case, is not shown and not counted', async () => {
    db.tables.signup_requests.find((r) => r.id === R3)!.athlete_id = null;
    db.tables.signup_requests.find((r) => r.id === R3)!.email = 'YOUNG@Example.com';
    db.tables.athletes.push({ id: uid(), name: 'Young Two', email: 'young2@example.com', is_youth: true });
    db.tables.academy_candidates.push({ id: uid(), name: 'Young Two', email: 'Young2@example.com', source: 'form', created_at: '2026-12-01T08:00:00Z' });
    for (const r of ['approver', 'coach', 'runner'] as const) {
      h.user = ROLES[r];
      const { body } = await get();
      expect([r, body.leads.length]).toEqual([r, 2]);
      expect(JSON.stringify(body)).not.toMatch(/young/i);
    }
    h.user = ROLES.admin;
    expect(names((await get()).body)).toEqual(['Grown Up', 'Teen One', 'Young Club', 'Young Two', '—']);
  });

  it('any read that fails refuses the whole answer: never a shorter list, never "no inquiries"', async () => {
    const all = ['signup_requests', 'athletes', 'push_subscriptions', 'academy_candidates', 'academy_candidate_events', 'u21_registrations'];
    for (const [r, tables] of [['approver', [...all, 'email_log', 'onboarding_events', 'lead_touches']], ['super', all], ['runner', all]] as const) {
      for (const t of tables) {
        clearYouthCache();
        h.user = ROLES[r]; broken = t;
        const got = await get();
        expect([r, t, got.status, got.body.leads]).toEqual([r, t, 503, undefined]);
      }
    }
  });

  it('when it is not known who is under 21, nobody is shown', async () => {
    for (const r of ['approver', 'coach', 'runner'] as const) for (const t of ['u21_registrations', 'athletes']) {
      clearYouthCache();
      h.user = ROLES[r]; broken = t;
      expect([r, t, (await get()).status]).toEqual([r, t, 503]);
    }
  });
});

describe('writing the list', () => {
  it('a personal row by an admin, logged; any other scope is refused, the owner included', async () => {
    for (const r of ['super', 'admin'] as const) {
      h.user = ROLES[r];
      for (const [scopeType, scopeId] of [['role', 'admin'], ['squad', 'g1'], ['academy', 'academy'], ['club', '*']]) {
        expect(await put({ scopeType, scopeId, enabled: true })).toMatchObject({ status: 400, body: { code: 'personal_only' } });
      }
    }
    expect(db.tables.feature_enablements).toEqual([]);
    h.user = ROLES.admin;
    expect((await put({ scopeType: 'athlete', scopeId: MEMBER, enabled: true })).status).toBe(200);
    expect(db.tables.feature_enablement_audit).toMatchObject([{ feature: 'inquiries_access', scope_id: MEMBER, enabled: true, previous: null, set_by: ME }]);
    h.user = ROLES.coach;
    expect((await put({ scopeType: 'athlete', scopeId: MEMBER, enabled: false })).status).toBe(403);
    expect(db.tables.feature_enablements).toMatchObject([{ scope_type: 'athlete', scope_id: MEMBER, enabled: true }]);
  });

  it('a change that cannot be logged is undone: a new row goes, an old one is as it was, a removed one is back', async () => {
    h.user = ROLES.admin;
    broken = 'feature_enablement_audit'; brokenOp = 'insert';
    expect(await put({ scopeType: 'athlete', scopeId: MEMBER, enabled: true })).toMatchObject({ status: 500, body: { code: 'not_logged' } });
    expect(db.tables.feature_enablements).toEqual([]);
    list(MEMBER);
    for (const enabled of [false, null]) {
      expect((await put({ scopeType: 'athlete', scopeId: MEMBER, enabled })).status).toBe(500);
      expect(db.tables.feature_enablements).toMatchObject([{ scope_id: MEMBER, enabled: true, set_by: 'x', set_at: 'now' }]);
    }
    broken = 'feature_enablements'; brokenOp = 'select';
    expect((await put({ scopeType: 'athlete', scopeId: MEMBER, enabled: false })).status).toBe(503);
    expect(db.tables.feature_enablements).toMatchObject([{ scope_id: MEMBER, enabled: true }]);
  });
});
