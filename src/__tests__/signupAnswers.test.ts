import { beforeEach, describe, expect, it, vi } from 'vitest';
import { answersOfClub, askedOfAcademy, askedOfClub, formReads } from '@/lib/admin/signup-answers';
import { withPlace } from '@/lib/academy/place';
import { COACH_ID } from '@/lib/constants';
import { clearYouthCache } from '@/lib/youth/world';
import { createMemoryDb, uid } from './helpers/memory-db';
import { ROLES } from './helpers/roleGateMatrix';

/**
 * `native_mgmt_signup_answers` (off): what an applicant asked for and wrote, on GET /api/admin/leads?card=1 and on
 * POST /api/admin/signup-search. Each form only to whoever reads it already. Made-up people only.
 */

const S1 = uid(), S2 = uid(), S3 = uid(), S4 = uid(), C1 = uid(), ATH = uid(), P2 = uid(), P3 = uid();
const LEVEL7 = 'דבוקה 7 הכנה לחצי מרתון';
const INTAKE = {
  bestDistance: 'marathon', bestSeconds: 9200, race: 'Tel Aviv', year: 2026, noRace: false, heardFrom: 'club-member', heardWho: 'Somebody', academyInterest: true,
  joiner: { birthDate: '1990-01-01', guardianPhone: '050-9999999', proven: '' },
};

const h = vi.hoisted(() => ({ user: null as unknown, on: true }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => ({ ok: true, user: h.user }),
}));
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<typeof import('@/lib/features/server')>()),
  isFeatureEnabled: async (key: string) => key === 'native_inquiries_card' || (key === 'native_mgmt_signup_answers' && h.on),
}));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<typeof import('@/lib/maintenance')>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
let db: ReturnType<typeof createMemoryDb>;
let noForms = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const leads = await import('@/app/api/admin/leads/route');
const search = await import('@/app/api/admin/signup-search/route');
type Row = { name: string; card?: Record<string, unknown> | null; asked?: unknown };
const list = async () => (await (await leads.GET(new Request('http://x/api/admin/leads?card=1'))).json());
const cardOf = async (name: string) => ((await list()).leads as Row[]).find((l) => l.name === name)!.card!;
const find = async (q = 'demo') => {
  const r = await search.POST(new Request('http://x/api/admin/signup-search', { method: 'POST', body: JSON.stringify({ q }) }));
  return { status: r.status, hits: ((await r.json()).hits ?? []) as Row[] };
};
const hitOf = async (name: string) => (await find()).hits.find((x) => x.name === name);

beforeEach(() => {
  clearYouthCache();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  h.on = true; noForms = false;
  const at = new Date(Date.now() - 2 * 86_400_000).toISOString();
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      app_settings: ['key', 'value', 'updated_at'],
      athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'approved', 'last_seen_at', 'garmin_auth', 'strava_auth', 'is_youth', 'is_academy', 'academy_coach_id', 'academy_intake', 'academy_track', 'group_id', 'status', 'created_at'],
      signup_requests: ['id', 'email', 'status', 'source', 'created_at', 'athlete_id', 'full_name', 'phone', 'channel', 'decision_note', 'decided_by_id', 'notify_email', 'intake', 'group_id'],
      u21_registrations: ['id', 'track', 'first_name', 'last_name', 'email', 'phone', 'status', 'red_flag', 'created_at'],
      email_log: ['id', 'template', 'subject', 'status', 'recipients', 'athlete_id', 'signup_request_id', 'candidate_id', 'created_at'],
      push_subscriptions: ['id', 'athlete_id', 'endpoint', 'p256dh', 'auth'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'goal', 'source', 'athlete_id', 'archived_at', 'archived_reason', 'created_at', 'invited_at', 'accepted_at', 'intake'],
      academy_candidate_events: ['id', 'candidate_id', 'stage', 'occurred_at'],
      academy_goals: ['athlete_id', 'goal_type', 'target_race', 'target_race_date', 'goal_time_sec', 'event_id', 'distance_km', 'location', 'date_is_estimate', 'result_sec'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      onboarding_events: ['id', 'athlete_id', 'signup_request_id', 'step', 'meta', 'created_at'],
      lead_touches: ['id', 'lead_ref', 'kind', 'by_id', 'at', 'note'],
      groups: ['id', 'name', 'coach_id'],
    },
    fail: (q) => (noForms && JSON.stringify(q.columns).includes('intake') ? { code: '57014', message: 'timeout' } : null),
  });
  db.tables.feature_enablements.push({ feature: 'inquiries_access', scope_type: 'athlete', scope_id: ROLES.runner.athleteId, enabled: true, set_by: 'x', set_at: 'now' });
  db.tables.groups.push({ id: P2, name: 'Group B - SUB 2:35', coach_id: COACH_ID }, { id: P3, name: 'Group C - SUB 2:45', coach_id: COACH_ID });
  db.tables.athletes.push({ id: ATH, coach_id: COACH_ID, name: 'In Demo', email: 'in@example.com', approved: true, group_id: P3, is_youth: false, status: 'active', created_at: at });
  const req = { source: 'public-form', created_at: at, athlete_id: null };
  db.tables.signup_requests.push(
    { ...req, id: S1, email: 'wait@example.com', status: 'pending', full_name: 'Wait Demo', group_id: P2, intake: INTAKE },
    { ...req, id: S2, email: 'no@example.com', status: 'rejected', full_name: 'No Demo', group_id: null, intake: { noRace: true } },
    { ...req, id: S3, email: 'in@example.com', status: 'approved', full_name: 'In Demo', group_id: P3, intake: INTAKE, athlete_id: ATH },
    { ...req, id: S4, email: 'bare@example.com', status: 'pending', full_name: 'Bare Demo' },
  );
  db.tables.academy_candidates.push({ id: C1, name: 'Level Demo', email: 'level@example.com', phone: null, goal: null, source: 'form', athlete_id: null, archived_at: null, archived_reason: null, created_at: at, invited_at: null, accepted_at: null, intake: { group: LEVEL7 } });
  h.user = { ...ROLES.admin, canApprove: true };
});

describe('the list and the card', () => {
  it('somebody who waits: the pack they chose, the result, and every answer', async () => {
    const card = await cardOf('Wait Demo');
    expect(card.asked).toEqual({ pack: { state: 'chosen', id: P2, name: 'Group 2' }, level: null, result: { distance: 'marathon', seconds: 9200 }, noRace: false });
    expect(card.answers).toEqual({ race: 'Tel Aviv', year: 2026, age: expect.any(Number), heardFrom: 'club-member', heardWho: 'Somebody', academyInterest: true, canAttend: null });
  });
  it('after a "no" the form stays; they chose no pack and have no race', async () => {
    expect((await cardOf('No Demo')).asked).toEqual({ pack: { state: 'unsure' }, level: null, result: null, noRace: true });
  });
  it('after an approval the answers stay, and the pack staff gave is not called the one they chose', async () => {
    const card = await cardOf('In Demo');
    expect(card.asked).toMatchObject({ pack: { state: 'unknown' }, result: { seconds: 9200 } });
    expect(card.answers).toMatchObject({ race: 'Tel Aviv' });
  });
  it('no form: nothing is said', async () => {
    expect(await cardOf('Bare Demo')).toMatchObject({ asked: null, answers: null });
  });
  it('the academy: the level they wrote', async () => {
    const card = await cardOf('Level Demo');
    expect(card.asked).toEqual({ pack: null, level: 7, result: null, noRace: false });
    expect(card).not.toHaveProperty('answers');
  });
  it('never the birth date, a parent\'s phone or the raw form', async () => {
    expect(JSON.stringify([await list(), await find()])).not.toMatch(/1990-01-01|9999999|joiner|intake/);
  });
  it('the forms were not read: absent, not empty', async () => {
    noForms = true;
    expect(await cardOf('Wait Demo')).not.toHaveProperty('asked');
    expect((await list()).notRead).toContain('form');
  });
});

describe('who gets which form', () => {
  const has = async () => ({ club: 'asked' in await cardOf('Wait Demo'), academy: 'asked' in await cardOf('Level Demo') });
  it('an approver who does not run the academy: the club\'s', async () => {
    h.user = ROLES.approver;
    expect(await has()).toEqual({ club: true, academy: false });
  });
  it('the academy manager: the academy\'s', async () => {
    h.user = ROLES.academyManager;
    expect(await has()).toEqual({ club: false, academy: true });
    expect((await hitOf('Level Demo'))?.asked).toMatchObject({ level: 7 });
  });
  it('a coach and a runner on the list: neither', async () => {
    for (const r of ['coach', 'runner'] as const) { h.user = ROLES[r]; expect(await has()).toEqual({ club: false, academy: false }); }
  });
  it('nobody while viewing as somebody', () => {
    expect(formReads({ ...ROLES.admin, canApprove: true, viewingAsBy: 'x' } as never)).toEqual({ club: false, academy: false });
  });
});

describe('the search', () => {
  it('each hit says what they asked for', async () => {
    expect((await hitOf('Wait Demo'))?.asked).toMatchObject({ pack: { state: 'chosen', name: 'Group 2' }, result: { seconds: 9200 } });
    expect((await hitOf('Level Demo'))?.asked).toMatchObject({ level: 7 });
    expect(await hitOf('Bare Demo')).not.toHaveProperty('asked');
  });
  it('the forms were not read: the people are still found', async () => {
    noForms = true;
    const { status, hits } = await find();
    expect([status, hits.length, hits.some((x) => 'asked' in x)]).toEqual([200, 5, false]);
  });
});

it('off: neither answer has anything new', async () => {
  h.on = false;
  expect(JSON.stringify([await list(), await find()])).not.toMatch(/"asked"|"answers"/);
});

describe('the rules', () => {
  const packs = [{ id: P2, name: 'Group B - SUB 2:35' }];
  it('a pack that is not on the club\'s list is not named', () => {
    expect(askedOfClub({ status: 'pending', group_id: 'gone', intake: { noRace: true } }, packs)?.pack).toEqual({ state: 'unknown' });
  });
  it('the level they wrote, not the one staff chose since', () => {
    const moved = withPlace({ group: LEVEL7 }, { level: 5 }, { at: 'now', by: null });
    expect(askedOfAcademy(moved)?.level).toBe(7);
    expect(askedOfAcademy(withPlace({}, { level: 5 }, { at: 'now', by: null }))).toBeNull();
    expect(askedOfAcademy({ group: 'something else' })).toBeNull();
  });
  it('the age is of today', () => {
    expect(answersOfClub({ intake: INTAKE }, new Date('2027-01-02T10:00:00Z'))?.age).toBe(37);
  });
});
