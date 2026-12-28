import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestMark } from '@/lib/onboarding/request-mark';
import { distanceFromLevel, kindFromForm } from '@/lib/admin/inquiries-card';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, uid } from './helpers/memory-db';
import { ROLES } from './helpers/roleGateMatrix';
import { clearYouthCache } from '@/lib/youth/world';

/**
 * Row 41 (`native_inquiries_card`, off): what GET /api/admin/leads?card=1 adds, and GET .../contact, the one number on a
 * tap. Who is on the list and who sees whom is inquiriesAccess.test.ts; here, that none of it got wider.
 */

const ME = ROLES.runner.athleteId;
const NOA = uid(), COACH = uid(), YOUTH = uid(), PACK = uid();
const S1 = uid(), S2 = uid(), S3 = uid(), C1 = uid(), C2 = uid(), U1 = uid();
const LEVEL7 = 'דבוקה 7 הכנה לחצי מרתון';
const ONLINE = 'רק תכנית אימון און ליין ומעקב';

const h = vi.hoisted(() => ({ user: null as unknown, on: true }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => (h.user ? { ok: true, user: h.user } : { ok: false, status: 401, error: 'Missing bearer token' }),
}));
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<typeof import('@/lib/features/server')>()),
  isFeatureEnabled: async (key: string) => key === 'native_inquiries_card' && h.on,
}));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<typeof import('@/lib/maintenance')>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
let db: ReturnType<typeof createMemoryDb>;
let broken: string | null = null;
let noForms = false, noNames = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const leads = await import('@/app/api/admin/leads/route');
const contact = await import('@/app/api/admin/leads/contact/route');
const touch = await import('@/app/api/admin/leads/touch/route');
const log = async (body: object) => { const r = await touch.POST(new Request('http://x/api/admin/leads/touch', { method: 'POST', body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };

type Row = { ref: string; name: string; phone?: string | null; card?: Record<string, unknown> | null };
const get = async (qs = '?card=1') => { const r = await leads.GET(new Request(`http://x/api/admin/leads${qs}`)); return { status: r.status, body: await r.json() }; };
const rowOf = async (name: string) => ((await get()).body.leads as Row[]).find((l) => l.name === name)!;
const phoneOf = async (ref: string) => { const r = await contact.GET(new Request(`http://x/api/admin/leads/contact?ref=${encodeURIComponent(ref)}`)); return { status: r.status, body: await r.json() }; };
const list = (scope_id: string = ME) => db.tables.feature_enablements.push({ feature: 'inquiries_access', scope_type: 'athlete', scope_id, enabled: true, set_by: 'x', set_at: 'now' });

beforeEach(() => {
  clearYouthCache();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  h.on = true; broken = null; noForms = false; noNames = false;
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      app_settings: ['key', 'value', 'updated_at'],
      athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'approved', 'last_seen_at', 'garmin_auth', 'strava_auth', 'is_youth', 'is_academy', 'academy_coach_id', 'academy_intake', 'academy_track', 'group_id', 'status'],
      signup_requests: ['id', 'email', 'status', 'source', 'created_at', 'athlete_id', 'full_name', 'phone', 'channel', 'decision_note', 'decided_by_id', 'notify_email', 'intake', 'group_id'],
      u21_registrations: ['id', 'track', 'first_name', 'last_name', 'email', 'phone', 'status', 'red_flag', 'created_at'],
      email_log: ['id', 'template', 'subject', 'status', 'recipients', 'athlete_id', 'signup_request_id', 'candidate_id', 'created_at'],
      push_subscriptions: ['id', 'athlete_id', 'endpoint', 'p256dh', 'auth'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'goal', 'source', 'athlete_id', 'archived_at', 'archived_reason', 'created_at', 'invited_at', 'accepted_at', 'intake'],
      academy_candidate_events: ['id', 'candidate_id', 'stage', 'occurred_at'],
      academy_characterizations: ['candidate_id', 'goal_type', 'target_race', 'target_race_date'],
      academy_goals: ['athlete_id', 'goal_type', 'target_race', 'target_race_date', 'goal_time_sec', 'event_id', 'distance_km', 'location', 'date_is_estimate', 'result_sec'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      onboarding_events: ['id', 'athlete_id', 'signup_request_id', 'step', 'meta', 'created_at'],
      lead_touches: ['id', 'lead_ref', 'kind', 'by_id', 'at', 'note'],
      groups: ['id', 'name', 'coach_id'],
    },
    fail: (q) => (noNames && q.table === 'signup_requests' && JSON.stringify(q.columns).includes('full_name') ? { code: '42703', message: 'column signup_requests.full_name does not exist' } : q.table === broken || (noForms && JSON.stringify(q.columns).includes('intake')) ? { code: '57014', message: 'timeout' } : null),
  });
  const at = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const cand = { goal: null, source: 'form', archived_at: null, archived_reason: null, created_at: at, invited_at: null, accepted_at: null };
  db.tables.athletes.push(
    { id: COACH, name: 'Coach Tal', email: 'tal@example.com', is_youth: false },
    { id: NOA, coach_id: COACH_ID, name: 'Noa', email: 'noa@example.com', is_youth: false, is_academy: true, approved: true, academy_coach_id: COACH, academy_track: 'online' },
    { id: YOUTH, name: 'Young', email: 'young@example.com', is_youth: true },
  );
  db.tables.groups.push({ id: PACK, name: 'Group 2', coach_id: COACH_ID });
  db.tables.academy_candidates.push(
    { ...cand, id: C1, name: 'Hila', email: 'hila@example.com', phone: '050-1111111', athlete_id: null, intake: { focus: ONLINE, group: LEVEL7 } },
    { ...cand, id: C2, name: 'Noa', email: 'noa@example.com', phone: null, athlete_id: NOA, intake: { focus: 'שילוב של תכנית און ליין עם מפגשים פיזיים', group: LEVEL7 } },
  );
  db.tables.academy_candidate_events.push({ id: uid(), candidate_id: C1, stage: 'form', occurred_at: at });
  db.tables.academy_goals.push({ athlete_id: NOA, goal_type: 'full', target_race: 'Night Run', target_race_date: '2027-10-28', goal_time_sec: 14400, event_id: null, distance_km: 42.2, location: 'City', date_is_estimate: false, result_sec: null });
  db.tables.signup_requests.push(
    { id: S1, email: 'yael@example.com', status: 'pending', source: 'public-form', created_at: at, full_name: 'Yael', phone: '050-2222222', group_id: PACK, intake: { academyInterest: true } },
    { id: S2, email: 'nophone@example.com', status: 'pending', source: 'public-form', created_at: at, full_name: 'No Phone' },
    { id: S3, email: 'young@example.com', status: 'approved', source: 'public-form', created_at: at, athlete_id: YOUTH, full_name: 'Young Club', phone: '050-4444444' },
  );
  db.tables.u21_registrations.push({ id: U1, track: 'basic', first_name: 'Teen', last_name: 'One', email: 'teen@example.com', phone: '050-3333333', status: 'pending_review', red_flag: false, created_at: at });
  list();
  h.user = ROLES.approver;
});

describe('the form\'s answers', () => {
  it('the academy kind, and nothing for an answer it does not know', () => {
    expect([kindFromForm(ONLINE), kindFromForm('שילוב של תכנית און ליין עם מפגשים פיזיים'), kindFromForm('אחר'), kindFromForm(null)]).toEqual(['online', 'packs', null, null]);
  });

  it('the distance of a level; beginners have none', () => {
    expect([distanceFromLevel('דבוקה 5 אימון למרתון באזור ה-3:30'), distanceFromLevel(LEVEL7), distanceFromLevel('דבוקה 8 שיפור הישגים למרחקים קצרים 5 ק"מ 10 ק"מ'),
      distanceFromLevel('דבוקה 9 אימון למתחילים מ-0'), distanceFromLevel('x')]).toEqual(['marathon', 'half', '5k_10k', null, null]);
  });
});

describe('off', () => {
  it('the list is exactly what it was, asked for or not, and there is no number route', async () => {
    h.on = false;
    const plain = (await get('')).body, asked = (await get()).body;
    expect({ ...asked, at: 0 }).toEqual({ ...plain, at: 0 });
    expect(asked).not.toHaveProperty('may');
    expect(asked.leads.find((l: Row) => l.name === 'Yael')).toMatchObject({ phone: '050-2222222' });
    expect((await phoneOf(`signup:${S1}`)).status).toBe(404);
  });

  it('on, an app that does not ask gets the old answer', async () => {
    const body = (await get('')).body;
    expect(body).not.toHaveProperty('may');
    expect(body.leads.some((l: Row) => 'card' in l)).toBe(false);
  });
});

describe('the rows', () => {
  it('no number in the list, only whether there is one', async () => {
    const { body } = await get();
    expect(JSON.stringify(body)).not.toMatch(/050-/);
    expect((await rowOf('Yael')).card).toMatchObject({ hasPhone: true });
    expect((await rowOf('No Phone')).card).toMatchObject({ hasPhone: false, waitingSince: null, distance: null, academyKind: null });
  });

  it('an applicant: what they chose in the form', async () => {
    expect((await rowOf('Hila')).card).toMatchObject({
      academyKind: { value: 'online', from: 'signup' }, distance: { value: 'half', from: 'level' }, account: false, coach: null, goal: null,
    });
  });

  it('a trainee with an account: the staff\'s choice, their coach, and the distance of the goal', async () => {
    expect((await rowOf('Noa')).card).toMatchObject({
      academyKind: { value: 'online', from: 'staff' }, distance: { value: 'marathon', from: 'goal' }, account: true, coach: 'Coach Tal',
      goal: { race: 'Night Run', date: '2027-10-28', location: 'City', distance: 'marathon', timeSec: 14400 },
    });
  });

  it('a runner: the pack they asked for, and that the academy interests them', async () => {
    expect((await rowOf('Yael')).card).toMatchObject({ pack: { id: PACK, suggested: false }, academyInterest: true, academyKind: null });
  });

  it('who may change what is said as it is today', async () => {
    expect((await get()).body.may).toEqual({ approve: true, academy: false });
    h.user = ROLES.academyManager;
    expect((await get()).body.may).toEqual({ approve: false, academy: true });
    expect((await get()).body.packs).toEqual([]);
    h.user = ROLES.runner;
    expect((await get()).body.may).toEqual({ approve: false, academy: false });
  });

  it('on the list and not staff: a phone or none, the kind and the distance, and nothing else', async () => {
    h.user = ROLES.runner;
    const row = await rowOf('Hila');
    expect(row.ref).toMatch(/^row:/);
    expect(row.card).toEqual({ hasPhone: true, waitingSince: expect.any(String), academyKind: { value: 'online', from: 'signup' }, distance: { value: 'half', from: 'level' } });
    expect(JSON.stringify((await get()).body)).not.toMatch(/@example|Coach Tal|Night Run/);
  });

  describe('the mark that goes back with an approval', () => {
    beforeEach(() => { vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32)); });
    afterEach(() => { vi.unstubAllEnvs(); });
    it('on a request that waits, for whoever approves; nobody else gets it', async () => {
      const request = db.tables.signup_requests.find((r) => r.id === S1) as { id: string };
      expect((await rowOf('Yael')).card?.requestMark).toBe(requestMark(request));
      expect((await rowOf('Hila')).card).not.toHaveProperty('requestMark');
      expect(JSON.stringify((await get('')).body)).not.toContain('requestMark');
      for (const user of [ROLES.academyManager, ROLES.runner]) {
        h.user = user;
        expect(JSON.stringify((await get()).body)).not.toContain('requestMark');
      }
    });
  });

  it('the names could not be read: no mark, so an approval is not turned down for it', async () => {
    vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32));
    noNames = true;
    const { status, body } = await get();
    vi.unstubAllEnvs();
    expect(status).toBe(200);
    expect(body.leads.some((l: Row) => l.ref === `signup:${S1}`)).toBe(true);
    expect(JSON.stringify(body)).not.toContain('requestMark');
  });

  it('nobody under 21, except for an admin', async () => {
    expect((await get()).body.leads.map((l: Row) => l.name).sort()).toEqual(['Hila', 'No Phone', 'Noa', 'Yael']);
  });
});

describe('what was not read', () => {
  it('a detail is named, and the list stands', async () => {
    broken = 'academy_goals';
    const { status, body } = await get();
    expect([status, body.notRead]).toEqual([200, ['goal']]);
    expect((body.leads as Row[]).find((l) => l.name === 'Noa')!.card).not.toHaveProperty('goal');
  });

  it('the packs: named, and no pack is said', async () => {
    broken = 'groups';
    expect((await get()).body.notRead).toEqual(['pack']);
    expect((await rowOf('Yael')).card).not.toHaveProperty('pack');
  });

  it('the forms\' answers: neither the kind nor the pack is said, also where the staff chose', async () => {
    noForms = true;
    expect((await get()).body.notRead).toEqual(['form']);
    expect((await rowOf('Noa')).card).toMatchObject({ academyKind: null });
    expect((await rowOf('Yael')).card).not.toHaveProperty('pack');
  });

  it('a whole form: a part for an admin, nothing at all for anybody else', async () => {
    broken = 'academy_candidates';
    expect((await get()).status).toBe(503);
    h.user = ROLES.admin;
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.notRead).toContain('academy');
    expect(body.leads.map((l: Row) => l.name)).toContain('Yael');
    expect((await get('')).status).toBe(503); // the old screen has no words for a part
  });

  it('who is under 21 not known: nothing, for the admin too', async () => {
    h.user = ROLES.admin;
    broken = 'u21_registrations';
    expect((await get()).status).toBe(503);
  });
});

describe('a call or a message, by whoever is on the list and does not approve', () => {
  it('is kept under the real person, as a call and nothing more', async () => {
    for (const r of ['coach', 'runner'] as const) {
      h.user = ROLES[r];
      db.tables.lead_touches = [];
      const { ref } = await rowOf('Hila');
      const { status, body } = await log({ leadRef: ref, kind: 'message', at: '2020-01-01T00:00:00Z' });
      expect([r, status, Object.keys(body.touch)]).toEqual([r, 200, ['kind', 'at']]);
      expect(db.tables.lead_touches).toHaveLength(1);
      expect(db.tables.lead_touches[0]).toMatchObject({ lead_ref: `academy:${C1}`, kind: 'message', note: null, by_id: ME });
      expect(String(db.tables.lead_touches[0].at)).not.toContain('2020');
    }
  });

  it('no text, no note, nobody their list does not show, and nothing while it is off', async () => {
    h.user = ROLES.coach;
    const leadRef = `signup:${S1}`;
    expect((await log({ leadRef, kind: 'note', note: 'x' })).body.code).toBe('look_only');
    expect((await log({ leadRef, kind: 'call', note: 'x' })).body.code).toBe('look_only');
    for (const ref of [`u21:${U1}`, `signup:${S3}`, `signup:${uid()}`]) expect((await log({ leadRef: ref, kind: 'call' })).status).toBe(404);
    h.on = false;
    expect((await log({ leadRef, kind: 'call' })).body.code).toBe('look_only');
    expect(db.tables.lead_touches).toEqual([]);
  });

  it('a list that was not read is a 503, and nothing is written', async () => {
    h.user = ROLES.coach;
    broken = 'signup_requests';
    expect((await log({ leadRef: `signup:${S1}`, kind: 'call' })).status).toBe(503);
    expect(db.tables.lead_touches).toEqual([]);
  });
});

describe('one number', () => {
  it('for everybody on the list, of a person their list shows', async () => {
    for (const r of ['approver', 'coach', 'runner'] as const) {
      h.user = ROLES[r];
      const { ref } = await rowOf('Hila');
      expect([r, await phoneOf(ref)]).toEqual([r, { status: 200, body: { phone: '050-1111111' } }]);
    }
  });

  it('nobody else, whatever their role', async () => {
    db.tables.feature_enablements = [];
    for (const r of Object.keys(ROLES) as Array<keyof typeof ROLES>) {
      h.user = ROLES[r];
      expect([r, (await phoneOf(`signup:${S1}`)).body.code]).toEqual([r, 'not_on_list']);
    }
    h.user = null;
    expect((await phoneOf(`signup:${S1}`)).status).toBe(401);
  });

  it('never while viewing as somebody', async () => {
    const ADMIN = uid();
    list(ADMIN);
    h.user = { ...ROLES.coach, viewingAsBy: 'admin@example.com', viewingAsById: ADMIN };
    expect((await phoneOf(`signup:${S1}`)).body.code).toBe('view_as');
    expect((await rowOf('Yael')).card).toMatchObject({ hasPhone: null });
  });

  it('somebody under 21 is not found, by their form or by the mark on their account', async () => {
    for (const r of ['approver', 'coach'] as const) {
      h.user = ROLES[r];
      expect((await phoneOf(`u21:${U1}`)).status).toBe(404);
      expect((await phoneOf(`signup:${S3}`)).status).toBe(404);
    }
  });

  it('an admin who does not approve is not told there is a number of somebody marked under 21', async () => {
    h.user = ROLES.admin;
    expect((await rowOf('Young Club')).card).toMatchObject({ hasPhone: null });
    expect((await rowOf('Yael')).card).toMatchObject({ hasPhone: true });
  });

  it('no phone is null, a ref that is not theirs is not found, and a failed read is not "no phone"', async () => {
    expect(await phoneOf(`signup:${S2}`)).toEqual({ status: 200, body: { phone: null } });
    expect((await phoneOf(`signup:${uid()}`)).status).toBe(404);
    expect((await phoneOf('')).status).toBe(400);
    broken = 'signup_requests';
    expect((await phoneOf(`signup:${S1}`)).status).toBe(503);
  });

  it('the number is never logged', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await phoneOf(`signup:${S1}`);
    const said = [...log.mock.calls, ...vi.mocked(console.error).mock.calls].flat().map(String).join(' ');
    expect(said).not.toContain('050');
  });
});
