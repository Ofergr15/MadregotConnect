import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * Somebody who was never let in, on the four lists the whole staff reads: /api/athletes, /api/admin/people, /api/admin/users,
 * /api/athletes/[id]/public (lib/admin/not-let-in.ts), and somebody removed before they were let in, in the entry queue.
 * Behind `waiting_names_guarded`. The real handlers on an in-memory database; synthetic people only.
 */
let db: ReturnType<typeof createMemoryDb>;
let broken: string | null = null;
let packReads: number | null = null;
function packsRead() {
  const q = { select: () => q, eq: () => q, order: async () => {
    packReads = (packReads ?? 0) + 1;
    return { data: [{ id: 'g1', name: 'Pack', pace_profile: null, created_at: '2026-01-01', athletes: db.tables.athletes.map((a) => ({ ...a })) }], error: null };
  } };
  return q;
}
let caller: Record<string, unknown>;
vi.mock('@/lib/supabase/server', () => ({
  // The packs with their people inside: the one read here that the in-memory database does not do.
  createServerClient: () => ({ from: (t: string) => (t === 'groups' && packReads !== null ? packsRead() : db.client.from(t)) }),
}));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<typeof import('@/lib/auth-session')>()), requireSession: async () => ({ ok: true, user: caller }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  requireStaffCaller: async () => ({ denied: null, caller }),
  requireCallerForAthlete: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<typeof import('@/lib/maintenance')>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<typeof import('@/lib/push')>()), pushReach: async () => new Map() }));

const { clearYouthCache } = await import('@/lib/youth/world');
const roster = await import('@/app/api/athletes/route');
const people = await import('@/app/api/admin/people/route');
const users = await import('@/app/api/admin/users/route');
const profile = await import('@/app/api/athletes/[id]/public/route');
const connections = await import('@/app/api/athletes/[id]/connections/route');
const core = await import('@/app/api/admin/core-runners/route');
const source = await import('@/app/api/admin/athlete-source/route');
const packMoves = await import('@/app/api/admin/group-change-requests/route');
const packs = await import('@/app/api/groups/route');
const stats = await import('@/app/api/dashboard/stats/route');
const matches = await import('@/app/api/plans/[planId]/matches/route');
const runs = await import('@/app/api/garmin/sync-activities/route');
const checkins = await import('@/app/api/attendance/checkins/route');
const feedback = await import('@/app/api/workout-feedback/route');
const season = await import('@/app/api/admin/season/next/route');
const toggles = await import('@/app/api/features/[feature]/enablements/route');
const queue = await import('@/app/api/admin/entry-queue/route');

const MEMBER = 'a-member', CLUB = 'a-club', ACADEMY = 'a-academy', YOUNG = 'a-young', GONE = 'a-gone', COACH = 'a-coach';
const PIC = 'https://pics.example/x.jpg';
const row = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, coach_id: COACH_ID, name, email: `${id}@example.com`, status: 'active', role: 'runner', extra_roles: [], is_super_user: false, approved: false,
  avatar_url: PIC, is_academy: false, is_youth: false, created_at: '2026-12-01T08:00:00Z', garmin_auth: null, strava_auth: null, group_id: null, ...over,
});
const base = { athleteId: 'me', email: 'me@example.com', isStaff: true, isSuperUser: false, canApprove: false, role: 'coach', roles: ['coach'] };
const WHO = {
  coach: base,
  manager: { ...base, roles: ['coach', 'academy_manager'] },
  approver: { ...base, canApprove: true },
  admin: { ...base, role: 'admin', roles: ['admin'], canApprove: true },
  superUser: { ...base, isSuperUser: true },
  runner: { ...base, isStaff: false, role: 'runner', roles: ['runner'] },
} as const;

const ACTIVITY_COLUMNS = ['duration', 'moving_duration', 'max_hr', 'calories', 'elevation_gain', 'start_lat', 'start_lng', 'end_lat', 'end_lng', 'avg_cadence', 'avg_stride_length',
  'vo2max', 'lap_count', 'location_name', 'has_polyline', 'splits', 'created_at', 'gps_points'];
const flag = (feature: string, scope_type: string, scope_id: string) => ({ feature, scope_type, scope_id, enabled: true, set_by: null, set_at: null });
const on = () => db.tables.feature_enablements.push(flag('waiting_names_guarded', 'club', '*'));
const listed = () => db.tables.feature_enablements.push(flag('inquiries_access', 'athlete', 'me'));

beforeEach(() => {
  clearYouthCache(); broken = null; packReads = null; caller = WHO.coach;
  const athlete = [...Object.keys(row('x', 'x')), 'data_source', 'strava_enabled', 'onboarding_status', 'garmin_last_sync_at', 'strava_last_sync_at', 'pending_group_id',
    'pending_group_from', 'last_seen_at', 'onboarding_completed_at', 'is_core_runner', 'phone', 'birth_date', 'gender', 'shirt_size', 'shoe_size', 'pants_size', 'tights_size',
    'socks_size', 'approved_at', 'academy_band_id', 'academy_coach_id', 'is_test_account', 'active_shoe_id', 'removed_at', 'strava_athlete_id'];
  db = createMemoryDb({
    schema: {
      athletes: athlete, groups: ['id', 'name', 'coach_id'], athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type', 'activity_name', 'distance', 'average_pace', 'average_hr', 'garmin_activity_id', ...ACTIVITY_COLUMNS],
      push_subscriptions: ['id', 'athlete_id', 'created_at', 'last_success_at'], scheduled_notifications: ['id', 'audience_id', 'audience_type', 'status', 'last_sent_at'],
      client_events: ['id', 'athlete_id', 'message', 'created_at', 'kind'], feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      group_change_requests: ['id', 'athlete_id', 'from_group_id', 'to_group_id', 'note', 'status', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'week_start_date', 'status', 'created_at', 'parsed_workouts'], workout_deliveries: ['id', 'athlete_id', 'status'],
      activity_plan_matches: ['id', 'activity_id', 'athlete_id', 'weekly_plan_id', 'workout_key', 'group_number', 'match_method', 'score'],
      practice_checkins: ['athlete_id', 'group_id', 'checked_in_at', 'session_date'], practice_presence: ['athlete_id', 'present', 'group_label', 'marked_at', 'week_start', 'day'],
      workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'coach_reply', 'coach_reply_at', 'coach_reply_by', 'created_at', 'athlete_last_read_at', 'coach_last_read_at'],
      workout_feedback_messages: ['id', 'feedback_id', 'sender_athlete_id', 'body', 'created_at'], academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      seasons: ['id', 'name', 'starts_on', 'ends_on', 'status', 'opened_at'], season_answers: ['season_id', 'athlete_id', 'answer'], coaches: ['id', 'name'],
      feature_enablement_audit: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'previous', 'set_by', 'set_by_name', 'set_at'],
      athlete_follows: ['follower_id', 'followee_id'],
      signup_requests: ['id', 'athlete_id', 'email', 'notify_email', 'status', 'source', 'created_at', 'group_id', 'full_name', 'intake'], u21_registrations: ['id', 'email'],
    },
    fail: (q) => (q.table === broken ? { code: '57014', message: 'timeout' } : null),
  });
  db.tables.athletes.push(
    row(MEMBER, 'Member', { approved: true }), row(CLUB, 'Club Waits'), row(ACADEMY, 'Academy Waits', { is_academy: true }),
    row(YOUNG, 'Young Waits', { is_youth: true }), row(GONE, 'Gone Early', { status: 'removed' }), row(COACH, 'New Coach', { role: 'coach' }),
  );
});

type Seen = Record<string, { name: string; email?: string | null; avatarUrl?: string | null }>;
const byId = (list: Array<{ id: string; name: string }>): Seen => Object.fromEntries(list.map((x) => [x.id, x]));
const req = new Request('http://x/api');
const LISTS: Record<string, () => Promise<Seen>> = {
  roster: async () => byId((await (await roster.GET(req)).json()).athletes),
  people: async () => byId((await (await people.GET(req)).json()).people),
  users: async () => byId((await (await users.GET(req)).json()).users),
  profile: async () => {
    const out: Seen = {};
    for (const id of [MEMBER, CLUB, ACADEMY, YOUNG, GONE, COACH]) {
      const res = await profile.GET(req, { params: Promise.resolve({ id }) });
      if (res.status === 200) out[id] = await res.json(); else expect(res.status).toBe(404);
    }
    return out;
  },
};
const names = (s: Seen) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.name]));

describe.each(Object.keys(LISTS))('%s', (list) => {
  const read = LISTS[list];
  const everybody = { [MEMBER]: 'Member', [CLUB]: 'Club Waits', [ACADEMY]: 'Academy Waits', [YOUNG]: 'Young Waits', [COACH]: 'New Coach' };
  const removed = list === 'people' ? {} : { [GONE]: 'Gone Early' };   // that list never had them

  it('the switch off (no row, no table): every staff member reads what they read before', async () => {
    expect(names(await read())).toEqual({ ...everybody, ...removed });
    db.tables.feature_enablements.push(flag('waiting_names_guarded', 'athlete', 'me'), flag('waiting_names_guarded', 'role', 'coach'));
    expect(names(await read()), 'only the club row counts').toEqual({ ...everybody, ...removed });
  });

  it('on: a coach gets a dash with no mail or picture, the row stays, and approved members and staff are as they were', async () => {
    on();
    const got = await read();
    expect(names(got)).toEqual({ ...everybody, [CLUB]: '—', [ACADEMY]: '—', [YOUNG]: '—' });
    for (const id of [CLUB, ACADEMY, YOUNG]) expect([got[id].email ?? null, got[id].avatarUrl ?? null]).toEqual([null, null]);
    if (list === 'roster') expect(got[MEMBER].email).toBe(`${MEMBER}@example.com`);
    if (list === 'people' || list === 'profile') expect(got[MEMBER].avatarUrl).toBe(PIC);
  });

  it('on: an approver keeps every name; an admin and the super user also whoever was removed', async () => {
    on();
    caller = WHO.approver;
    expect(names(await read())).toEqual(everybody);
    for (const who of ['admin', 'superUser'] as const) { caller = WHO[who]; expect(names(await read())).toEqual({ ...everybody, ...removed }); }
  });

  it('on: the academy manager keeps the academy applicants; whoever is on the list keeps all but under 21', async () => {
    on();
    caller = WHO.manager;
    expect(names(await read())).toEqual({ ...everybody, [CLUB]: '—', [YOUNG]: '—' });
    caller = WHO.coach; listed();
    expect(names(await read())).toEqual({ ...everybody, [YOUNG]: '—' });
    // Under 21 by the address left on the request alone.
    db.tables.signup_requests.push({ id: 'r1', athlete_id: CLUB, email: 'x@example.com', notify_email: 'Teen@example.com', status: 'pending' });
    db.tables.u21_registrations.push({ id: 'u1', email: 'teen@example.com' });
    expect(names(await read())).toEqual({ ...everybody, [CLUB]: '—', [YOUNG]: '—' });
  });

  it('on: the caller always sees themselves', async () => {
    on();
    caller = { ...WHO.coach, athleteId: CLUB };
    expect((await read())[CLUB].name).toBe('Club Waits');
  });

  it('what was not read hides: the switch, and who is under 21', async () => {
    broken = 'feature_enablements';
    expect(names(await read())[CLUB]).toBe('—');
    broken = null; on(); listed();
    for (const t of ['u21_registrations', 'signup_requests']) { broken = t; clearYouthCache(); expect([t, names(await read())[CLUB]]).toEqual([t, '—']); }
  });
});

it('a runner: nobody who waits, with the switch off or on, and the switch is not even asked', async () => {
  caller = { ...WHO.runner, athleteId: MEMBER };
  expect(names(await LISTS.roster())).toEqual({ [MEMBER]: 'Member' });
  on(); broken = 'feature_enablements';
  expect(names(await LISTS.roster())).toEqual({ [MEMBER]: 'Member' });
});

it('the entry queue: removed before they were let in, only for whoever can put them back', async () => {
  const ids = async () => ((await (await queue.GET(req)).json()).members as Array<{ id: string }>).map((m) => m.id);
  expect(await ids()).toContain(GONE);
  on();
  for (const who of ['coach', 'approver'] as const) {
    caller = WHO[who];
    const got = await ids();
    expect(got).not.toContain(GONE);
    expect(got).toEqual(expect.arrayContaining([CLUB, ACADEMY, YOUNG, MEMBER]));
  }
  caller = WHO.admin;
  expect(await ids()).toContain(GONE);
});

/** The other staff answers with a name in them, through `hideWaiting`: one coach, before and after. */
describe('the other staff answers', () => {
  const waits = [CLUB, ACADEMY, YOUNG], all = [MEMBER, CLUB, ACADEMY, YOUNG, GONE, COACH];
  const follow = () => { for (const id of all.slice(1)) db.tables.athlete_follows.push({ follower_id: id, followee_id: MEMBER }, { follower_id: MEMBER, followee_id: id }); };
  const lists = async (id: string) => connections.GET(req, { params: Promise.resolve({ id }) });

  it('connections: as before when off; on, a dash with no picture, whoever was removed is out, and the counts agree', async () => {
    follow();
    expect((await (await lists(MEMBER)).json()).followers.map((p: { name: string }) => p.name).sort()).toEqual(['Academy Waits', 'Club Waits', 'Gone Early', 'New Coach', 'Young Waits']);
    on();
    const body = await (await lists(MEMBER)).json();
    for (const side of [body.followers, body.following]) {
      const seen = Object.fromEntries(side.map((p: { id: string }) => [p.id, p]));
      for (const id of waits) expect(seen[id]).toMatchObject({ name: '—', avatarUrl: null });
      expect(seen[COACH]).toMatchObject({ name: 'New Coach', avatarUrl: PIC });
      expect(seen[GONE]).toBeUndefined();
    }
    expect([body.followerCount, body.followingCount]).toEqual([4, 4]);
    expect((await lists(GONE)).status).toBe(404);
    caller = WHO.admin;
    expect((await (await lists(MEMBER)).json()).followers.map((p: { name: string }) => p.name)).toContain('Gone Early');
    expect((await lists(GONE)).status).toBe(200);
  });

  it.each([
    ['core runners', async () => (await (await core.GET(req)).json()).athletes],
    ['data sources', async () => (await (await source.GET(req)).json()).athletes],
  ])('%s: the same', async (_name, read) => {
    expect(names(byId(await read()))[CLUB]).toBe('Club Waits');
    on();
    expect(names(byId(await read()))).toEqual({ [MEMBER]: 'Member', [CLUB]: '—', [ACADEMY]: '—', [YOUNG]: '—', [COACH]: 'New Coach' });
    caller = WHO.admin;
    expect(names(byId(await read()))).toMatchObject({ [CLUB]: 'Club Waits', [GONE]: 'Gone Early' });
  });

  it('pack-change requests: the request stays, with a dash', async () => {
    for (const id of [MEMBER, CLUB]) db.tables.group_change_requests.push({ id: `r-${id}`, athlete_id: id, status: 'pending', created_at: '2026-12-20', athletes: { name: id === CLUB ? 'Club Waits' : 'Member' } });
    const read = async () => (await (await packMoves.GET(req)).json()).requests.map((r: { athleteId: string; name: string }) => [r.athleteId, r.name]);
    expect(await read()).toEqual([[MEMBER, 'Member'], [CLUB, 'Club Waits']]);
    on();
    expect(await read()).toEqual([[MEMBER, 'Member'], [CLUB, '—']]);
  });
});

describe('the packs (/api/groups)', () => {
  let n = 0, coachId = '';
  type Pack = { athleteCount: number; athlete_count: number; athletes: Array<{ id: string; name: string; email: string | null }> };
  const read = async (who: keyof typeof WHO): Promise<Pack> => {
    caller = WHO[who];
    const body = await (await packs.GET(new Request(`http://x/api/groups?coach_id=${coachId}`))).json();
    expect(JSON.stringify(body)).not.toContain('approved');
    return body.groups[0];
  };
  const seen = (p: Pack) => Object.fromEntries(p.athletes.map((a) => [a.id, `${a.name} ${a.email ?? 'no mail'}`]));
  const full = Object.fromEntries([[MEMBER, 'Member'], [CLUB, 'Club Waits'], [ACADEMY, 'Academy Waits'], [YOUNG, 'Young Waits'], [GONE, 'Gone Early'], [COACH, 'New Coach']]
    .map(([id, name]) => [id, `${name} ${id}@example.com`]));
  const forCoach = { [MEMBER]: full[MEMBER], [CLUB]: '— no mail', [ACADEMY]: '— no mail', [YOUNG]: '— no mail', [COACH]: full[COACH] };
  beforeEach(() => { packReads = 0; coachId = `packs-${++n}`; });

  it('off: as before, for the staff and for a member', async () => {
    expect(seen(await read('coach'))).toEqual(full);
    const member = await read('runner');
    expect(member.athletes.map((a) => [a.name, a.email])).toContainEqual(['Club Waits', null]);
    expect(member.athleteCount).toBe(5);   // under 21 is out of a member's list already
  });

  it.each([[['admin', 'coach', 'runner', 'approver', 'admin']], [['runner', 'coach', 'admin', 'coach', 'runner']]] as Array<[Array<keyof typeof WHO>]>)(
    'on, one kept body, %j in a row: each gets their own answer', async (order) => {
      on();
      for (const who of order) {
        const got = await read(who);
        if (who === 'coach') expect(seen(got)).toEqual(forCoach);
        else if (who === 'runner') expect(seen(got)).toEqual({ [MEMBER]: 'Member no mail', [COACH]: 'New Coach no mail' });   // staff never wait
        else expect(seen(got)).toEqual(who === 'admin' ? full : { ...full, [GONE]: undefined });
        expect([got.athleteCount, got.athlete_count]).toEqual([got.athletes.length, got.athletes.length]);
      }
      expect(packReads, 'the packs are read once').toBe(1);
    });

  it('on: the caller sees themselves; the switch not read hides, from the kept body too', async () => {
    on();
    db.tables.athletes.push(row('me', 'Me Waits'));
    expect(seen(await read('runner'))).toEqual({ [MEMBER]: 'Member no mail', [COACH]: 'New Coach no mail', me: 'Me Waits no mail' });
    db.tables.feature_enablements.length = 0; broken = 'feature_enablements';
    expect(seen(await read('coach'))).toMatchObject(forCoach);
  });
});

it('dashboard stats: the newest accounts, with a dash for whoever waits', async () => {
  db.tables.athletes = [row(CLUB, 'Club Waits', { status: 'invited', created_at: '2026-12-20T08:00:00Z' }), row(MEMBER, 'Member', { approved: true })];
  const read = async () => (await (await stats.GET(req)).json()).recentActivity.map((a: { description: string }) => a.description);
  expect(await read()).toEqual(['Club Waits was invited', 'Member connected their Garmin']);
  on();
  expect(await read()).toEqual(['— was invited', 'Member connected their Garmin']);
  caller = WHO.admin;
  expect((await read())[0]).toBe('Club Waits was invited');
});

it('plan matches: a dash for whoever waits and already ran; a member may not open it', async () => {
  db.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, week_start_date: '2026-12-20', status: 'pushed', parsed_workouts: { workouts: [] } });
  for (const id of [MEMBER, CLUB]) db.tables.athlete_activities.push({ id: `run-${id}`, athlete_id: id, start_time: '2026-12-21T06:00:00', activity_type: 'running' });
  const get = () => matches.GET(req, { params: Promise.resolve({ planId: 'p' }) });
  const read = async () => (await (await get()).json()).athletes;
  expect(await read()).toEqual([{ id: MEMBER, name: 'Member' }, { id: CLUB, name: 'Club Waits' }]);
  on();
  expect(await read()).toEqual([{ id: MEMBER, name: 'Member' }, { id: CLUB, name: '—' }]);
  caller = WHO.runner;
  expect((await get()).status).toBe(403);
});

describe('more staff answers with a name in them', () => {
  const DASHED = { [MEMBER]: 'Member', [CLUB]: '—' };
  const named = (list: Array<Record<string, unknown>>, name = 'name') => Object.fromEntries(list.map((r) => [r.athleteId ?? r.athlete_id ?? r.id, r[name]]));
  const plain = { [MEMBER]: 'Member', [CLUB]: 'Club Waits' };
  const nowIso = new Date().toISOString();
  const activate = () => { for (const a of db.tables.athletes) a.group_id = 'g1'; db.tables.athletes = db.tables.athletes.filter((a) => [MEMBER, CLUB].includes(a.id as string)); db.tables.groups.push({ id: 'g1', name: 'Pack', coach_id: COACH_ID }); };
  const check = async (read: () => Promise<Record<string, unknown>>) => {
    expect(await read()).toEqual(plain);
    on();
    expect(await read()).toEqual(DASHED);
    caller = WHO.approver;
    expect(await read()).toEqual(plain);
  };

  it('PUT /api/athletes: the row that comes back', async () => {
    const put = async () => (await (await roster.PUT(new Request('http://x/api/athletes', { method: 'PUT', body: JSON.stringify({ id: CLUB, isAcademy: false }) }))).json()).athlete;
    expect(await put()).toMatchObject({ name: 'Club Waits', email: `${CLUB}@example.com` });
    on();
    expect(await put()).toMatchObject({ id: CLUB, name: '—', email: null, status: 'active' });
    caller = WHO.admin;
    expect(await put()).toMatchObject({ name: 'Club Waits', email: `${CLUB}@example.com` });
  });

  it('the runs of the club', async () => {
    for (const id of [MEMBER, CLUB]) db.tables.athlete_activities.push({ id: `r-${id}`, athlete_id: id, start_time: nowIso });
    await check(async () => named((await (await runs.GET(req)).json()).activities, 'athlete_name'));
  });

  it('practice check-ins, a dash last of its part', async () => {
    db.tables.athletes.find((a) => a.id === CLUB)!.name = 'Aa';
    for (const id of [MEMBER, CLUB]) db.tables.practice_checkins.push({ athlete_id: id, group_id: null, checked_in_at: nowIso, session_date: '2026-12-20' });
    const read = async () => (await (await checkins.GET(new Request('http://x/api?date=2026-12-20'))).json()).rows.map((r: { name: string }) => r.name);
    expect(await read()).toEqual(['Aa', 'Member']);
    on();
    expect(await read()).toEqual(['Member', '—']);
  });

  it('workout feedback: who answered, their own words in the thread, and who has not', async () => {
    activate();
    db.tables.workout_feedback.push({ id: 'f', athlete_id: CLUB, garmin_activity_id: 1, created_at: nowIso, pain: false, athletes: { name: 'Club Waits', avatar_url: PIC, approved: false } });
    db.tables.workout_feedback_messages.push({ id: 'm1', feedback_id: 'f', sender_athlete_id: CLUB, body: 'x', created_at: nowIso });
    for (const id of [MEMBER, CLUB]) db.tables.athlete_activities.push({ id: `r-${id}`, athlete_id: id, garmin_activity_id: id === CLUB ? 2 : 3, distance: 5000, start_time: nowIso });
    const read = async () => (await feedback.GET(new Request('http://x/api?list=1'))).json();
    expect(named((await read()).missing)).toEqual(plain);
    on();
    const body = await read();
    expect(named(body.missing)).toEqual(DASHED);
    expect(body.items[0]).toMatchObject({ athleteId: CLUB, name: '—', avatarUrl: null, messages: [{ senderName: '—', senderAvatarUrl: null }] });
    expect(JSON.stringify(body)).not.toContain('Club Waits');
    caller = WHO.admin;
    expect((await read()).items[0].messages[0].senderName).toBe('Club Waits');
  });

  it('the next season\'s answers, and the list of a feature: a dash last', async () => {
    activate();
    db.tables.athletes.find((a) => a.id === CLUB)!.name = 'Aa';
    db.tables.athletes.forEach((a) => { a.is_academy = true; });
    db.tables.athletes.push(row('me', 'Me', { role: 'coach', approved: true }));
    db.tables.feature_enablements.push(flag('native_season_change', 'club', '*'));
    db.tables.seasons.push({ id: 's', name: 'S', starts_on: '2099-01-04', status: 'draft' });
    const answers = async () => (await (await season.GET(req)).json()).runners.map((r: { name: string }) => r.name);
    const list = async () => (await (await toggles.GET(req, { params: Promise.resolve({ feature: 'native_season_change' }) })).json()).athletes.filter((a: { id: string }) => a.id !== 'me');
    expect(await answers()).toEqual(['Aa', 'Member']);
    caller = WHO.manager;
    expect((await list()).map((a: { name: string }) => a.name)).toEqual(['Aa', 'Member']);
    on();
    db.tables.athletes.filter((a) => a.is_academy).forEach((a) => { a.academy_coach_id = 'me'; });
    caller = WHO.coach;
    expect(await answers()).toEqual(['Member', '—']);
    expect((await list()).map((a: { name: string; avatarUrl: string | null }) => [a.name, a.avatarUrl])).toEqual([['Member', PIC], ['—', null]]);
  });

  it('the lists by name or mail: a dash last, the rest as they were', async () => {
    db.tables.athletes.find((a) => a.id === CLUB)!.name = 'Aa';
    on();
    for (const [mod, key] of [[people, 'people'], [users, 'users'], [core, 'athletes'], [source, 'athletes']] as const) {
      const got = (await (await mod.GET(req)).json())[key].map((p: { name: string }) => p.name);
      expect(got.slice(-3), key).toEqual(['—', '—', '—']);
      expect(got.slice(0, -3).sort(), key).toEqual(['Member', 'New Coach']);
    }
  });
});
