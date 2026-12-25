// The feedback thread opens for exactly the staff whose feedback LIST holds that runner, by
// every role held (primary or extra). Real scope helpers over fixture rows; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { staffAthleteScope } from '@/lib/academy/staff-scope';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';

let n = 0;
const db = createMemoryDb({
  schema: {
    athletes: ['id', 'email', 'role', 'name', 'avatar_url', 'coach_id', 'is_academy', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'pain', 'athlete_last_read_at', 'coach_last_read_at', 'created_at'],
    workout_feedback_messages: ['id', 'feedback_id', 'sender_athlete_id', 'body', 'created_at'],
  },
  defaults: { workout_feedback_messages: () => ({ id: `m${++n}`, created_at: new Date().toISOString() }) },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let caller: any = null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => {} }));

const RUNNERS = ['mine', 'theirs', 'club'];
const as = (role: string, extra: string[] = [], o: object = {}) => {
  const roles = heldRoles(role, extra);
  // The session address is not the row's (a synthetic Strava / Apple sign-in): the id decides.
  caller = { email: 'synthetic@strava.test', athleteId: 'me', role, roles, isStaff: holdsStaffRole(roles), isSuperUser: false, canApprove: false, ...o };
};
const get = async (id: string) => (await import('@/app/api/workout-feedback/[id]/messages/route')).GET(new Request('http://x'), { params: Promise.resolve({ id }) });
const post = async (id: string) => (await import('@/app/api/workout-feedback/[id]/messages/route')).POST(new Request('http://x', { method: 'POST', body: '{"body":"hi"}' }), { params: Promise.resolve({ id }) });

beforeEach(() => {
  for (const t of Object.values(db.tables)) t.length = 0;
  const row = (id: string, is_academy: boolean, academy_coach_id: string | null) => ({ id, email: `${id}@example.test`, role: 'runner', name: id, avatar_url: null, coach_id: COACH_ID, is_academy, academy_coach_id, academy_band_id: null, academy_pace_offset_sec: null });
  db.tables.athletes.push(row('mine', true, 'me'), row('theirs', true, 'someone'), row('club', false, null), row('me', false, null));
  for (const id of [...RUNNERS, 'me']) db.tables.workout_feedback.push({ id: `fb-${id}`, athlete_id: id, garmin_activity_id: null, athlete_last_read_at: null, coach_last_read_at: null });
});

describe.each([
  ['club coach', 'coach', [], RUNNERS],
  ['admin', 'admin', [], RUNNERS],
  ['runner with an extra coach role', 'runner', ['coach'], RUNNERS],
  ['academy coach who is also a club coach', 'academy_coach', ['coach'], RUNNERS],
  ['academy coach', 'academy_coach', [], ['mine']],
  ['runner with an extra academy coach role', 'runner', ['academy_coach'], ['mine']],
  ['academy manager', 'runner', ['academy_manager'], ['mine', 'theirs']],
  ['academy coach who is also a manager', 'academy_coach', ['academy_manager'], ['mine', 'theirs']],
] as Array<[string, string, string[], string[]]>)('%s', (_name, role, extra, open) => {
  it('opens the threads of the runners in their list; the rest are 404, nothing written', async () => {
    as(role, extra);
    const scope = await staffAthleteScope(db.client as never, caller);
    expect(RUNNERS.filter((r) => !scope || scope.has(r))).toEqual(open);
    for (const r of RUNNERS) {
      const want = open.includes(r) ? 200 : 404;
      expect((await get(`fb-${r}`)).status, `GET ${r}`).toBe(want);
      expect((await post(`fb-${r}`)).status, `POST ${r}`).toBe(want);
    }
    expect(db.tables.workout_feedback_messages.map((m) => m.feedback_id)).toEqual(open.map((r) => `fb-${r}`));
    for (const f of db.tables.workout_feedback) expect(!!f.coach_last_read_at, String(f.id)).toBe(open.includes(String(f.athlete_id)));
  });
  it('is the runner on their own thread', async () => {
    as(role, extra);
    expect((await (await get('fb-me')).json()).viewerSide).toBe('athlete');
  });
});

describe('runners', () => {
  it('read and answer their own thread, and are 403 on anyone else\'s', async () => {
    as('runner');
    expect((await get('fb-me')).status).toBe(200);
    expect((await post('fb-me')).status).toBe(200);
    expect((await get('fb-club')).status).toBe(403);
    expect((await post('fb-club')).status).toBe(403);
  });
  it('approving sign-ups is not a coaching role', async () => {
    as('runner', [], { canApprove: true });
    expect((await get('fb-club')).status).toBe(403);
  });
  it('a super user opens every thread', async () => {
    as('runner', [], { isSuperUser: true });
    for (const r of RUNNERS) expect((await get(`fb-${r}`)).status).toBe(200);
  });
});
