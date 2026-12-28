import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { clearYouthCache } from '@/lib/youth/world';

/**
 * "A coach is away, another one covers" (`coach_cover`), over the real reads. Synthetic people: `dana` is away and `guy` covers.
 * `team` trains in the packs and `net` online, both dana's; `own` is guy's; `teen` is dana's and under 21; `far` is somebody else's.
 */

type Row = Record<string, any>;
let db: ReturnType<typeof createMemoryDb>;
let down: (q: { table: string; op: string; columns?: string }) => boolean = () => false;
let why = { code: '57014', message: 'timeout' };
let caller: Row = {};
const pushed: Array<{ to: string; kind: string; url: string; title: string; body: string }> = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }), requireStaffCaller: async () => (caller.isStaff
  ? { denied: null, caller } : { denied: Response.json({ code: 'staff_required' }, { status: 403 }), caller }) }));
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: any) => { pushed.push({ to: o.athleteId, kind: o.kind, url: o.url, ...o.copy('he') }); return { subscriptions: 1, delivered: 1 }; },
}));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ packCapacity: 20 }) }));
vi.mock('@/lib/academy/report', async (o) => ({ ...(await o<object>()), computeAcademyWeekAdherence: async () => ({ athletes: [] }) }));

const rooms = new Map<string, { members: string[]; messages: Row[] }>();
const chatUsers: string[] = [];
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  upsertStreamUsersFromAthletes: async (_s: unknown, _d: unknown, ids: string[]) => { chatUsers.push(...ids); },
  getStreamServerClient: () => ({
    queryChannels: async (f: { id: string | { $in: string[] } }) => (typeof f.id === 'string' ? [f.id] : f.id.$in).filter((id) => rooms.has(id))
      .map((id) => ({ id, countUnread: () => 0, state: { read: {}, members: {}, messages: rooms.get(id)!.messages } })),
    channel: (_t: string, id: string, data?: { members: string[] }) => ({
      create: async () => { if (!rooms.has(id)) rooms.set(id, { members: [...(data?.members ?? [])], messages: [] }); },
      addMembers: async (ids: string[]) => { rooms.get(id)?.members.push(...ids); },
      markRead: async () => { throw new Error('not a member'); },
      sendMessage: async (m: Row) => {
        const r = rooms.get(id);
        if (!r) throw Object.assign(new Error('no channel'), { code: 16 });
        r.messages.push({ ...m, id: m.id ?? `m${r.messages.length}`, user: { id: m.user_id }, created_at: new Date().toISOString() });
        return { message: { id: 'm' } };
      },
    }),
  }),
}));

const cover = await import('@/lib/academy/coach-cover-server');
const { refuseCover } = await import('@/lib/academy/coach-cover');
const { staffAthleteScope } = await import('@/lib/academy/staff-scope');
const { mayCoach, visibleTraineeIds } = await import('@/lib/academy/pairing-server');
const loop = await import('@/lib/academy/loop-notify');
const pain = await import('@/lib/feedback/pain-server');
const { feedbackRecipients } = await import('@/lib/notifications/feedback-recipients');
const { academyChannelId } = await import('@/lib/academy/thread');
const { runAskCoachLeaderReminders } = await import('@/lib/academy/ask-coach-unhandled-server');
const route = await import('@/app/api/academy/coach-cover/route');
const messages = await import('@/app/api/academy/threads/messages/route');
const read = await import('@/app/api/academy/threads/read/route');
const unhandled = await import('@/app/api/academy/threads/unhandled/route');
const inbox = await import('@/app/api/academy/threads/inbox/route');
const members = await import('@/app/api/academy/members/route');

const DAY = (d: string, t = '10:00') => vi.setSystemTime(new Date(`${d}T${t}:00Z`));
const as = (id: string, role = 'academy_coach', more: Row = {}) => { caller = { athleteId: id, role, roles: [role], isStaff: role !== 'runner', isSuperUser: false, email: id, ...more }; };
const turn = (feature: string, enabled = true) => db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled });
const save = (over: Row = {}) => { db.tables.app_settings = [{ key: 'academy_coach_cover', updated_at: null, value: JSON.stringify([{ coachId: 'dana', byId: 'guy', from: '2027-01-10', to: '2027-01-12', setBy: 'boss', setAt: '2027-01-05T10:00:00.000Z', ...over }]) }]; };
const person = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const d = () => db.client as never;
const url = (q = '') => new Request(`http://x/api${q}`);
const post = (body: unknown) => new Request('http://x/api', { method: 'POST', body: JSON.stringify(body) });
const to = (kind: string) => pushed.filter((p) => p.kind === kind).map((p) => p.to).sort();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); DAY('2027-01-11');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  down = () => false; why = { code: '57014', message: 'timeout' }; pushed.length = 0; rooms.clear(); chatUsers.length = 0; clearYouthCache();
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'email', 'avatar_url', 'gender', 'status', 'role', 'approved', 'group_id', 'garmin_auth', 'has_garmin', 'strava_auth', 'has_strava', 'is_academy', 'created_at',
        'academy_coach_id', 'academy_joined_on', 'academy_band_id', 'academy_pace_offset_sec', 'last_seen_at', 'extra_roles', 'coach_id', 'groups', 'academy_track', 'is_youth', 'is_super_user',
        'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason', 'birth_date', 'notification_prefs'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile', 'active'],
      athlete_activities: ['id', 'athlete_id', 'distance', 'duration', 'start_time', 'activity_type'],
      benchmark_results: ['id', 'coach_id', 'status'],
      weekly_plans: ['athlete_id', 'week_start_date', 'parsed_workouts'],
      academy_tests: ['athlete_id', 'status'],
      app_settings: ['key', 'value', 'updated_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      pack_leaders: ['pack_id', 'athlete_id'],
      pain_reports: ['id', 'athlete_id', 'created_at', 'status'],
      scheduled_notifications: ['id', 'kind', 'url', 'status', 'last_sent_at', 'audience_id', 'dedup_key'],
    },
    maxRows: 1000,
    unique: { app_settings: [['key']] },
    fail: (q) => (down(q) ? why : null),
  });
  const p = (id: string, more: Row = {}) => db.tables.athletes.push({ id, name: `N ${id}`, email: `${id}@x.test`, coach_id: COACH_ID, role: 'runner', extra_roles: [], approved: true, status: 'active', is_academy: false, is_youth: false, is_super_user: false, birth_date: '1990-01-01', group_id: null, academy_coach_id: null, ...more });
  p('boss', { extra_roles: ['academy_manager'] });
  for (const c of ['dana', 'guy', 'third']) p(c, { role: 'academy_coach' });
  p('team', { is_academy: true, academy_coach_id: 'dana', academy_track: 'frontal' });
  p('net', { is_academy: true, academy_coach_id: 'dana', academy_track: 'online' });
  p('own', { is_academy: true, academy_coach_id: 'guy' });
  p('teen', { is_academy: true, academy_coach_id: 'dana', is_youth: true });
  p('far', { is_academy: true, academy_coach_id: 'third' });
  p('alone', { is_academy: true });
  save(); turn('coach_cover');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('who covers, and when', () => {
  const covered = async () => [...(await cover.coveredTrainees(d(), 'guy')).keys()].sort();
  it('both days count, in Israel, and it ends by itself', async () => {
    const days: Array<[string, string, boolean]> = [
      ['2027-01-09', '21:59', false], ['2027-01-09', '22:01', true], ['2027-01-12', '21:59', true], ['2027-01-12', '22:01', false],
    ];
    for (const [day, time, on] of days) {
      DAY(day, time);
      expect([day, time, await covered()]).toEqual([day, time, on ? ['net', 'team'] : []]);
      expect([...await cover.coverersOf(d(), 'net')]).toEqual(on ? [['guy', '2027-01-12']] : []);
    }
  });
  it('off: nothing, whatever was saved, and the list is not even read', async () => {
    db.tables.feature_enablements = [];
    db.log.length = 0;
    expect(await covered()).toEqual([]);
    expect((await cover.withCoverers(d(), 'team', ['dana'])).ids).toEqual(['dana']);
    expect(db.log.map((l) => l.table)).toEqual(['feature_enablements', 'feature_enablements']);
  });
  it('a person\'s own row does not open it: only the club\'s', async () => {
    db.tables.feature_enablements = [{ feature: 'coach_cover', scope_type: 'athlete', scope_id: 'guy', enabled: true }];
    expect(await covered()).toEqual([]);
  });
  it('whoever covers has to be an academy coach in the club, 21 or older, on that very day', async () => {
    for (const change of [{ role: 'runner' }, { role: 'coach' }, { status: 'removed' }, { approved: false }, { is_youth: true }, { birth_date: '2006-01-12' }, { birth_date: null }]) {
      const was = { ...person('guy') };
      Object.assign(person('guy'), change);
      expect([change, await covered(), (await cover.coverersOf(d(), 'team')).size]).toEqual([change, [], 0]);
      Object.assign(person('guy'), was);
    }
  });
  it('only who is a trainee of the academy now, as in the counts', async () => {
    for (const change of [{ is_academy: false }, { approved: false }, { status: 'removed' }]) {
      const was = { ...person('net') };
      Object.assign(person('net'), change);
      expect([change, await covered(), (await cover.coverersOf(d(), 'net')).size]).toEqual([change, ['team'], 0]);
      Object.assign(person('net'), was);
    }
  });
  it('a read that fails covers nobody and breaks nothing', async () => {
    for (const table of ['app_settings', 'feature_enablements']) {
      down = (q) => q.table === table;
      expect(await covered()).toEqual([]);
      expect((await cover.withCoverers(d(), 'team', ['dana'])).ids).toEqual(['dana']);
    }
  });
});

describe('alerts: the coach keeps theirs, whoever covers gets them too, the trainee nothing', () => {
  it('a test time, another time, a result: with a door that is open to whoever covers', async () => {
    await loop.notifyTestConfirmed(d(), { athleteId: 'team', slot: 'יום ג׳ 18:00' });
    await loop.notifyTestOtherTime(d(), { athleteId: 'net', note: 'רק בבוקר' });
    await loop.notifyTestSubmitted(d(), { athleteId: 'net' });
    await loop.notifyGoalResult(d(), { athleteId: 'net', race: 'R', time: '45:00' });
    for (const k of ['academy_test_confirmed', 'academy_test_other_time', 'academy_test_submitted', 'academy_goal_result']) expect([k, to(k)]).toEqual([k, ['dana', 'guy']]);
    const guys = pushed.filter((p) => p.to === 'guy');
    expect(guys.every((p) => /tab=threads&thread=(team|net)$/.test(p.url) && p.body.includes('ההחלפה אצלך'))).toBe(true);
    expect(guys[0].body).toContain('יום ג׳ 18:00');
    expect(pushed.filter((p) => p.to === 'dana').some((p) => p.url.includes('threads') || p.body.includes('החלפה'))).toBe(false);
  });
  it('not for somebody under 21, somebody else\'s trainee, or a trainee with no coach', async () => {
    for (const athleteId of ['teen', 'far', 'alone']) await loop.notifyTestSubmitted(d(), { athleteId });
    expect(pushed.map((p) => p.to)).not.toContain('guy');
  });
  it('pain and flagged feedback; the report opens, and the trainee\'s own pain page does not', async () => {
    expect((await pain.painRecipientIds(d(), 'net')).ids.sort()).toEqual(['boss', 'dana', 'guy']);
    expect((await pain.painRecipientIds(d(), 'teen')).ids.sort()).toEqual(['boss', 'dana']);
    expect((await feedbackRecipients(d(), 'team')).ids.sort()).toEqual(['boss', 'dana', 'guy']);
    as('guy');
    expect(await pain.callerMaySeePain(d(), caller as never, 'net', { cover: { at: '2027-01-10T09:00:00Z' } })).toBe('staff');
    for (const at of ['2027-01-09T21:59:00Z', null]) expect(await pain.callerMaySeePain(d(), caller as never, 'net', { cover: { at } })).toBeNull();
    expect(await pain.callerMaySeePain(d(), caller as never, 'net')).toBeNull();
    expect([...(await pain.runnersSeenFrom(d(), caller as never, ['net', 'teen', 'far', 'own'], { cover: true })).keys()].sort()).toEqual(['net', 'own']);
    DAY('2027-01-13');
    expect(await pain.callerMaySeePain(d(), caller as never, 'net', { cover: { at: '2027-01-10T09:00:00Z' } })).toBeNull();
    expect((await pain.painRecipientIds(d(), 'net')).ids.sort()).toEqual(['boss', 'dana']);
  });
  it('only the lists of alerts grow: everything else of the academy asks who the coach is', async () => {
    as('guy');
    expect([...(await staffAthleteScope(d(), caller as never, { cover: true }))!].sort()).toEqual(['net', 'own', 'team']);
    expect([...(await staffAthleteScope(d(), caller as never))!]).toEqual(['own']);
    expect([...(await visibleTraineeIds(caller as never))!]).toEqual(['own']);
    expect(await mayCoach(caller as never, 'team')).toBe(false);
  });
});

describe('questions and the conversation', () => {
  const ask = (id: string, hours: number) => rooms.set(academyChannelId(id), { members: [id], messages: [{ id: `q-${id}`, text: 'שאלה', user: { id }, created_at: new Date(Date.now() - hours * 3_600_000).toISOString() }] });
  it('a trainee writes: both hear; whoever covers answers without joining, until the last day', async () => {
    as('net', 'runner');
    expect((await messages.POST(post({ text: 'שאלה' }))).status).toBe(200);
    expect(to('academy_message')).toEqual(['boss', 'dana', 'guy']);
    as('guy');
    expect(await (await messages.GET(url('?athleteId=net'))).json()).toMatchObject({ covering: true, mentorIds: ['dana'], messages: [{ text: 'שאלה' }] });
    pushed.length = 0;
    expect((await messages.POST(post({ athleteId: 'net', text: 'תשובה' }))).status).toBe(200);
    expect(pushed.map((p) => p.to)).toEqual(['net']);
    expect(chatUsers).toContain('guy');
    expect(rooms.get(academyChannelId('net'))!.members).not.toContain('guy');
    expect((await read.POST(post({ athleteId: 'net' }))).status).toBe(200);
    for (const id of ['teen', 'far']) expect((await messages.GET(url(`?athleteId=${id}`))).status).toBe(403);
    DAY('2027-01-13');
    expect((await messages.GET(url('?athleteId=net'))).status).toBe(403);
    expect((await messages.POST(post({ athleteId: 'net', text: 'עוד' }))).status).toBe(403);
    expect((await read.POST(post({ athleteId: 'net' }))).status).toBe(403);
  });
  it('the first message of a conversation nobody opened does not seat whoever covers', async () => {
    as('guy');
    expect((await messages.POST(post({ athleteId: 'team', text: 'היי' }))).status).toBe(200);
    expect(rooms.get(academyChannelId('team'))!.members).toContain('dana');
    expect(rooms.get(academyChannelId('team'))!.members).not.toContain('guy');
  });
  it('the unanswered list and the inbox mark them, and leave out who is not covered', async () => {
    turn('ask_coach_unhandled');
    for (const id of ['net', 'own', 'teen', 'far']) ask(id, 20);
    as('guy');
    const marks = (b: { rows: Row[] }) => Object.fromEntries(b.rows.map((r) => [r.athleteId, r.covering ?? false]));
    expect(marks(await (await unhandled.GET(url())).json())).toEqual({ net: true, own: false });
    expect(marks(await (await inbox.GET(url())).json())).toEqual({ net: true, own: false, team: true });
    as('dana');
    expect(marks(await (await unhandled.GET(url())).json())).toEqual({ net: false, teen: false });
  });
  it('the evening reminder reaches both coaches', async () => {
    turn('ask_coach_unhandled');
    DAY('2027-01-11', '18:00');
    ask('net', 20);
    const ledger = { already: async () => false, claimFired: async () => true, releaseFired: async () => {}, markFired: async () => {} };
    await runAskCoachLeaderReminders(db.client as unknown as SupabaseClient, new Date(), ledger as never);
    expect(pushed.map((p) => p.to).sort()).toEqual(['dana', 'guy']);
  });
});

describe('GET /api/academy/members', () => {
  it('the covered are apart, marked, with no address, and in none of the totals', async () => {
    as('guy');
    const b = await (await members.GET(url())).json();
    expect(b.members.map((m: Row) => m.athleteId)).toEqual(['own']);
    expect(b.team.members).toBe(1);
    expect(b.covered.map((m: Row) => [m.athleteId, m.email, m.covering])).toEqual(['net', 'team'].map((id) => [id, '', { coachId: 'dana', coachName: 'N dana', to: '2027-01-12' }]));
    DAY('2027-01-13');
    expect(await (await members.GET(url())).json()).not.toHaveProperty('covered');
  });
  it('the coach who is away still has theirs', async () => {
    as('dana');
    const b = await (await members.GET(url())).json();
    expect(b.members.map((m: Row) => m.athleteId).sort()).toEqual(['net', 'team', 'teen']);
  });
});

describe('setting it', () => {
  const next = { coachId: 'dana', byId: 'guy', from: '2027-01-20', to: '2027-01-22' };
  const stored = () => JSON.parse(db.tables.app_settings[0]?.value ?? '[]');
  const boss = (more: Row = {}) => as('boss', 'runner', { roles: ['runner', 'academy_manager'], isStaff: true, ...more });
  it('an academy manager and an admin; nobody else, and nothing is sent', async () => {
    for (const no of [() => as('guy'), () => as('dana'), () => as('x', 'coach'), () => boss({ viewingAsBy: 'z' })]) { no(); expect((await route.POST(post(next))).status).toBe(403); }
    expect(stored()[0].from).toBe('2027-01-10');
    boss();
    expect((await route.POST(post({ ...next, replaces: { byId: 'guy', from: '2027-01-10', to: '2027-01-12' } }))).status).toBe(200);
    expect(stored()).toHaveLength(1);
    expect(stored()[0]).toMatchObject({ ...next, setBy: 'boss' });
    as('adm', 'admin');
    expect((await route.DELETE(url('?coachId=dana'))).status).toBe(200);
    expect(stored()).toEqual([]);
    expect(pushed).toEqual([]);
  });
  it('the first one ever', async () => {
    db.tables.app_settings = [];
    boss();
    expect((await route.POST(post(next))).status).toBe(200);
    expect(stored()).toHaveLength(1);
  });
  it('refuses who is no academy coach, bad days, and a chain', async () => {
    boss();
    const code = async (over: Row) => (await (await route.POST(post({ ...next, ...over }))).json()).code;
    expect(await code({ byId: 'own' })).toBe('cover_not_a_coach');
    expect(await code({ coachId: 'own' })).toBe('not_a_coach');
    expect(await code({ byId: 'dana' })).toBe('same_coach');
    expect(await code({ from: '2027-02-30' })).toBe('bad_dates');
    expect(await code({ to: '2027-01-19' })).toBe('bad_dates');
    expect(await code({ from: '2027-01-01', to: '2027-01-10' })).toBe('bad_dates');
    expect(await code({ to: '2027-04-01' })).toBe('too_long');
    expect(await code({ coachId: 'third', byId: 'dana', from: '2027-01-12', to: '2027-01-13' })).toBe('cover_is_away');
    expect(await code({ coachId: 'guy', byId: 'third', from: '2027-01-12', to: '2027-01-13' })).toBe('coach_is_covering');
    expect(refuseCover({ coachId: 'guy', byId: 'third', from: '2027-01-13', to: '2027-01-13' }, stored(), '2027-01-11')).toBeNull();
  });
  const now = { byId: 'guy', from: '2027-01-10', to: '2027-01-12' };
  const answer = async (body: Row) => { const r = await route.POST(post(body)); return [r.status, await r.json()] as const; };
  it('a coach who has one keeps it, unless the one that is changed is named, and still the same', async () => {
    boss();
    const conflict = { coachId: 'dana', ...now };
    const before = JSON.stringify(stored());
    expect(await answer(next)).toMatchObject([409, { code: 'coach_has_cover', conflict }]);
    expect(await answer({ ...next, replaces: { ...now, to: '2027-01-15' } })).toMatchObject([409, { code: 'cover_changed', conflict }]);
    expect((await answer({ ...next, replaces: true }))[0]).toBe(400);
    expect(JSON.stringify(stored())).toBe(before);
    expect((await answer({ ...next, byId: 'third', replaces: now }))[0]).toBe(200);
    expect(stored()).toMatchObject([{ ...next, byId: 'third' }]);
    db.tables.app_settings = [];
    expect(await answer({ ...next, replaces: now })).toMatchObject([409, { code: 'cover_changed', conflict: null }]);
  });
  it('the same save once more, after a lost answer, is saved; one that is over is in nobody\'s way', async () => {
    boss();
    const longer = { coachId: 'dana', ...now, to: '2027-01-14' };
    for (let i = 0; i < 2; i++) expect((await answer({ ...longer, replaces: now }))[0]).toBe(200);
    expect(stored()).toMatchObject([{ ...longer, setAt: '2027-01-05T10:00:00.000Z' }]);
    DAY('2027-01-15');
    for (let i = 0; i < 2; i++) expect((await answer(next))[0]).toBe(200);
    expect(stored()).toHaveLength(1);
  });
  it('ending: only the one that was seen; another one by now stays, and none left is ended already', async () => {
    boss();
    const end = async (q: string) => { const r = await route.DELETE(url(`?coachId=dana${q}`)); return [r.status, await r.json()] as const; };
    const before = JSON.stringify(stored());
    for (const q of ['&byId=third&from=2027-01-10&to=2027-01-12', '&byId=guy&from=2027-01-10&to=2027-01-20']) {
      expect(await end(q)).toMatchObject([409, { code: 'cover_changed', conflict: { coachId: 'dana', ...now } }]);
    }
    for (const q of ['&byId=guy', '&byId=&from=&to=', '&byId=guy&from=2027-01-10&to=', '&to=%20']) expect([q, ...await end(q)]).toMatchObject([q, 400, { code: 'bad_request', error: expect.any(String) }]);
    expect(JSON.stringify(stored())).toBe(before);
    for (let i = 0; i < 2; i++) expect(await end('&byId=guy&from=2027-01-10&to=2027-01-12')).toEqual([200, { ended: true, coachId: 'dana' }]);
    expect(stored()).toEqual([]);
    save();
    expect((await end(''))[0]).toBe(200);
    expect(stored()).toEqual([]);
  });
  it('an overlap says which cover is in the way', async () => {
    boss();
    const conflict = { coachId: 'dana', ...now };
    expect(await answer({ coachId: 'third', byId: 'dana', from: '2027-01-12', to: '2027-01-13' })).toMatchObject([409, { code: 'cover_is_away', conflict }]);
    expect(await answer({ coachId: 'guy', byId: 'third', from: '2027-01-12', to: '2027-01-13' })).toMatchObject([409, { code: 'coach_is_covering', conflict }]);
  });
  it('who stays with their coach: one number, and by name only who has no birth date; for the setter alone', async () => {
    person('net').birth_date = null;
    const get = async () => (await (await route.GET(url('?coachId=dana'))).json());
    boss();
    expect((await get()).staying).toEqual({ coachId: 'dana', count: 2, covered: 1, withoutBirthDate: [{ id: 'net', name: 'N net' }] });
    expect(await (await route.GET(url())).json()).not.toHaveProperty('staying');
    person('teen').status = 'removed';
    expect((await get()).staying.count).toBe(1);
    for (const no of [() => as('guy'), () => as('dana'), () => boss({ viewingAsBy: 'z' })]) { no(); expect(await get()).not.toHaveProperty('staying'); }
    boss();
    down = (q) => q.table === 'academy_trainee_coaches';
    expect((await get()).staying).toBeNull();
  });
  it('each coach has how many trainees and in which track; who has no track is in the total alone', async () => {
    boss();
    const add = (id: string, more: Row) => db.tables.athletes.push({ ...person('far'), id, academy_coach_id: 'dana', ...more });
    add('left', { status: 'removed', academy_track: 'online' }); add('waits', { approved: false, academy_track: 'online' }); add('runs', { is_academy: false });
    person('teen').academy_track = 'online';
    db.tables.academy_trainee_coaches.push({ athlete_id: 'net', coach_id: 'guy' });
    const got = async () => Object.fromEntries((await (await route.GET(url())).json()).coaches.map((c: Row) => [c.id, c.trainees]));
    expect(await got()).toEqual({ dana: { total: 3, teams: 1, online: 1 }, guy: { total: 2, teams: 0, online: 1 }, third: { total: 1, teams: 0, online: 0 } });
    const staying = async (q: string) => (await (await route.GET(url(`?coachId=dana${q}`))).json()).staying;
    expect(await staying('')).toMatchObject({ count: 1, covered: 2 });
    expect(await staying('&byId=guy')).toMatchObject({ count: 1, covered: 1 });
    for (const id of ['team', 'net', 'teen', 'far', 'boss', 'nobody']) expect([id, await staying(`&byId=${id}`)]).toEqual([id, await staying('')]);
    person('guy').birth_date = null;
    expect((await (await route.GET(url())).json()).coachesWithoutBirthDate).toEqual([{ id: 'guy', name: 'N guy', trainees: { total: 2, teams: 0, online: 1 } }]);
    down = (q) => q.table === 'academy_trainee_coaches';
    expect(await got()).toEqual({ dana: null, third: null });
  });
  it('more than a thousand people in the club: nobody is cut off', async () => {
    boss();
    const zed = { ...person('guy'), id: 'zed', name: 'N zed' };
    for (let i = 0; i < 1100; i++) db.tables.athletes.push({ ...person('far'), id: `a${String(i).padStart(4, '0')}`, academy_track: 'frontal' });
    db.tables.athletes.push(zed);
    const { coaches } = await (await route.GET(url())).json();
    expect(coaches.map((c: Row) => c.id)).toContain('zed');
    const third = coaches.find((c: Row) => c.id === 'third');
    expect(third.trainees).toEqual({ total: 1101, teams: 1100, online: 0 });
  });
  it('no track column yet: the totals, and the tracks are not told', async () => {
    boss();
    why = { code: '42703', message: 'column athletes.academy_track does not exist' };
    down = (q) => q.table === 'athletes' && !!q.columns?.includes('academy_track');
    expect((await (await route.GET(url())).json()).coaches[0]).toMatchObject({ id: 'dana', trainees: { total: 3, teams: null, online: null } });
  });
  it('off: there is no such route', async () => {
    db.tables.feature_enablements = [];
    boss();
    for (const r of [await route.GET(url()), await route.POST(post(next)), await route.DELETE(url('?coachId=dana'))]) expect(r.status).toBe(404);
  });
  it('GET: the manager gets all and who can be picked; a coach only what they are in', async () => {
    boss();
    const all = await (await route.GET(url())).json();
    expect(all).toMatchObject({ maySet: true, covers: [{ coachName: 'N dana', byName: 'N guy', active: true }], covering: [] });
    expect(all.coaches.map((c: Row) => c.id)).toEqual(['dana', 'guy', 'third']);
    as('guy');
    const mine = await (await route.GET(url())).json();
    expect(mine.covering.map((c: Row) => [c.coachName, c.traineeIds.sort()])).toEqual([['N dana', ['net', 'team']]]);
    expect(mine).not.toHaveProperty('coaches');
    as('third');
    expect(await (await route.GET(url())).json()).toEqual({ covers: [], covering: [] });
  });
});
