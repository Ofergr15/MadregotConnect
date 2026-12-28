import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { clearYouthCache } from '@/lib/youth/world';

/**
 * `GET /api/academy/members`: since when an injury is marked, and who the injury list may hold (`injury_staff_only`). Synthetic
 * people: `dana` coaches all but `other` (guy's), and guy covers for her when a test says so.
 */

type Row = Record<string, any>;
let db: ReturnType<typeof createMemoryDb>;
let down: (q: { table: string; op: string; columns?: unknown }) => boolean = () => false;
let caller: Row = {};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }), requireStaffCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ packCapacity: 20 }) }));
vi.mock('@/lib/academy/report', async (o) => ({ ...(await o<object>()), computeAcademyWeekAdherence: async () => ({ athletes: [] }) }));
const { GET } = await import('@/app/api/academy/members/route');

const as = (id: string, role = 'academy_coach') => { caller = { athleteId: id, role, roles: [role], isStaff: true, isSuperUser: false, email: `${id}@x.test` }; };
const on = (feature: string) => db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled: true });
const get = async () => (await GET(new Request('http://x/api/academy/members'))).json();
const said = (m: Row | undefined) => m && Object.fromEntries(['availability', 'injuryListed', 'injurySince'].filter((k) => k in m).map((k) => [k, m[k]]));
const of = (a: Row, id: string, list = 'members') => said((a[list] ?? []).find((m: Row) => m.athleteId === id));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2027-01-11T10:00:00Z'));
  vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
  down = () => false; clearYouthCache();
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'email', 'avatar_url', 'gender', 'status', 'role', 'approved', 'group_id', 'garmin_auth', 'has_garmin', 'strava_auth', 'has_strava', 'is_academy', 'created_at',
        'academy_coach_id', 'academy_joined_on', 'academy_band_id', 'academy_pace_offset_sec', 'last_seen_at', 'extra_roles', 'coach_id', 'groups', 'academy_track', 'is_youth', 'is_super_user',
        'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason', 'birth_date', 'notification_prefs'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile', 'active'],
      athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'strava_activity_id', 'activity_name', 'distance', 'duration', 'start_time', 'activity_type', 'perceived_rpe', 'perceived_feel'],
      benchmark_results: ['id', 'coach_id', 'status'], weekly_plans: ['athlete_id', 'week_start_date', 'parsed_workouts'], academy_tests: ['athlete_id', 'status'],
      app_settings: ['key', 'value', 'updated_at'], feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'], groups: ['id', 'name'],
      pain_reports: ['id', 'athlete_id', 'status', 'created_at', 'edited_at'], pain_checkins: ['id', 'report_id', 'created_at'],
      workout_feedback: ['id', 'athlete_id', 'created_at'], academy_candidates: ['id', 'athlete_id'], academy_characterizations: ['candidate_id', 'limitations'],
    },
    fail: (q) => (down(q as never) ? { code: '57014', message: 'timeout' } : null),
  });
  const p = (id: string, more: Row = {}) => db.tables.athletes.push({ id, name: `N ${id}`, email: `${id}@x.test`, coach_id: COACH_ID, role: 'runner', extra_roles: [], approved: true, status: 'active', is_academy: false, is_youth: false, is_super_user: false,
    birth_date: '1990-01-01', availability: 'active', availability_set_by: null, availability_since: null, ...more });
  // 22:30Z is already the next day in Israel.
  const hurt = { is_academy: true, academy_coach_id: 'dana', availability: 'injured', availability_set_by: 'coach', availability_since: '2027-01-03T22:30:00.000Z' };
  p('boss', { extra_roles: ['academy_manager'] });
  for (const c of ['dana', 'guy']) p(c, { role: 'academy_coach' });
  p('net', hurt);
  p('well', { is_academy: true, academy_coach_id: 'dana' });
  p('undated', { ...hurt, availability_since: null });
  p('break', { ...hurt, availability: 'paused' });
  p('young', { ...hurt, is_youth: true });
  p('born', { ...hurt, birth_date: '2008-05-05' });
  p('member21', { ...hurt, extra_roles: ['u21'] });
  p('other', { ...hurt, academy_coach_id: 'guy' });
  as('dana');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the switch is off', () => {
  it('the answer is the one before this change, for the coach, the manager and whoever covers', async () => {
    const all: unknown[] = [];
    for (const [id, role] of [['dana', 'academy_coach'], ['guy', 'academy_coach'], ['boss', 'academy_manager']]) { as(id, role); all.push(await get()); }
    on('coach_cover');
    db.tables.app_settings = [{ key: 'academy_coach_cover', updated_at: null, value: JSON.stringify([{ coachId: 'dana', byId: 'guy', from: '2027-01-10', to: '2027-01-12', setBy: 'boss', setAt: '2027-01-05T10:00:00.000Z' }]) }];
    as('guy'); all.push(await get());
    const text = JSON.stringify(all);
    if (process.env.OFF_ANSWER) (await import('node:fs')).writeFileSync(process.env.OFF_ANSWER, text);
    expect(text).toContain('"net"');
    expect(text).not.toMatch(/injuryListed|injurySince|injuryListUnread/);
  });
});

describe('the switch is on', () => {
  beforeEach(() => { on('injury_staff_only'); });
  it('a coach gets the day it was marked, in Israel, for their own trainees', async () => {
    const a = await get();
    expect(of(a, 'net')).toEqual({ availability: 'injured', injuryListed: true, injurySince: '2027-01-04' });
    expect(of(a, 'well')).toEqual({ injuryListed: true });
    expect(of(a, 'undated')).toEqual({ availability: 'injured', injuryListed: true });
    expect(of(a, 'break')).toEqual({ availability: 'paused', injuryListed: true });
    expect(of(a, 'other')).toBeUndefined();
  });
  it('under 21, by the youth mark, the birth date or the membership: neither, and no word of why', async () => {
    for (const [id, role] of [['dana', 'academy_coach'], ['boss', 'academy_manager']]) {
      as(id, role); const a = await get();
      for (const u of ['young', 'born', 'member21']) expect(of(a, u)).toEqual({ availability: 'injured' });
    }
  });
  it('whoever runs the academy: everybody else', async () => {
    as('boss', 'academy_manager');
    expect(of(await get(), 'other')).toEqual({ availability: 'injured', injuryListed: true, injurySince: '2027-01-04' });
  });
  it('whoever covers gets neither for those they cover', async () => {
    on('coach_cover');
    db.tables.app_settings = [{ key: 'academy_coach_cover', updated_at: null, value: JSON.stringify([{ coachId: 'dana', byId: 'guy', from: '2027-01-10', to: '2027-01-12', setBy: 'boss', setAt: '2027-01-05T10:00:00.000Z' }]) }];
    as('guy'); const a = await get();
    expect(of(a, 'net', 'covered')).toEqual({ availability: 'injured' });
    expect(of(a, 'other')).toEqual({ availability: 'injured', injuryListed: true, injurySince: '2027-01-04' });
  });
  it('the ages were not read: nobody is listed, and the answer says so', async () => {
    down = (q) => q.table === 'athletes' && String(q.columns ?? '').replace(/\s/g, '').startsWith('id,birth_date');
    const a = await get();
    expect(a.injuryListUnread).toBe(true);
    expect(of(a, 'net')).toEqual({ availability: 'injured' });
  });
});
