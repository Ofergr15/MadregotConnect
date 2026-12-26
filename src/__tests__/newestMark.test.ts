import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { CLUB_SCOPE_ID } from '@/lib/features/flags';

/**
 * R6-03: a coach and a pack leader marked the same practice differently. From a day on, with the switch, the newest mark by hand
 * decides on every screen; before that day, with the switch off, or when a table is not read, every screen says what it said.
 */
const h = vi.hoisted(() => ({ from: null as string | null }));
vi.mock('@/lib/attendance/newest-mark-from', () => ({ get NEWEST_MARK_FROM() { return h.from; } }));
vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', getStreamServerClient: () => { throw new Error('no chat here'); } }));
vi.mock('@/lib/auth/self-or-staff', () => {
  const caller = { athleteId: 'coach', isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] };
  const letIn = async () => ({ denied: null, caller });
  return { resolveVerifiedCaller: letIn, requireStaffCaller: letIn, requirePackLeader: letIn };
});
vi.mock('@/lib/athletes/test-caller-scope', async (orig) => ({ ...(await orig<object>()), callerVisibility: async () => ({ sees: () => true }) }));
let db: ReturnType<typeof make>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const real = await import('@/app/api/attendance/real/route');
const checkins = await import('@/app/api/attendance/checkins/route');
const register = await import('@/app/api/packs/[id]/attendance/route');
const { attendanceHistory, packMembers, packRegister } = await import('@/lib/packs/server');
const { writePackWeekSummaries } = await import('@/lib/packs/week-summary-server');
const { loadClubSummary } = await import('@/lib/club/summary');
const { loadClubMonthly } = await import('@/lib/club-numbers/server');
const { mergeMarks } = await import('@/lib/attendance/newest-mark');

const SUN = '2027-01-03', TUE = '2027-01-05', FRI = '2027-01-08';
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-08T12:00:00Z') });
afterAll(() => { vi.useRealTimers(); });

let unread: string | null = null;
function make() {
  return createMemoryDb({
    fail: (q) => (q.table === unread ? { code: '57014', message: 'timeout' } : null),
    unique: { pack_attendance: [['pack_id', 'session_date', 'athlete_id']] },
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      groups: ['id', 'name'],
      athletes: ['id', 'name', 'avatar_url', 'last_seen_at', 'status', 'group_id', 'is_academy', 'approved', 'role', 'created_at', 'removed_at', 'coach_id'],
      practice_presence: ['id', 'athlete_id', 'week_start', 'day', 'group_label', 'present', 'marked_by', 'marked_at'],
      practice_checkins: ['athlete_id', 'group_id', 'session_date', 'checked_in_at'],
      pack_attendance: ['id', 'pack_id', 'session_date', 'athlete_id', 'status', 'source', 'watch_note', 'marked_by', 'marked_at'],
      pack_week_summaries: ['pack_id', 'week_start', 'msg_by_day', 'items', 'attendance'],
      day_sessions: ['session_date', 'start_time', 'place', 'title', 'pack_paces', 'published_at'],
      weekly_plans: ['id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts', 'created_at'],
      workout_attendance: ['id', 'athlete_id', 'week_start_date', 'day_of_week', 'attending'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'route_preview'],
    },
  });
}
let n = 0;
const dayNo: Record<string, number> = { [TUE]: 2, [FRI]: 5 };
const coach = (id: string, present: boolean, at: string, date = TUE) => db.tables.practice_presence.push({
  id: `c${n += 1}`, athlete_id: id, week_start: SUN, day: dayNo[date], group_label: null, present, marked_by: 'coach', marked_at: `${date}T${at}:00Z`,
});
const pack = (id: string, status: string, source: string, at: string, date = TUE) => db.tables.pack_attendance.push({
  id: `p${n += 1}`, pack_id: 'p', session_date: date, athlete_id: id, status, source, watch_note: null, marked_by: source === 'leader' ? 'lead' : null, marked_at: `${date}T${at}:00Z`,
});
const ran = (id: string, date: string) => db.tables.athlete_activities.push({ id: `r${n += 1}`, athlete_id: id, start_time: `${date}T05:40:00+00:00`, distance: 12_000, duration: 3600, moving_duration: 3600, average_pace: 300, average_hr: null, activity_type: 'running', route_preview: null });

beforeEach(() => {
  unread = null; h.from = '2027-01-01'; n = 0; db = make();
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockClear().mockImplementation(() => {});
  db.tables.feature_enablements.push({ feature: 'attendance_newest_mark', scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled: true, set_by: null, set_at: null });
  db.tables.groups.push({ id: 'p', name: 'Group 1' });
  for (let i = 1; i <= 5; i += 1) db.tables.athletes.push({ id: `m${i}`, name: `M${i}`, avatar_url: null, last_seen_at: null, status: 'active', group_id: 'p', is_academy: false, approved: true, role: 'runner', created_at: '2026-01-01T00:00:00Z', removed_at: null, coach_id: null });
  for (const d of [TUE, FRI]) db.tables.day_sessions.push({ session_date: d, start_time: '05:30', place: null, title: 'Tempo', pack_paces: [], published_at: `${SUN}T00:00:00Z` });
  coach('m1', false, '08:00'); pack('m1', 'present', 'leader', '09:00'); // the leader's is the newest
  coach('m2', true, '08:00');                                          // only the coach
  ran('m3', TUE); pack('m3', 'present', 'watch', '07:00');              // nobody by hand
  pack('m4', 'absent', 'leader', '07:00'); coach('m4', true, '08:00');  // the coach's is the newest
  coach('m5', false, '08:00');                                         // only the coach
});

/** For the two pages that read half the database: every table's rows, whatever the filters; one that is not here is empty. */
const wide = () => {
  const chain = (table: string): unknown => new Proxy({}, {
    get: (_t, prop) => {
      if (typeof prop === 'symbol') return undefined;
      if (prop !== 'then') return () => chain(table);
      const answer = table === unread ? { data: null, error: { code: '57014', message: 'timeout' } } : { data: db.tables[table] ?? [], error: null };
      return (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(answer).then(ok, no);
    },
  });
  return { from: (table: string) => chain(table) } as never;
};

const members = () => packMembers(db.client as never, 'p');
/** What each screen says about the Tuesday. */
const SCREENS: Record<string, () => Promise<unknown>> = {
  'practice attendance': async () => {
    const r = await real.GET(new Request(`http://x/api/attendance/real?from=${TUE}&to=${TUE}`));
    return (await r.json()).days[0].presence;
  },
  'attendance by day': async () => {
    const r = await checkins.GET(new Request(`http://x/api/attendance/checkins?date=${TUE}`));
    return Object.fromEntries((await r.json()).rows.map((x: { athleteId: string; coachMark: boolean }) => [x.athleteId, x.coachMark]));
  },
  'the pack page, one day': async () => (await packRegister(db.client as never, 'p', TUE, await members())).rows.map((r) => r.status),
  'the pack page, last practices': async () => attendanceHistory(db.client as never, 'p', 8, 5, await members()),
  'the weekly summary': async () => { await writePackWeekSummaries(db.client as never, SUN); return db.tables.pack_week_summaries[0]?.attendance; },
  'the club page': async () => (await loadClubSummary(wide(), { isStaff: true }, new Date())).attendance.sessions
    .map((s) => [s.date, ...s.byPack.map((p) => [p.present, p.marked, p.missed?.map((m) => m.athleteId)])]),
  'the club numbers': async () => (await loadClubMonthly(wide(), '3m')).series.at(-1)?.attendance,
};
const TODAY: Record<string, unknown> = {
  'practice attendance': { m1: false, m2: true, m4: true, m5: false },
  'attendance by day': { m1: false, m2: true, m4: true, m5: false },
  'the pack page, one day': ['present', null, 'present', 'absent', null],
  'the pack page, last practices': [{ date: TUE, present: 2, total: 5 }],
  'the weekly summary': [{ date: TUE, present: 2, total: 5 }],
  'the club page': [[TUE, [2, 3, ['m4']]]],
  'the club numbers': { days: 1, rsvp: 0, came: 0, present: 2 },
};
const NEWEST: Record<string, unknown> = {
  'practice attendance': { m1: true, m2: true, m4: true, m5: false },
  'attendance by day': { m1: true, m2: true, m4: true, m5: false },
  'the pack page, one day': ['present', 'present', 'present', 'present', 'absent'],
  'the pack page, last practices': [{ date: TUE, present: 4, total: 5 }],
  'the weekly summary': [{ date: TUE, present: 4, total: 5 }],
  'the club page': [[TUE, [4, 5, ['m5']]]],
  'the club numbers': { days: 1, rsvp: 0, came: 0, present: 4 },
};

describe.each(Object.keys(SCREENS))('%s', (screen) => {
  it('the newest mark by hand decides, whoever made it', async () => { expect(await SCREENS[screen]()).toEqual(NEWEST[screen]); });
  it.each<[string, () => void]>([
    ['no first day is set', () => { h.from = null; }],
    ['the switch has no row', () => { db.tables.feature_enablements.length = 0; }],
    ['the switch is off', () => { db.tables.feature_enablements[0].enabled = false; }],
    ['the switch is not read', () => { unread = 'feature_enablements'; }],
    ['the practice was the day before the first day', () => { h.from = '2027-01-06'; }],
  ])('%s: as today', async (_n, set) => {
    set();
    expect(await SCREENS[screen]()).toEqual(TODAY[screen]);
  });
});

describe('a table that is not read: as today, and nobody becomes absent', () => {
  it.each(['practice attendance', 'attendance by day', 'the club numbers'])('the leaders\' marks, %s', async (screen) => {
    unread = 'pack_attendance';
    expect(await SCREENS[screen]()).toEqual(TODAY[screen]);
  });
  it.each(['the pack page, one day', 'the pack page, last practices', 'the weekly summary', 'the club page'])('the coaches\' marks, %s', async (screen) => {
    unread = 'practice_presence';
    expect(await SCREENS[screen]()).toEqual(TODAY[screen]);
  });
});

describe('a day that only the coach marked', () => {
  it('one correction: the pack\'s count has the watch in it', async () => {
    coach('m1', false, '08:00', FRI); for (const id of ['m2', 'm3', 'm4']) ran(id, FRI);
    const both = [{ date: TUE, present: 4, total: 5 }, { date: FRI, present: 3, total: 5 }];
    expect(await SCREENS['the pack page, last practices']()).toEqual([...both].reverse());
    expect(await SCREENS['the weekly summary']()).toEqual(both);
  });
  it('the club page leaves that day out, as before', async () => {
    coach('m1', false, '08:00', FRI);
    expect(await SCREENS['the club page']()).toEqual(NEWEST['the club page']);
  });
  it('no practice of the pack is known that day: not in its lists', async () => {
    db.tables.day_sessions.pop(); coach('m1', false, '08:00', FRI);
    expect(await SCREENS['the pack page, last practices']()).toEqual(NEWEST['the pack page, last practices']);
    expect(await SCREENS['the weekly summary']()).toEqual(NEWEST['the weekly summary']);
  });
});

describe('a register saved from a page that was open for a while', () => {
  const save = async () => {
    coach('m1', true, '07:30', FRI); pack('m2', 'present', 'leader', '07:00', FRI); coach('m5', true, '07:30', FRI);
    const marks = [
      { athleteId: 'm1', status: 'absent' }, { athleteId: 'm2', status: 'absent' }, { athleteId: 'm3', status: 'absent' },
      { athleteId: 'm4', status: 'present', changed: true }, { athleteId: 'm5', status: 'absent', changed: true },
    ];
    const r = await register.POST(new Request('http://x/api/packs/p/attendance', { method: 'POST', body: JSON.stringify({ date: FRI, marks }) }), { params: Promise.resolve({ id: 'p' }) });
    expect(r.status).toBe(200);
    const stored = Object.fromEntries(db.tables.pack_attendance.filter((x) => x.session_date === FRI).map((x) => [x.athlete_id, x.status]));
    return { stored, shown: (await r.json()).rows.map((x: { status: string | null }) => x.status) };
  };
  it('what the leader did not touch goes over no mark by hand, a coach\'s or a leader\'s', async () => {
    expect(await save()).toEqual({
      stored: { m2: 'present', m3: 'absent', m4: 'present', m5: 'absent' },
      shown: ['present', 'present', 'absent', 'present', 'absent'],
    });
  });
  it('the switch off: every mark is written, as today', async () => {
    db.tables.feature_enablements.length = 0;
    const all = ['absent', 'absent', 'absent', 'present', 'absent'];
    expect(await save()).toEqual({ stored: { m1: 'absent', m2: 'absent', m3: 'absent', m4: 'present', m5: 'absent' }, shown: all });
  });
});

describe('the marks', () => {
  const c = (at: string) => ({ athlete_id: 'a', week_start: SUN, day: 2, group_label: '1', present: true, marked_by: 'coach', marked_at: at });
  const l = (at: string, source = 'leader') => ({ pack_id: 'p', session_date: TUE, athlete_id: 'a', status: 'absent', source, marked_by: 'lead', marked_at: at });
  const who = (at: string, other: string, source?: string) => mergeMarks([c(at)], [l(other, source)], SUN, FRI).get(TUE)?.hand.get('a')?.markedBy;
  it('by the moment, not by the text; the same moment is the coach\'s; the watch never beats a hand', () => {
    expect(who('2027-01-05T08:00:00+00:00', '2027-01-05T09:30:00+02:00')).toBe('coach');
    expect(who('2027-01-05T08:00:00Z', '2027-01-05T08:00:01Z')).toBe('lead');
    expect(who('2027-01-05T08:00:00Z', '2027-01-05T08:00:00Z')).toBe('coach');
    expect(who('2027-01-05T08:00:00Z', '2027-01-05T10:00:00Z', 'watch')).toBe('coach');
  });
});

it('nothing here writes a mark', async () => {
  const marks = () => JSON.stringify([db.tables.practice_presence, db.tables.pack_attendance]);
  const before = marks();
  for (const read of Object.values(SCREENS)) await read();
  expect(marks()).toBe(before);
});
it('ships with its first day, the first of a month', async () => {
  const shipped = await vi.importActual<typeof import('@/lib/attendance/newest-mark-from')>('@/lib/attendance/newest-mark-from');
  expect(shipped.NEWEST_MARK_FROM).toBe('2027-02-01');
});

describe('around the first day it ships with', () => {
  const EVE = '2027-01-31', FIRST = '2027-02-01';
  /** What the attendance page of that day says, and whether the switch was asked for it. */
  const said = async (date: string) => {
    const from = vi.spyOn(db.client, 'from');
    const r = await checkins.GET(new Request(`http://x/api/attendance/checkins?date=${date}`));
    const asked = from.mock.calls.some(([t]) => t === 'feature_enablements');
    from.mockRestore();
    return { marks: Object.fromEntries((await r.json()).rows.map((x: { athleteId: string; coachMark: boolean }) => [x.athleteId, x.coachMark])), asked };
  };
  beforeEach(async () => {
    h.from = (await vi.importActual<typeof import('@/lib/attendance/newest-mark-from')>('@/lib/attendance/newest-mark-from')).NEWEST_MARK_FROM;
    for (const [day, date] of [EVE, FIRST].entries()) {
      db.tables.practice_presence.push({ id: `e${day}`, athlete_id: 'm1', week_start: EVE, day, group_label: null, present: false, marked_by: 'coach', marked_at: `${date}T08:00:00Z` });
      pack('m1', 'present', 'leader', '09:00', date);
    }
  });
  it('the switch on: nothing before it, and nothing is read; from it on the newest mark decides', async () => {
    expect(await said(EVE)).toEqual({ marks: { m1: false }, asked: false });
    expect(await said(FIRST)).toEqual({ marks: { m1: true }, asked: true });
  });
  it('the switch off, or not read: as today, before and after', async () => {
    unread = 'feature_enablements';
    for (const date of [EVE, FIRST]) expect((await said(date)).marks).toEqual({ m1: false });
    unread = null; db.tables.feature_enablements[0].enabled = false;
    for (const date of [EVE, FIRST]) expect((await said(date)).marks).toEqual({ m1: false });
  });
});
