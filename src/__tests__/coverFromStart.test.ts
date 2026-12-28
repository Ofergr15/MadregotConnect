import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { clearYouthCache } from '@/lib/youth/world';

/**
 * Whoever covers for a coach (`coach_cover`) reads only what was written from the first day of the cover, 00:00 in Israel, until
 * the last one is over. Synthetic people: `dana` is away 10-12.1 and `guy` covers; `net` is dana's, `own` is guy's.
 * In January Israel is two hours ahead: the cover opens at 22:00Z on the 9th and is over at 22:00Z on the 12th.
 */

type Row = Record<string, any>;
let db: ReturnType<typeof createMemoryDb>;
let down: (q: { table: string; op: string }) => boolean = () => false;
let caller: Row = {};
const pushed: Array<{ to: string; kind: string; url: string; title: string; body: string; coverTo?: string }> = [];
/** What happens between the choice of who hears and the inbox row. Set = the row is really written. */
let beforeRow: (() => void) | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }), requireCallerForAthlete: async () => ({ denied: null, caller }), requireStaffCaller: async () => (caller.isStaff
  ? { denied: null, caller } : { denied: Response.json({ code: 'staff_required' }, { status: 403 }), caller }) }));
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: any) => { pushed.push({ to: o.athleteId, kind: o.kind, url: o.url, ...o.copy('he'), ...(o.coverTo ? { coverTo: o.coverTo } : {}) });
    if (beforeRow) { beforeRow(); await real.persistNotifications([{ ...o, ...o.copy('he') }]); }
    return { subscriptions: 1, delivered: 1 }; },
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

vi.mock('@/lib/stream/unread', () => ({ streamUnreadForAthlete: async () => 0, streamUnreadForAthletes: async () => new Map() }));

const real = await vi.importActual<typeof import('@/lib/push')>('@/lib/push');
const { asSaved, coverStart, openFrom } = await import('@/lib/academy/coach-cover');
const cover = await import('@/lib/academy/coach-cover-server');
const { feedbackSinceCover } = await import('@/lib/feedback/cover-view');
const { painRecipientIds, sendPainAlert } = await import('@/lib/feedback/pain-server');
const { feedbackRecipients } = await import('@/lib/notifications/feedback-recipients');
const { academyChannelId } = await import('@/lib/academy/thread');
const setting = await import('@/app/api/academy/coach-cover/route');
const chat = await import('@/app/api/academy/threads/messages/route');
const inbox = await import('@/app/api/academy/threads/inbox/route');
const unhandled = await import('@/app/api/academy/threads/unhandled/route');
const close = await import('@/app/api/academy/threads/unhandled/close/route');
const members = await import('@/app/api/academy/members/route');
const feedback = await import('@/app/api/workout-feedback/route');
const thread = await import('@/app/api/workout-feedback/[id]/messages/route');
const reply = await import('@/app/api/workout-feedback/reply/route');
const handled = await import('@/app/api/workout-feedback/handled/route');
const attention = await import('@/app/api/staff/attention/route');
const reports = await import('@/app/api/pain-reports/route');
const report = await import('@/app/api/pain-reports/[id]/route');
const answerPain = await import('@/app/api/pain-reports/[id]/reply/route');

/** One minute before the cover, and one after its beginning. */
const BEFORE = '2027-01-09T21:59:00.000Z';
const AFTER = '2027-01-09T22:01:00.000Z';
const FROM = '2027-01-09T22:00:00.000Z';
const NOW = (iso: string) => vi.setSystemTime(new Date(iso));
const as = (id: string, role = 'academy_coach', more: Row = {}) => { caller = { athleteId: id, role, roles: [role], isStaff: role !== 'runner', isSuperUser: false, email: `${id}@x.test`, ...more }; };
const covers = (...list: Row[]) => { db.tables.app_settings = [{ key: 'academy_coach_cover', updated_at: null, value: JSON.stringify(list) }]; };
const C = (over: Row = {}) => ({ coachId: 'dana', byId: 'guy', from: '2027-01-10', to: '2027-01-12', setBy: 'boss', setAt: '2027-01-05T10:00:00.000Z', ...over });
const person = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const d = () => db.client as never;
const url = (q = '') => new Request(`http://x/api${q}`);
const post = (body: unknown) => new Request('http://x/api', { method: 'POST', body: JSON.stringify(body) });
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const body = async (r: Response | Promise<Response>) => (await r).json();
const say = (id: string, ...messages: Array<[string, string, string]>) => rooms.set(academyChannelId(id), {
  members: [id, 'dana'], messages: messages.map(([by, text, when], i) => ({ id: `m${i}`, text, user: { id: by }, created_at: when })),
});
const answer = (id: string, when: string, more: Row = {}) => db.tables.workout_feedback.push({ id, athlete_id: 'net', garmin_activity_id: Number(id.replace(/\D/g, '')), difficulty: 9, feel: 1, pain: true, pain_detail: `detail ${id}`, wants_feedback: true, comment: `words ${id}`, coach_reply: null, coach_reply_at: null, coach_reply_by: null, created_at: when, ...more });
const inThread = (id: string, by: string, text: string, when: string) => db.tables.workout_feedback_messages.push({ id: `t-${text}`, feedback_id: id, sender_athlete_id: by, body: text, created_at: when });
const hurt = (id: string, when: string, more: Row = {}) => db.tables.pain_reports.push({ id, athlete_id: 'net', area: 'knee', side: 'left', severity: 8, since: 'today', effect: 'stop', note: `note ${id}`, activity_id: null, status: 'open', created_at: when, ...more });

const PAIN = ['id', 'athlete_id', 'area', 'side', 'severity', 'since', 'effect', 'note', 'activity_id', 'status', 'resolved_by', 'created_at', 'edited_at', 'withdrawn_at', 'resolved_at', 'seen_at', 'seen_by', 'last_followup_on', 'escalated_at'];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); NOW('2027-01-11T10:00:00Z');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  down = () => false; beforeRow = null; pushed.length = 0; rooms.clear(); chatUsers.length = 0; clearYouthCache();
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'email', 'avatar_url', 'gender', 'status', 'role', 'approved', 'group_id', 'garmin_auth', 'has_garmin', 'strava_auth', 'has_strava', 'is_academy', 'created_at',
        'academy_coach_id', 'academy_joined_on', 'academy_band_id', 'academy_pace_offset_sec', 'last_seen_at', 'extra_roles', 'coach_id', 'groups', 'academy_track', 'is_youth', 'is_super_user',
        'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason', 'birth_date', 'notification_prefs'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile', 'active'],
      athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'strava_activity_id', 'activity_name', 'distance', 'duration', 'start_time', 'activity_type', 'perceived_rpe', 'perceived_feel'],
      benchmark_results: ['id', 'coach_id', 'status'],
      weekly_plans: ['athlete_id', 'week_start_date', 'parsed_workouts'],
      academy_tests: ['athlete_id', 'status'],
      app_settings: ['key', 'value', 'updated_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      groups: ['id', 'name'],
      scheduled_notifications: ['id', 'kind', 'url', 'status', 'last_sent_at', 'audience_id', 'dedup_key', 'created_by', 'title_he', 'body_he', 'audience_type', 'actor_athlete_id', 'schedule_type', 'sent_count', 'object_id'],
      workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'coach_reply', 'coach_reply_at', 'coach_reply_by', 'reply_seen_at', 'created_at', 'athlete_last_read_at', 'coach_last_read_at'],
      workout_feedback_messages: ['id', 'feedback_id', 'sender_athlete_id', 'body', 'created_at'],
      pain_reports: PAIN,
      academy_candidates: ['id', 'athlete_id'],
      academy_characterizations: ['candidate_id', 'limitations'],
      pain_checkins: ['id', 'report_id', 'trend', 'severity', 'created_at'],
      pain_report_messages: ['id', 'report_id', 'sender_id', 'from_staff', 'body', 'created_at'],
    },
    unique: { app_settings: [['key']] },
    fail: (q) => (down(q) ? { code: '57014', message: 'timeout' } : null),
  });
  const p = (id: string, more: Row = {}) => db.tables.athletes.push({ id, name: `N ${id}`, email: `${id}@x.test`, coach_id: COACH_ID, role: 'runner', extra_roles: [], approved: true, status: 'active', is_academy: false, is_youth: false, is_super_user: false, birth_date: '1990-01-01', group_id: null, academy_coach_id: null, ...more });
  p('boss', { extra_roles: ['academy_manager'] });
  for (const c of ['dana', 'guy', 'third']) p(c, { role: 'academy_coach' });
  p('net', { is_academy: true, academy_coach_id: 'dana' });
  p('own', { is_academy: true, academy_coach_id: 'guy' });
  covers(C());
  for (const feature of ['coach_cover', 'ask_coach_unhandled', 'ask_coach_close']) db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled: true });
  as('guy');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the rule', () => {
  it('from 00:00 of the first day in Israel, winter and summer; what has no time is closed', () => {
    const setAt = '2027-01-05T10:00:00.000Z';
    expect(new Date(coverStart({ from: '2027-01-10', setAt })).toISOString()).toBe(FROM);
    expect(new Date(coverStart({ from: '2027-07-10', setAt })).toISOString()).toBe('2027-07-09T21:00:00.000Z');
    expect(coverStart({ from: '2027-02-30', setAt })).toBe(Infinity);
    const from = Date.parse(FROM);
    expect([BEFORE, AFTER, FROM, null, undefined, 'x', new Date(AFTER)].map((t) => openFrom(from, t))).toEqual([false, true, true, false, false, false, true]);
    expect(openFrom(null, BEFORE)).toBe(true);
  });
  it('a cover set late starts today; the one that is on keeps its first day when it is made longer, and never an earlier one', () => {
    const today = '2027-01-11';
    const day = (over: Row, list: Row[] = [C()]) => asSaved(C(over) as never, list as never, today).from;
    expect(day({ from: '2027-01-01' }, [])).toBe(today);
    expect(day({ to: '2027-01-20' })).toBe('2027-01-10');
    expect(day({ from: '2027-01-01' })).toBe('2027-01-10');
    expect(day({ from: '2027-01-10', byId: 'third' })).toBe(today);
    expect(day({ from: '2027-01-05' }, [C({ from: '2027-01-05', to: '2027-01-08' })])).toBe(today);
    expect(day({ from: '2027-01-15' })).toBe('2027-01-15');
  });
  it('the route saves that day and says it', async () => {
    covers();
    as('boss', 'runner', { roles: ['runner', 'academy_manager'], isStaff: true });
    expect(await body(setting.POST(post({ coachId: 'dana', byId: 'guy', from: '2027-01-01', to: '2027-01-14' })))).toMatchObject({ from: '2027-01-11' });
    expect(JSON.parse(db.tables.app_settings[0].value)[0].from).toBe('2027-01-11');
  });
});

describe('one that was set during its first day', () => {
  const SET = '2027-01-10T12:00:00.000Z';
  it('opens from the moment it was set; set in advance, from 00:00; with no such moment, nothing', () => {
    const start = (setAt: unknown) => coverStart(C({ setAt }) as never);
    expect(new Date(start(SET)).toISOString()).toBe(SET);
    expect(new Date(start('2027-01-09T21:59:59.000Z')).toISOString()).toBe(FROM);
    expect([start(undefined), start(null), start('x')]).toEqual([Infinity, Infinity, Infinity]);
  });
  it('the route: an hour before it is closed, and making it longer the next day changes neither', async () => {
    covers(); NOW(SET);
    const boss = () => as('boss', 'runner', { roles: ['runner', 'academy_manager'], isStaff: true });
    const save = async (to: string, was?: string) => { boss(); expect((await setting.POST(post({ coachId: 'dana', byId: 'guy', from: '2027-01-10', to, ...(was ? { replaces: { byId: 'guy', from: '2027-01-10', to: was } } : {}) }))).status).toBe(200); as('guy'); };
    const read = async () => body(chat.GET(url('?athleteId=net')));
    say('net', ['net', 'that morning', '2027-01-10T11:00:00.000Z'], ['net', 'after', '2027-01-10T13:00:00.000Z']);
    await save('2027-01-12');
    NOW('2027-01-11T10:00:00Z');
    expect(await read()).toMatchObject({ coverFrom: SET, coverTo: '2027-01-12', messages: [{ text: 'after' }] });
    await save('2027-01-20', '2027-01-12');
    expect(await read()).toMatchObject({ coverFrom: SET, coverTo: '2027-01-20', messages: [{ text: 'after' }] });
  });
});

describe('under 21 by the birth date alone', () => {
  const reach = async () => [(await cover.coveredTrainees(d(), 'guy')).has('net'), (await cover.coverersOf(d(), 'net')).has('guy'), (await chat.GET(url('?athleteId=net'))).status];
  it('a trainee and whoever covers, on both sides of the birthday', async () => {
    for (const id of ['net', 'guy']) {
      expect(await reach()).toEqual([true, true, 200]);
      person(id).birth_date = '2006-01-12'; expect([id, ...await reach()]).toEqual([id, false, false, 403]);
      person(id).birth_date = '2006-01-11'; expect([id, ...await reach()]).toEqual([id, true, true, 200]);
    }
  });
  it('no birth date and no mark: out, and it is said in neutral words, with no name to whoever covers', async () => {
    const net = async () => body(members.GET(url()));
    expect(await net()).not.toHaveProperty('coveredWithoutBirthDate');
    for (const none of [null, '', 'x']) {
      person('net').birth_date = none;
      expect([none, ...await reach()]).toEqual([none, false, false, 403]);
      const m = await net();
      expect(m.coveredWithoutBirthDate).toBe(1);
      expect(m).not.toHaveProperty('covered');
      expect(JSON.stringify(m)).not.toContain('N net');
    }
    person('own').academy_coach_id = 'dana'; person('own').birth_date = null; // nobody of their own is left
    expect(await net()).toMatchObject({ members: [], coveredWithoutBirthDate: 2 });
    person('net').is_youth = true; // marked: not counted, and nothing hints at it
    expect((await net()).coveredWithoutBirthDate).toBe(1);
    as('dana');
    expect(await net()).not.toHaveProperty('coveredWithoutBirthDate');
  });
  it('a coach with no birth date does not cover, and whoever sets it sees why', async () => {
    person('guy').birth_date = null;
    expect(await reach()).toEqual([false, false, 403]);
    as('boss', 'runner', { roles: ['runner', 'academy_manager'], isStaff: true });
    const b = await body(setting.GET(url()));
    expect(b.coaches.map((c: Row) => c.id)).not.toContain('guy');
    expect(b.coachesWithoutBirthDate).toMatchObject([{ id: 'guy', name: 'N guy' }]);
    expect((await body(setting.POST(post({ coachId: 'dana', byId: 'guy', from: '2027-01-11', to: '2027-01-12' })))).code).toBe('cover_not_a_coach');
  });
  it('they can not be picked, and are not in the list to pick from', async () => {
    person('guy').birth_date = '2006-01-12';
    as('boss', 'runner', { roles: ['runner', 'academy_manager'], isStaff: true });
    expect((await body(setting.GET(url()))).coaches.map((c: Row) => c.id)).not.toContain('guy');
    expect((await body(setting.POST(post({ coachId: 'dana', byId: 'guy', from: '2027-01-11', to: '2027-01-12' })))).code).toBe('cover_not_a_coach');
  });
  it('people not read: nobody covers', async () => {
    down = (q) => q.table === 'athletes';
    expect([(await cover.coveredTrainees(d(), 'guy')).size, (await cover.coverersOf(d(), 'net')).size]).toEqual([0, 0]);
  });
});

describe('the conversation', () => {
  const talk = () => say('net', ['net', 'old words', BEFORE], ['dana', 'old answer', BEFORE], ['net', 'new words', AFTER]);
  const read = async () => (await body(chat.GET(url('?athleteId=net')))).messages?.map((m: Row) => m.text);
  it('a minute before is not there, a minute after is; the coach still has all of it', async () => {
    talk();
    expect(await body(chat.GET(url('?athleteId=net')))).toMatchObject({ covering: true, coverFrom: FROM, messages: [{ text: 'new words' }] });
    as('dana');
    const own = await body(chat.GET(url('?athleteId=net')));
    expect(own.messages).toHaveLength(3);
    expect(own).not.toHaveProperty('coverFrom');
  });
  it('the last minute of the last day is open; a minute later the next read of an open screen is refused', async () => {
    talk();
    NOW('2027-01-12T21:59:00Z'); expect(await read()).toEqual(['new words']);
    NOW('2027-01-12T22:01:00Z');
    expect((await chat.GET(url('?athleteId=net'))).status).toBe(403);
    expect((await chat.POST(post({ athleteId: 'net', text: 'x' }))).status).toBe(403);
  });
  it('they answer, and are never a member: a chat token opens nothing', async () => {
    talk();
    expect((await chat.POST(post({ athleteId: 'net', text: 'an answer' }))).status).toBe(200);
    expect(rooms.get(academyChannelId('net'))!.members).toEqual(['net', 'dana']);
    expect(await read()).toEqual(['new words', 'an answer']);
  });
  it('nothing since: empty, with the day it is read from', async () => {
    say('net', ['net', 'old words', BEFORE]);
    expect(await body(chat.GET(url('?athleteId=net')))).toMatchObject({ messages: [], coverFrom: FROM });
  });
  it('cancelled early, the trainee moved, a failed read: closed at once', async () => {
    talk();
    covers(); expect((await chat.GET(url('?athleteId=net'))).status).toBe(403);
    covers(C()); expect(await read()).toEqual(['new words']);
    person('net').academy_coach_id = 'third'; expect((await chat.GET(url('?athleteId=net'))).status).toBe(403);
    person('net').academy_coach_id = 'dana';
    down = (q) => q.table === 'app_settings'; expect((await chat.GET(url('?athleteId=net'))).status).toBe(403);
  });
  it('the list of conversations: no old words, no unread, not counted as waiting', async () => {
    say('net', ['net', 'old words', BEFORE]);
    const b = await body(inbox.GET(url()));
    const row = b.rows.find((r: Row) => r.athleteId === 'net');
    expect(row).toMatchObject({ covering: true, coverFrom: FROM, reason: 'quiet', lastText: null, lastAt: null, lastTraineeMessageAt: null, unreadCount: 0 });
    expect(b.counts.awaiting_reply).toBe(0);
    talk();
    expect((await body(inbox.GET(url()))).rows.find((r: Row) => r.athleteId === 'net')).toMatchObject({ reason: 'awaiting_reply', lastText: 'new words' });
  });
  it('waiting for an answer: an old question is not listed, counted or closed by them', async () => {
    say('net', ['net', 'old words', BEFORE]);
    expect(await body(unhandled.GET(url()))).toMatchObject({ rows: [], count: 0 });
    expect(await body(close.POST(post({ athleteId: 'net', askedAt: BEFORE })))).toMatchObject({ code: 'not_waiting' });
    talk();
    expect(await body(unhandled.GET(url()))).toMatchObject({ rows: [{ athleteId: 'net', lastText: 'new words', covering: true }], count: 1 });
    expect(await body(close.POST(post({ athleteId: 'net', askedAt: AFTER })))).toMatchObject({ closed: true });
    as('dana');
    say('net', ['net', 'old words', BEFORE]);
    expect(await body(unhandled.GET(url()))).toMatchObject({ count: 1 });
  });
});

describe('answers about a run', () => {
  const list = async () => body(feedback.GET(url('?list=1')));
  it('the list and its counts, on both sides of the first minute', async () => {
    answer('f1', BEFORE); answer('f2', AFTER);
    const b = await list();
    expect(b.items.map((i: Row) => [i.id, i.comment, i.pain])).toEqual([['f2', 'words f2', true]]);
    expect(b.counts).toMatchObject({ total: 1, pain: 1, wantsFeedback: 1, withComment: 1 });
    expect(await body(attention.GET(url()))).toMatchObject({ pain: 1, people: 1, total: 1 });
    expect(db.tables.workout_feedback.find((f) => f.id === 'f1')!.coach_last_read_at).toBeUndefined();
    as('dana');
    expect((await list()).counts.total).toBe(2);
    as('guy'); NOW('2027-01-12T22:01:00Z');
    expect((await list()).counts).toMatchObject({ total: 0, pain: 0 });
    expect(await body(attention.GET(url()))).toMatchObject({ total: 0 });
  });
  it('an old answer with a new message: only the message, here and in its thread', async () => {
    answer('f1', BEFORE, { coach_reply: 'old reply', coach_reply_at: BEFORE });
    inThread('f1', 'net', 'old line', BEFORE); inThread('f1', 'net', 'new line', AFTER);
    const [item] = (await list()).items;
    expect(item).toMatchObject({ beforeCover: true, comment: null, pain: null, painDetail: null, difficulty: null, feel: null, wantsFeedback: null, coachReply: null, coachReplyAt: null });
    expect(item.messages.map((m: Row) => m.body)).toEqual(['new line']);
    const t = await body(thread.GET(url(), at('f1')));
    expect(t.messages.map((m: Row) => m.body)).toEqual(['new line']);
    expect(t).toMatchObject({ coachReply: null, coverFrom: FROM });
    expect((await thread.POST(post({ body: 'an answer' }), at('f1'))).status).toBe(200);
  });
  it('an old one alone: no thread, no answer, no "handled"', async () => {
    answer('f1', BEFORE); inThread('f1', 'net', 'old line', BEFORE);
    expect((await thread.GET(url(), at('f1'))).status).toBe(404);
    expect((await thread.POST(post({ body: 'x' }), at('f1'))).status).toBe(404);
    expect((await reply.POST(post({ feedbackId: 'f1', reply: 'x' }))).status).toBe(404);
    expect(await body(handled.POST(post({ ids: ['f1'] })))).toEqual({ handled: 0 });
    expect(db.tables.workout_feedback[0]).toMatchObject({ coach_reply: null, coach_reply_at: null });
    answer('f2', AFTER);
    expect((await reply.POST(post({ feedbackId: 'f2', reply: 'x' }))).status).toBe(200);
    expect(await body(handled.POST(post({ ids: ['f1', 'f2'] })))).toEqual({ handled: 1 });
  });
  it('one run: the answer and what the watch asked, by the date', async () => {
    for (const [id, when] of [['1', BEFORE], ['2', AFTER]]) {
      answer(`f${id}`, when);
      db.tables.athlete_activities.push({ id: `r${id}`, athlete_id: 'net', garmin_activity_id: Number(id), distance: 5, start_time: when, perceived_rpe: 7, perceived_feel: 2 });
    }
    expect(await body(feedback.GET(url('?athleteId=net&activityId=1')))).toMatchObject({ existing: null, watchRpe: null, watchFeel: null, coverFrom: FROM });
    expect(await body(feedback.GET(url('?athleteId=net&activityId=2')))).toMatchObject({ existing: { comment: 'words f2', pain: true }, watchRpe: 7 });
  });
  it('for a reader who does not cover the row is the very same', () => {
    const f = { id: 'x', createdAt: BEFORE, messages: [] };
    expect(feedbackSinceCover(f, null)).toBe(f);
    expect(feedbackSinceCover(f, undefined)).toBe(f);
  });
});

describe('pain reports', () => {
  const ids = async () => (await body(reports.GET(url('?staff=1')))).items.map((i: Row) => i.id);
  it('the list, one report and an answer, on both sides', async () => {
    hurt('p1', BEFORE); hurt('p2', AFTER);
    expect(await ids()).toEqual(['p2']);
    expect((await report.GET(url(), at('p1'))).status).toBe(403);
    expect((await answerPain.POST(post({ text: 'x' }), at('p1'))).status).toBe(403);
    expect((await report.GET(url(), at('p2'))).status).toBe(200);
    expect((await answerPain.POST(post({ text: 'x' }), at('p2'))).status).toBe(200);
    expect(db.tables.pain_reports[0].seen_at).toBeUndefined();
    NOW('2027-01-12T21:59:00Z'); expect(await ids()).toEqual(['p2']);
    NOW('2027-01-12T22:01:00Z'); expect(await ids()).toEqual([]);
    expect((await report.GET(url(), at('p2'))).status).toBe(403);
    as('dana');
    expect((await ids()).sort()).toEqual(['p1', 'p2']);
  });
  it('one that is still open from before: that there is one, and nothing of it', async () => {
    hurt('p1', BEFORE);
    Object.assign(person('net'), { availability: 'injured', availability_since: BEFORE });
    const [m] = (await body(members.GET(url()))).covered;
    expect(m).toMatchObject({ athleteId: 'net', openReportBefore: true, availability: 'injured' });
    expect(JSON.stringify(m)).not.toMatch(/knee|note p1|severity/);
    db.tables.pain_reports[0].status = 'resolved';
    expect((await body(members.GET(url()))).covered[0].openReportBefore).toBe(false);
    down = (q) => q.table === 'pain_reports';
    expect((await body(members.GET(url()))).covered[0].openReportBefore).toBeNull();
    as('dana'); down = () => false;
    expect((await body(members.GET(url()))).members[0]).not.toHaveProperty('openReportBefore');
  });
});

describe('a limitation in the intake questionnaire', () => {
  const said = async () => (await body(members.GET(url()))).covered[0];
  it('that there is one, never its text; none, and not read', async () => {
    db.tables.academy_candidates.push({ id: 'c1', athlete_id: 'net' });
    db.tables.academy_characterizations.push({ candidate_id: 'c1', limitations: 'a secret knee' });
    const m = await said();
    expect(m.limitationOnFile).toBe(true);
    expect(JSON.stringify(m)).not.toContain('secret');
    db.tables.academy_characterizations[0].limitations = '  ';
    expect((await said()).limitationOnFile).toBe(false);
    for (const none of ['אין', ' לא. ', 'None', 'no', '-', '—', 'אין מגבלות', 'N/A']) {
      db.tables.academy_characterizations[0].limitations = none;
      expect([none, (await said()).limitationOnFile]).toEqual([none, false]);
    }
    for (const some of ['אין לי ברך בריאה', 'לא לרוץ בעליות', 'no hills', 'לא ידוע']) {
      db.tables.academy_characterizations[0].limitations = some;
      expect([some, (await said()).limitationOnFile]).toEqual([some, true]);
    }
    down = (q) => q.table === 'academy_characterizations';
    expect((await said()).limitationOnFile).toBeNull();
    down = () => false; as('dana');
    expect((await body(members.GET(url()))).members[0]).not.toHaveProperty('limitationOnFile');
  });
});

describe('the last day goes with each row, so an open screen can close it', () => {
  it('feedback, who said nothing, and pain reports: the covered have it, their own do not', async () => {
    answer('f2', AFTER); answer('f3', AFTER, { athlete_id: 'own' });
    hurt('p2', AFTER); hurt('p3', AFTER, { athlete_id: 'own' });
    const days = (rows: Row[]) => Object.fromEntries(rows.map((r) => [r.athleteId, r.coverTo ?? null]));
    expect(days((await body(feedback.GET(url('?list=1')))).items)).toEqual({ net: '2027-01-12', own: null });
    expect(days((await body(reports.GET(url('?staff=1')))).items)).toEqual({ net: '2027-01-12', own: null });
    db.tables.workout_feedback.length = 0;
    for (const id of ['net', 'own']) db.tables.athlete_activities.push({ id: `r-${id}`, athlete_id: id, garmin_activity_id: id === 'net' ? 7 : 8, distance: 5, start_time: AFTER, activity_type: 'running' });
    expect(days((await body(feedback.GET(url('?list=1')))).missing)).toEqual({ net: '2027-01-12', own: null });
  });
});

describe('who hears', () => {
  it('of what was written before, or at a time that is not known, whoever covers does not', async () => {
    for (const [when, hears] of [[BEFORE, false], [AFTER, true], [undefined, true], [null, false], [async () => BEFORE, false]] as const) {
      expect([when, (await painRecipientIds(d(), 'net', { at: when })).ids.includes('guy')]).toEqual([when, hears]);
      expect([when, (await feedbackRecipients(d(), 'net', when)).ids.includes('guy')]).toEqual([when, hears]);
      expect((await painRecipientIds(d(), 'net', { at: when })).ids).toContain('dana');
    }
  });
  it('two covers of one trainee: from the one that began first', async () => {
    db.tables.academy_trainee_coaches.push({ athlete_id: 'net', coach_id: 'dana' }, { athlete_id: 'net', coach_id: 'third' });
    covers(C({ coachId: 'third', from: '2027-01-11' }), C());
    expect((await cover.coveredTrainees(d(), 'guy')).get('net')!.from).toBe('2027-01-10');
    expect((await cover.coverOf(d(), 'guy', 'net'))!.from).toBe('2027-01-10');
    NOW('2027-01-12T22:01:00Z');
    expect(await cover.coverOf(d(), 'guy', 'net')).toBeNull();
  });
});

describe('the inbox row of whoever covers', () => {
  const rows = () => db.tables.scheduled_notifications.filter((n) => n.audience_id === 'guy');
  const listed = async () => (await cover.withoutOverCovers(d(), 'guy', rows() as Row[])).length;
  const badge = async () => [await real.unreadCountForAthlete('guy'), (await real.computeUnreadCounts(['guy'])).guy - 1];
  const alert = () => sendPainAlert(d(), { id: 'p1', athlete_id: 'net', area: 'knee', severity: 8, effect: 'stop', created_at: AFTER } as never);
  it('every sender says who hears only by the cover, and to which day', async () => {
    const { notifyTestSubmitted } = await import('@/lib/academy/loop-notify');
    await alert();
    await notifyTestSubmitted(d(), { athleteId: 'net' });
    as('net', 'runner');
    say('net');
    expect((await chat.POST(post({ text: 'a question' }))).status).toBe(200);
    for (const kind of ['pain_report', 'academy_test_submitted', 'academy_message']) {
      expect([kind, pushed.filter((p) => p.kind === kind && p.coverTo).map((p) => [p.to, p.coverTo])]).toEqual([kind, [['guy', '2027-01-12']]]);
      expect(pushed.some((p) => p.kind === kind && p.to === 'dana')).toBe(true);
    }
  });
  it('marked although nothing can be read any more, and when it is written after the last midnight', async () => {
    beforeRow = () => { down = (q) => ['app_settings', 'feature_enablements'].includes(q.table); };
    await alert();
    expect(rows().map((n) => n.created_by)).toEqual(['cover:2027-01-12']);
    expect(db.tables.scheduled_notifications.filter((n) => n.audience_id === 'dana').map((n) => n.created_by ?? null)).toEqual([null]);
    db.tables.scheduled_notifications.length = 0; down = () => false;
    NOW('2027-01-12T21:59:59Z');
    beforeRow = () => NOW('2027-01-12T22:00:01Z');
    await alert();
    expect(rows().map((n) => n.created_by)).toEqual(['cover:2027-01-12']);
    expect(await listed()).toBe(0);
  });
  it('the number on the icon and the list agree: on, made longer, ended early, over, not read', async () => {
    person('guy').last_seen_at = '2027-01-09T00:00:00Z';
    beforeRow = () => {};
    await alert();
    const both = async () => { const n = await listed(); expect(await badge()).toEqual([n, n]); return n; };
    expect(await both()).toBe(1);
    covers(C({ to: '2027-01-20' })); NOW('2027-01-14T10:00:00Z'); expect(await both()).toBe(1);
    covers(); NOW('2027-01-11T10:00:00Z'); expect(await both()).toBe(0);
    covers(C()); expect(await both()).toBe(1);
    down = (q) => q.table === 'app_settings'; expect(await both()).toBe(0);
    down = () => false; NOW('2027-01-12T22:01:00Z'); expect(await both()).toBe(0);
  });
  it('whoever runs the academy covers: they hear once, and the row is not of the cover', async () => {
    const roles = [{ extra_roles: ['academy_manager'] }, { extra_roles: ['admin'] }, { is_super_user: true }];
    for (const more of roles) {
      Object.assign(person('guy'), { extra_roles: [], is_super_user: false }, more);
      pushed.length = 0;
      await alert();
      expect([more, pushed.filter((p) => p.to === 'guy').map((p) => p.coverTo ?? null)]).toEqual([more, [null]]);
    }
  });
  it('a reminder about their own and a covered one: two rows, and only the covered name goes with the cover', async () => {
    const { runAskCoachLeaderReminders } = await import('@/lib/academy/ask-coach-unhandled-server');
    const ledger = { already: async () => false, claimFired: async () => true, releaseFired: async () => {}, markFired: async () => {} };
    NOW('2027-01-11T18:00:00Z');
    say('net', ['net', 'q', '2027-01-10T22:00:00.000Z']); say('own', ['own', 'q', '2027-01-10T22:00:00.000Z']);
    expect(await runAskCoachLeaderReminders(d(), new Date(), ledger as never)).toBe(2); // two people, however many rows
    const mine = pushed.filter((p) => p.to === 'guy').map((p) => [p.coverTo ?? null, /N net/.test(p.title + p.body), /N own/.test(p.title + p.body)]);
    expect(mine).toEqual([[null, false, true], ['2027-01-12', true, false]]);
    expect(pushed.filter((p) => p.to === 'dana')).toHaveLength(1);
    pushed.length = 0; person('guy').extra_roles = ['academy_manager'];
    await runAskCoachLeaderReminders(d(), new Date(), ledger as never);
    expect(pushed.filter((p) => p.to === 'guy').map((p) => p.coverTo ?? null)).toEqual([null]);
  });
  it('a row that did not come by a cover stays, and asks nothing', async () => {
    db.log.length = 0;
    expect(await cover.withoutOverCovers(d(), 'guy', [{ created_by: null, actor_athlete_id: 'net', last_sent_at: BEFORE }])).toHaveLength(1);
    expect(db.log).toHaveLength(0);
  });
});
