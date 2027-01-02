import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

/**
 * GET /api/academy/candidates: a part that could not be read is named in `notRead`. Without it a form that was not read
 * looks like one nobody filled. The coaches are not a part: when they could not be read, the whole answer is an error.
 */

let as = ['runner', 'academy_manager'];
let fails: (q: QueryLog) => boolean = () => false;
const db = createMemoryDb({
  schema: {
    academy_candidates: ['id', 'name', 'email', 'phone', 'source', 'goal', 'athlete_id', 'archived_at', 'archived_reason', 'created_at', 'invited_at', 'accepted_at', 'intake'],
    academy_candidate_events: ['id', 'candidate_id', 'stage', 'occurred_at', 'recorded_by', 'note', 'created_at'],
    athletes: ['id', 'coach_id', 'name', 'email', 'phone', 'role', 'extra_roles', 'is_academy', 'approved', 'status', 'onboarding_status', 'academy_coach_id', 'academy_band_id', 'academy_intake', 'strava_auth', 'created_at'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    academy_bands: ['id', 'name', 'band_number', 'active', 'goal', 'pace_profile'],
    academy_settings: ['coach_id', 'settings'],
    email_log: ['id', 'template', 'status', 'created_at', 'error_message', 'candidate_id', 'athlete_id'],
  },
  fail: (q) => (fails(q) ? { code: '57014', message: 'canceling statement due to statement timeout' } : null),
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({
    denied: null,
    caller: { email: 'm@example.com', athleteId: 'mgr', role: 'runner', roles: as, isStaff: true, isSuperUser: false },
  }),
}));

const { GET } = await import('@/app/api/academy/candidates/route');
const board = async () => {
  const res = await GET(new Request('http://x/api/academy/candidates'));
  expect(res.status).toBe(200);
  return res.json();
};

const AT = '2026-12-01T08:00:00Z';
beforeEach(() => {
  fails = () => false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const person = { coach_id: COACH_ID, approved: true, status: 'active', created_at: AT };
  db.tables.athletes = [
    { ...person, id: 'dana', name: 'Dana Levi', role: 'academy_coach' },
    { ...person, id: 't1', name: 'Noa Barak', role: 'academy_user', is_academy: true, academy_coach_id: 'dana' },
  ];
  db.tables.academy_trainee_coaches = [{ athlete_id: 't1', coach_id: 'dana' }];
  db.tables.academy_candidates = [{ id: 'c1', name: 'Noa Barak', source: 'instagram', athlete_id: 't1', created_at: AT, intake: { goal: 'half' } }];
  db.tables.email_log = [{ id: 'e1', template: 'invite', status: 'sent', created_at: AT, candidate_id: 'c1' }];
});

describe('a part that was not read is named', () => {
  it('everything read: the card has it all, and nothing is said', async () => {
    const body = await board();
    expect(body).not.toHaveProperty('notRead');
    expect(body.multiCoach).toBe(true);
    expect(body.candidates[0]).toMatchObject({ intake: { goal: 'half' }, coachName: 'Dana Levi', coachIds: ['dana'], emails: [{ id: 'e1' }] });
    expect(body.coaches).toEqual([{ id: 'dana', name: 'Dana Levi', trainees: 1 }]);
  });

  const columns = (q: QueryLog) => q.columns ?? '';
  it.each<[string, (q: QueryLog) => boolean]>([
    ['mails', (q) => q.table === 'email_log'],
    ['forms', (q) => q.table === 'academy_candidates' && columns(q) === 'id, intake'],
    ['forms', (q) => q.table === 'athletes' && columns(q) === 'id, academy_intake, academy_band_id, academy_track'],
    ['coachNames', (q) => q.table === 'athletes' && columns(q) === 'id, name'],
    ['packs', (q) => q.table === 'academy_bands'],
    ['matches', (q) => q.table === 'athletes' && columns(q).includes('onboarding_status')],
  ])('%s', async (part, when) => {
    fails = when;
    const body = await board();
    expect(body.notRead).toEqual([part]);
    // Whatever else was not read, the card keeps its coaches: the accept sheet starts from them and replaces the set.
    expect(body.candidates).toMatchObject([{ coachIds: ['dana'] }]);
  });

  it("the coaches, a card's own or the ones to choose from: an error, because accepting replaces the whole set", async () => {
    for (const when of [
      (q: QueryLog) => q.table === 'academy_trainee_coaches',
      (q: QueryLog) => q.table === 'athletes' && columns(q) === 'id, academy_coach_id',
      (q: QueryLog) => q.table === 'athletes' && columns(q).includes('extra_roles'),
    ]) {
      fails = when;
      expect((await GET(new Request('http://x/api/academy/candidates'))).status).toBe(500);
    }
  });

  it('how many trainees a coach has: no number, and not 0', async () => {
    db.tables.academy_candidates[0].athlete_id = null; // no card asks for its own coaches
    fails = (q) => q.table === 'academy_trainee_coaches';
    const body = await board();
    expect(body.notRead).toEqual(['coachLoad']);
    // Whether several coaches can be picked is not known either: left out, never "one only".
    expect(body).not.toHaveProperty('multiCoach');
    expect(body.coaches).toEqual([{ id: 'dana', name: 'Dana Levi' }]);
  });

  it('a mail log that is not there yet is no mails, as before', async () => {
    delete db.tables.email_log; // put back by beforeEach
    expect(await board()).not.toHaveProperty('notRead');
  });
});

describe('another address asked for in the form after the accept', () => {
  const ask = (note: string | null) => { db.tables.academy_candidate_events = [
    { id: 'v1', candidate_id: 'c1', stage: 'form', occurred_at: AT, note: 'x' }, { id: 'v2', candidate_id: 'c1', stage: 'asked_address', occurred_at: AT, note }]; };
  beforeEach(() => { Object.assign(db.tables.academy_candidates[0], { email: 'noa@example.com' }); db.tables.athletes[1].email = 'noa@example.com'; });

  it('is on the card and is not one of its steps', async () => {
    ask('new@example.com');
    const body = await board();
    expect(body.candidates[0]).toMatchObject({ email: 'noa@example.com', askedEmail: { email: 'new@example.com', at: AT } });
    expect(body.events.map((e: { stage: string }) => e.stage)).toEqual(['form']);
  });

  it("goes once it is the card's or the account's address, or was erased", async () => {
    ask('noa@example.com');
    expect((await board()).candidates[0]).not.toHaveProperty('askedEmail');
    ask(null);
    expect((await board()).candidates[0]).not.toHaveProperty('askedEmail');
    ask('new@example.com'); db.tables.athletes[1].email = 'New@example.com';
    expect((await board()).candidates[0]).not.toHaveProperty('askedEmail');
  });
});

describe('where to put them (recommendation)', () => {
  const TEAMS = 'שילוב של תכנית און ליין עם מפגשים פיזיים', ONLINE = 'רק תכנית אימון און ליין ומעקב';
  const card = (id: string, intake: object, more: object = {}) => ({ id, name: id, source: 'form', athlete_id: null, created_at: AT, accepted_at: null, archived_at: null, intake, ...more });
  const half = { bestDistance: 'half', bestSeconds: 5900 };
  beforeEach(() => {
    as = ['runner', 'academy_manager'];
    db.tables.academy_bands = [{ id: 'p', name: 'A1', band_number: 10, active: true, goal: 'מרתון עד 3:40', pace_profile: { coachId: 'dana' } }];
    db.tables.academy_settings = [{ coach_id: COACH_ID, settings: { onlineCoachId: 'dana' } }];
    db.tables.academy_candidates = [card('teams', { focus: TEAMS, ...half }), card('online', { focus: ONLINE }), card('in', { focus: TEAMS, ...half }, { accepted_at: AT })];
  });
  const byId = async () => new Map(((await board()).candidates as Array<{ id: string; recommendation?: unknown }>).map((c) => [c.id, c]));

  it('the pack with its coach, the fixed coach of ONLINE, and nothing for whoever is in', async () => {
    const got = await byId();
    expect(got.get('teams')?.recommendation).toMatchObject({ kind: 'pack', packId: 'p', packTitle: 'A1', coachId: 'dana', coachName: 'Dana Levi' });
    expect(got.get('online')?.recommendation).toMatchObject({ kind: 'coach', coachId: 'dana', packId: null });
    expect(got.get('in')).not.toHaveProperty('recommendation');
  });
  it('something it rests on was not read: left out, and the board still answers', async () => {
    for (const table of ['academy_settings', 'academy_bands']) {
      fails = (q) => q.table === table;
      expect((await byId()).get('teams')).not.toHaveProperty('recommendation');
    }
  });
  it('a coach who does not run the academy gets nothing of the board', async () => {
    as = ['academy_coach'];
    expect((await GET(new Request('http://x/api/academy/candidates'))).status).toBe(403);
  });
});
