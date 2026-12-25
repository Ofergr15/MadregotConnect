import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads } from './helpers/failing-reads';
import { COACH_ID } from '@/lib/constants';

/**
 * Who coaches whom could not be read: that is "not known". It used to read as "no coach" or "not your trainee": a second
 * coach was refused or got a list without their trainees, and a trainee was counted as waiting for a coach. A coach the
 * trainee's own row names is known, and goes on as usual.
 */

let fails: (table: string) => boolean = () => false;
let db = createMemoryDb({ schema: {} });
const client = () => failingReads(db.client, (t) => fails(t)) as never;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client() }));

const pushes: Array<Record<string, unknown>> = [];
const staff: Array<Record<string, unknown>> = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: Record<string, unknown>) => { pushes.push(o); return { subscriptions: 1, delivered: 1 }; } }));
vi.mock('@/lib/notifications/staff', () => ({
  academyManagerIds: async () => ['mgr'],
  notifyStaff: async (o: Record<string, unknown>) => { staff.push(o); return { recipients: 1, sent: 1 }; },
}));
let who: Record<string, unknown> = {};
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: who }),
  requireStaffCaller: async () => ({ denied: null, caller: who }),
}));

const { coachIdsOf } = await import('@/lib/academy/trainee-coaches');

const LINKS = 'academy_trainee_coaches';
const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'gender', 'status', 'role', 'extra_roles', 'is_super_user', 'approved', 'group_id', 'is_academy',
    'academy_coach_id', 'academy_band_id', 'academy_joined_on'],
  [LINKS]: ['athlete_id', 'coach_id', 'since', 'created_at'],
  academy_candidates: ['id', 'name', 'source', 'athlete_id', 'archived_at', 'created_at'],
  academy_candidate_events: ['candidate_id', 'stage', 'occurred_at'],
  academy_test_invitations: ['id', 'athlete_id', 'status', 'created_at'],
  app_settings: ['key', 'value'],
};
const coach = (athleteId: string) => ({ athleteId, isStaff: true, isSuperUser: false, role: 'academy_coach', roles: ['academy_coach'], email: '' });
const manager = { ...coach('mgr'), role: 'admin', roles: ['admin'], isSuperUser: true };

function seed(schema = SCHEMA) {
  db = createMemoryDb({ schema });
  const person = (o: Record<string, unknown>) => ({
    coach_id: COACH_ID, avatar_url: null, gender: null, status: 'active', role: 'runner', extra_roles: null, is_super_user: false, approved: true,
    group_id: null, is_academy: false, academy_coach_id: null, academy_band_id: null, academy_joined_on: null, ...o,
  });
  db.tables.athletes.push(
    person({ id: 'dana', name: 'Dana', role: 'academy_coach' }), person({ id: 'noa', name: 'Noa', role: 'academy_coach' }),
    // Dana is the first coach and Noa the second; the other one has only a row in the table.
    person({ id: 't1', name: 'Yoav', is_academy: true, academy_coach_id: 'dana' }),
    person({ id: 't2', name: 'Gil', is_academy: true }),
  );
  if (schema[LINKS]) {
    db.tables[LINKS].push(
      { athlete_id: 't1', coach_id: 'dana', since: '2026-01-01', created_at: '2026-01-01' }, { athlete_id: 't1', coach_id: 'noa', since: '2026-03-01', created_at: '2026-03-01' },
      { athlete_id: 't2', coach_id: 'noa', since: '2026-03-01', created_at: '2026-03-01' },
    );
  }
}

beforeEach(() => {
  seed();
  fails = () => false;
  pushes.length = 0; staff.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
const unread = () => { fails = (t) => t === LINKS; };
const url = (path: string) => new Request(`http://x/api/academy/${path}`);

describe('one trainee', () => {
  it('a coach who is among the ones that were read does not wait for the rest', async () => {
    unread();
    expect(await coachIdsOf(client(), 't1', 'dana', { orThrow: true, unless: 'dana' })).toEqual(['dana']);
    expect(await coachIdsOf(client(), 't1', undefined, { orThrow: true, unless: 'dana' })).toEqual(['dana']);
    await expect(coachIdsOf(client(), 't1', 'dana', { orThrow: true, unless: 'noa' })).rejects.toBeTruthy();
    await expect(coachIdsOf(client(), 't2', null, { orThrow: true, unless: null })).rejects.toBeTruthy();
  });

  it('before migration 135 there is no table: one coach each, and no error', async () => {
    const { [LINKS]: _drop, ...rest } = SCHEMA;
    seed(rest);
    expect(await coachIdsOf(client(), 't1', undefined, { orThrow: true, unless: 'noa' })).toEqual(['dana']);
  });

  it('the races: the first coach goes on, the second gets an error and is not refused', async () => {
    const { resolveRaceSeat } = await import('@/lib/packs/race-access-server');
    expect(await resolveRaceSeat(client(), coach('noa') as never, 't1')).toBeTruthy();
    expect(await resolveRaceSeat(client(), coach('dana') as never, 't2')).toBeNull();
    unread();
    expect(await resolveRaceSeat(client(), coach('dana') as never, 't1')).toBeTruthy();
    await expect(resolveRaceSeat(client(), coach('noa') as never, 't1')).rejects.toBeTruthy();
  });

  it('the conversation: the second coach gets "try again", not "forbidden", and another coach is still refused', async () => {
    const { POST } = await import('@/app/api/academy/threads/read/route');
    const open = (as: string, athleteId: string) => {
      who = coach(as);
      return POST(new Request('http://x/api/academy/threads/read', { method: 'POST', body: JSON.stringify({ athleteId }) }));
    };
    expect((await open('dana', 't2')).status).toBe(403);
    unread();
    expect((await open('noa', 't1')).status).toBe(500);
  });
});

describe('the lists of a coach', () => {
  it.each([
    ['test-invitation/board', () => import('@/app/api/academy/test-invitation/board/route')],
    ['threads/inbox', () => import('@/app/api/academy/threads/inbox/route')],
  ])('%s: an error, not a list without their trainees', async (path, load) => {
    who = coach('noa');
    const { GET } = await load();
    unread();
    expect((await GET(url(path))).status).toBe(500);
  });

  it('a round of tests is not refused as "not your trainees"', async () => {
    who = coach('noa');
    const { POST } = await import('@/app/api/academy/test-round/route');
    unread();
    const res = await POST(new Request('http://x/api/academy/test-round', {
      method: 'POST', body: JSON.stringify({ athleteIds: ['t1'], slots: [new Date(Date.now() + 86_400_000).toISOString()] }),
    }));
    expect(res.status).toBe(500);
  });
});

describe('the feature switch', () => {
  const asManager = { ...coach('mgr'), role: 'academy_manager', roles: ['academy_manager'] };
  it('not read is an error only for a coach whose answer hangs on it', async () => {
    const { athleteToggleFacts, managedAthletes } = await import('@/lib/features/manage-server');
    unread();
    expect(await athleteToggleFacts(client(), coach('dana') as never, 't1')).toEqual({ isAcademy: true, coachedByCaller: true });
    await expect(athleteToggleFacts(client(), coach('noa') as never, 't1')).rejects.toBeTruthy();
    for (const c of [manager, asManager]) expect(await athleteToggleFacts(client(), c as never, 't2')).toMatchObject({ isAcademy: true });
    // A club runner has no academy coach to ask about.
    expect(await athleteToggleFacts(client(), { ...coach('noa'), role: 'coach', roles: ['coach'] } as never, 'dana')).toEqual({ isAcademy: false, coachedByCaller: true });
    await expect(managedAthletes(client(), coach('noa') as never, 'feedback_pain')).rejects.toBeTruthy();
    expect((await managedAthletes(client(), asManager as never, 'feedback_pain')).athletes.map((a) => a.id).sort()).toEqual(['t1', 't2']);
  });
});

describe('what people are told', () => {
  it('a new trainee with a second-table coach only: the managers hear that they joined, not that they have no coach', async () => {
    const { notifyTraineeJoined } = await import('@/lib/academy/loop-notify');
    unread();
    await notifyTraineeJoined(client(), 't2');
    expect(staff).toEqual([]);
    expect(pushes.map((p) => p.athleteId)).toEqual(['mgr']);
  });

  it('the manager: an error, not "one more trainee without a coach"', async () => {
    who = manager;
    const { GET } = await import('@/app/api/academy/summary/route');
    expect(await (await GET(url('summary'))).json()).toMatchObject({ trainees: 2, unpaired: 0 });
    unread();
    expect((await GET(url('summary'))).status).toBe(500);
  });

  it('two coaches for a new trainee: "try again", not "paste migration 135 first"', async () => {
    const { runBulk } = await import('@/lib/academy/manage-server');
    const { parseBulk } = await import('@/lib/academy/manage');
    const req = parseBulk({ action: 'add', athleteIds: ['t1'], coachIds: ['dana', 'noa'] });
    if (typeof req === 'string') throw new Error(req);
    unread();
    expect((await runBulk(req, manager as never)).status).toBe(503);
  });

  it('nobody leaves the shared chat over it', async () => {
    const { academyThreadRoster } = await import('@/lib/academy/thread-server');
    expect(await academyThreadRoster(client(), 't1')).toMatchObject({ complete: true });
    unread();
    const r = await academyThreadRoster(client(), 't1');
    expect(r.complete).toBe(false);
    expect(r.ids).toContain('dana');
  });
});
