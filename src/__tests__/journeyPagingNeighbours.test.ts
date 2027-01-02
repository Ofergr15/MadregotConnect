import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** The registrations queue and the academy's screens read past PostgREST's 1,000 rows, and a page that failed is a failed read. Synthetic people. */
const h = vi.hoisted(() => ({ db: null as unknown as { client: unknown }, canApprove: true }));
const caller = { athleteId: 'boss', isSuperUser: true, isStaff: true, role: 'admin', roles: ['admin'] };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'c1' }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { ...caller, canApprove: h.canApprove } }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller }), resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), requireAcademyManager: async () => ({ denied: null, caller }), visibleTraineeIds: async () => null }));
vi.mock('@/lib/lifecycle/events', async (orig) => ({ ...(await orig<object>()), lifecycleOn: async () => false }));
vi.mock('@/lib/auth/merge-apple', () => ({ movesAppleFor: async () => new Set() }));
vi.mock('@/lib/sentry/report-route-error', () => ({ reportRouteError: () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ coachCapacity: 6 }), readAcademySettings: async () => ({ onlineCoachId: null }) }));
vi.mock('@/lib/academy/registration', async (orig) => ({ ...(await orig<object>()), isRegistrationOpen: async () => true }));

import { GET as registrations } from '@/app/api/admin/registrations/route';
import { GET as home } from '@/app/api/academy/home/route';
import { GET as summary } from '@/app/api/academy/summary/route';
import { GET as candidates } from '@/app/api/academy/candidates/route';
import { readRosterForMatching } from '@/lib/academy/link-server';
import { remindedToday } from '@/lib/onboarding/in-progress-server';

const at = '2026-12-10T10:00:00Z';
const pad = (i: number) => String(i).padStart(5, '0');
const many = (n: number, row: (i: number) => object) => Array.from({ length: n }, (_, i) => row(i)) as never[];
const ath = (id: string, more: object = {}) => ({
  id, name: id, email: `${id}@example.com`, phone: null, coach_id: 'c1', role: 'runner', extra_roles: [], status: 'active', approved: true, created_at: at, strava_athlete_id: null, has_strava: false, has_garmin: false,
  strava_auth: false, garmin_auth: false, onboarding_status: null, last_seen_at: null, is_academy: false, academy_joined_on: null, academy_coach_id: null, academy_band_id: null, academy_intake: null, group_id: null, ...more,
});
const card = (id: string, more: object = {}) => ({ id, name: id, email: null, phone: null, source: 'form', goal: null, athlete_id: null, archived_at: null, archived_reason: null, created_at: at, invited_at: null, accepted_at: null, intake: null, ...more });
const request = (id: string, more: object = {}) => ({
  id, email: `${id}@example.com`, full_name: null, group_id: null, status: 'pending', created_at: at, approved_at: null, approved_by: null, rejected_at: null, rejected_by: null, athlete_id: null, invite_token: null, ...more,
});
let db: ReturnType<typeof createMemoryDb>;
/** Which read fails: the table, and optionally what its columns have to say. */
let fails: ((q: { table: string; columns?: string }) => boolean) | null;
/** The table whose reads after the first full page fail. */
let later: string | null;

beforeEach(() => {
  fails = null; later = null; h.canApprove = true;
  const seen: Record<string, number> = {};
  db = createMemoryDb({
    maxRows: 1000,
    schema: {
      athletes: Object.keys(ath('x')), signup_requests: Object.keys(request('x')), groups: ['id', 'name'],
      academy_candidates: Object.keys(card('x')), academy_candidate_events: ['id', 'candidate_id', 'stage', 'occurred_at', 'recorded_by', 'note'],
      academy_coach_history: ['id', 'athlete_id', 'coach_id', 'started_on', 'ended_on'], academy_test_invitations: ['id', 'athlete_id', 'status', 'confirmed_slot'],
      email_log: ['id', 'athlete_id', 'candidate_id', 'signup_request_id', 'template', 'status', 'error_code', 'error_message', 'created_at'],
      scheduled_notifications: ['id', 'kind', 'audience_type', 'audience_id', 'sent_count', 'status', 'created_at'],
    },
    fail: (q) => {
      if (q.op !== 'select') return null;
      seen[q.table] = (seen[q.table] ?? 0) + 1;
      return fails?.(q) || (q.table === later && seen[q.table] > 1) ? { code: '57014', message: 'timeout' } : null;
    },
  });
  h.db = db;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
const T = () => db.tables;
const read = async (res: Promise<Response>) => { const r = await res; return { status: r.status, body: await r.json() }; };

describe('the registrations queue', () => {
  const queue = (status = 'pending') => read(registrations(new Request(`http://x/api/admin/registrations?status=${status}`)));
  // Somebody Strava signed in and nobody placed, and the member they are, who is row 1,001 of the club.
  const shell = ath('a-shell', { name: 'Noa Barkan', email: 'strava_77@strava.madregot.local', status: 'pending' });
  beforeEach(() => {
    T().athletes.push(shell, ...many(1000, (i) => ath(`m${pad(i)}`, { name: `Member ${pad(i)}` })), ath('z-noa', { name: 'Noa Barkan' }));
    T().signup_requests.push(request('r1', { email: shell.email, athlete_id: 'a-shell' }));
  });

  it('finds the member they already are, also past row 1,000', async () => {
    const { body } = await queue();
    expect(body.requests[0]).toMatchObject({ unplaced: true });
    expect(body.requests[0].matchCandidates.map((c: { id: string }) => c.id)).toContain('z-noa');
  });
  it('the roster not read, or only its first page: an error, and not "nobody like this in the club"', async () => {
    fails = (q) => q.table === 'athletes' && !!q.columns?.includes('role');
    expect(await queue()).toEqual({ status: 500, body: { error: 'Failed to load registrations' } });
    fails = null;
    let pages = 0;
    fails = (q) => q.table === 'athletes' && !!q.columns?.includes('role') && ++pages > 1;
    expect((await queue()).status).toBe(500);
  });
  it('the people of the rows not read: an error, and not a stranger', async () => {
    fails = (q) => q.table === 'athletes' && !!q.columns?.includes('last_seen_at');
    expect((await queue()).status).toBe(500);
  });
  it('a queue of more than 1,000 is whole, with every name and stage', async () => {
    T().signup_requests.push(...many(1000, (i) => request(`s${pad(i)}`, { status: 'approved', email: `m${pad(i)}@example.com`, full_name: `Form ${pad(i)}`, created_at: '2026-12-11T10:00:00Z' })));
    const { body } = await queue('all');
    expect(body.requests).toHaveLength(1001);
    expect(body.requests[0]).toMatchObject({ id: 's00999', stage: 'done', fullName: 'Form 00999' });
    expect(new Set(body.requests.map((r: { id: string }) => r.id)).size).toBe(1001);
    expect(Math.max(...db.log.flatMap((q) => q.filters).filter((f) => f.includes('=in.(')).map((f) => f.split(',').length))).toBeLessThanOrEqual(100);
  });
  it('the answer has the fields it had, and only an approver gets it', async () => {
    const [row] = (await queue()).body.requests;
    expect(Object.keys(row).sort()).toEqual(['approvedAt', 'approvedBy', 'athleteId', 'athleteName', 'createdAt', 'email', 'fullName', 'groupId', 'groupName', 'hasGarmin', 'hasStrava', 'id', 'inviteToken', 'lastSeenAt', 'matchCandidates', 'rejectedAt', 'rejectedBy', 'stage', 'status', 'unplaced']);
    for (const c of row.matchCandidates) expect(Object.keys(c).sort()).toEqual(['confidence', 'id', 'name']);
    h.canApprove = false; db.log.length = 0;
    expect(await queue()).toEqual({ status: 403, body: { error: 'forbidden' } });
    expect(db.log).toEqual([]);
  });
});

describe('the academy screens', () => {
  const trainee = ath('z-trainee', { is_academy: true, academy_joined_on: `${new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 7)}-01` });   // this month in Israel
  const asked = { home: () => read(home(new Request('http://x/api/academy/home'))), summary: () => read(summary(new Request('http://x/api/academy/summary'))), candidates: () => read(candidates(new Request('http://x/api/academy/candidates'))) };
  const club = () => T().athletes.push(...many(1000, (i) => ath(`m${pad(i)}`)), trainee);
  // 1,000 archived cards, each with its first step, then one that is waiting.
  const funnel = () => {
    T().academy_candidates.push(...many(1000, (i) => card(`c${pad(i)}`, { archived_at: at })), card('z-new', { created_at: '2026-12-11T10:00:00Z' }));
    T().academy_candidate_events.push(...many(1000, (i) => ({ id: `e${pad(i)}`, candidate_id: `c${pad(i)}`, stage: 'applied', occurred_at: at, recorded_by: null, note: null })), { id: 'z-e', candidate_id: 'z-new', stage: 'applied', occurred_at: '2026-12-11T10:00:00Z', recorded_by: null, note: null });
  };

  it('summary: the trainee and the card past row 1,000 are counted', async () => {
    club(); funnel();
    expect((await asked.summary()).body).toMatchObject({ trainees: 1, unpaired: 1, inFunnel: 1 });
  });
  it('summary: a later page of the club that failed is an error; of the funnel, "not known"', async () => {
    club(); later = 'athletes';
    expect((await asked.summary()).status).toBe(500);
    later = null; funnel(); later = 'academy_candidate_events';
    expect((await asked.summary()).body).toMatchObject({ trainees: 1, inFunnel: null });
  });
  it('home: the trainee and the card past row 1,000 are there', async () => {
    club(); funnel();
    const { body } = await asked.home();
    expect(body.funnel.live).toBe(1);
    expect(body.month.joined).toBe(1);
  });
  it('home: a later page of the club that failed is an error; of the cards, no funnel and its name in `missing`', async () => {
    club(); later = 'athletes';
    expect((await asked.home()).status).toBe(500);
    later = null; funnel(); later = 'academy_candidates';
    const { body } = await asked.home();
    expect(body).toMatchObject({ funnel: null });
    expect(body.missing).toContain('funnel');
  });
  it('the board: every card, every step and every coach past row 1,000', async () => {
    funnel();
    T().athletes.push(...many(1000, (i) => ath(`m${pad(i)}`)), ath('z-coach', { role: 'academy_coach' }));
    const { body } = await asked.candidates();
    expect(body.candidates.map((c: { id: string }) => c.id)).toContain('z-new');
    expect(body.events.map((e: { candidateId: string }) => e.candidateId)).toContain('z-new');
    expect(body.coaches.map((c: { id: string }) => c.id)).toEqual(['z-coach']);
  });
  it.each(['academy_candidates', 'academy_candidate_events'])('the board: a later page of %s that failed is an error', async (table) => {
    funnel(); later = table;
    expect((await asked.candidates()).status).toBe(500);
  });
  it('who an applicant already is: looked for in the whole club, and a failed page throws', async () => {
    club();
    expect((await readRosterForMatching(db.client as never)).map((a) => a.id)).toContain('z-trainee');
    fails = (q) => q.table === 'athletes';
    await expect(readRosterForMatching(db.client as never)).rejects.toMatchObject({ code: '57014' });
  });
});

it('who was reminded today: also past 1,000 mails', async () => {
  const now = new Date('2026-12-20T10:00:00Z');
  T().email_log.push(...many(1000, (i) => ({ id: `l${pad(i)}`, athlete_id: `m${pad(i)}`, template: 'entry_nudge', status: 'sent', created_at: '2026-12-20T08:00:00Z' })), { id: 'z', athlete_id: 'z-last', template: 'entry_nudge', status: 'sent', created_at: '2026-12-20T09:00:00Z' } as never);
  expect((await remindedToday(db.client as never, now)).athletes.has('z-last')).toBe(true);
});
