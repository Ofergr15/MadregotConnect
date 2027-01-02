import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { FEATURES, isAdminOnlyFeature, SERVER_READ_FEATURES } from '@/lib/features/flags';
import { PACE_BAND_TABLE } from '@/lib/pace-band/resolve';
import { PIECES_FEATURE } from '@/lib/plan-execution/pieces';
import { MONITOR_MARK, MONITOR_SWITCH } from '@/lib/watch/monitor-only';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb, uid } from './helpers/memory-db';

/** GET /api/packs/:id/pace-view, the real route and the real grading on an in-memory club. docs/contracts/pack-pace-view.md. */
type Row = Record<string, any>;
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
const h = vi.hoisted(() => ({ told: [] as Record<string, any>[], sent: [] as Record<string, any>[], user: {} as Record<string, any>, broken: null as null | ((q: any) => boolean) }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => (h.user.none ? { ok: false, status: 401, reason: 'missing_token' } : { ok: true, user: h.user }), requireAthlete: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/feed/notify', async (orig) => ({ ...(await orig<object>()), notifyFeedInteraction: async (o: Record<string, any>) => { h.told.push(o); } }));
vi.mock('@/lib/notifications/once', async (orig) => ({ ...(await orig<object>()), notifyOnce: async (o: Record<string, any>) => { h.sent.push(o); } }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));

const id = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
const [G1, G2, G3, OTHER] = [901, 902, 903, 904].map(id);
const P = Array.from({ length: 10 }, (_, i) => id(i + 1));
const [ME, A, B, C, D] = P;
const TODAY = '2026-12-29', WEEK = '2026-12-27';
const step = (type: string, m: number, pace: number) => ({ type, durationType: 'distance', durationValue: m, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace + 10 });
/** 2 km easy and then 8 km at 4:40-4:50. The middle of the band is 285. */
const tempo = (dayOfWeek: number) => ({ dayOfWeek, name: 'טמפו', distanceMinKm: 10, steps: [{ order: 1, ...step('warmup', 2000, 350) }, { order: 2, ...step('active', 8000, 280) }] });
const easy = (dayOfWeek: number) => ({ dayOfWeek, name: 'קלה', distanceMinKm: 8, steps: [{ order: 1, ...step('active', 8000, 340) }] });
const long = (dayOfWeek: number) => ({ dayOfWeek, name: 'ארוכה', distanceMinKm: 24, steps: [{ order: 1, ...step('warmup', 4000, 350) }, { order: 2, ...step('active', 20000, 280) }] });
const plan = (...workouts: object[]) => {
  db.tables.weekly_plans.splice(0, 99, ...db.tables.weekly_plans.filter((p) => p.athlete_id));
  db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: `${WEEK}T00:00:00Z`, parsed_workouts: normalizeParsedWorkouts({ workouts }) });
};
const person = (pid: string, o: Row = {}) => db.tables.athletes.push({
  id: pid, coach_id: COACH_ID, name: `p${Number(pid.slice(-3))}`, avatar_url: null, email: 'secret@example.test', phone: 'tel-1', status: 'active', approved: true, is_academy: false, group_id: G1, role: 'runner', extra_roles: [],
  birth_date: '1980-01-01', is_youth: false, is_test_account: false, availability: null, default_hidden_fields: ['calories'], created_at: '2025-01-01T00:00:00Z', ...o,
});
/** A run of the tempo, the block at `pace`, with its card in the feed. */
const run = (who: string, pace: number, o: Row = {}, card: Row | null = {}) => {
  const rid = uid();
  const laps = [...Array.from({ length: 2 }, () => ({ distance: 1000, duration: 355, averagePace: 355 })), ...Array.from({ length: 8 }, () => ({ distance: 1000, duration: pace, averagePace: pace }))];
  const duration = 710 + 8 * pace;
  db.tables.athlete_activities.push({ id: rid, athlete_id: who, start_time: `${TODAY}T06:00:00Z`, distance: 10_000, duration, moving_duration: duration, average_pace: duration / 10, average_hr: 171, activity_type: 'running', source: 'garmin', garmin_activity_id: db.tables.athlete_activities.length + 1, laps, ...o });
  if (card) db.tables.feed_items.push({ id: uid(), type: 'activity', activity_id: rid, author_athlete_id: who, visibility: 'club', payload: {}, deleted_at: null, occurred_at: `${TODAY}T06:00:00Z`, ...card });
  return rid;
};
const turn = (enabled: boolean, scope: Row = { scope_type: 'club', scope_id: '*' }) => db.tables.feature_enablements.push({ feature: 'pack_pace_view', enabled, ...scope });
const as = (athleteId: string | null, more: Row = {}) => { h.user = { athleteId, email: 'x@example.test', role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false, canApprove: false, groupId: G1, ...more }; };
const row = (pid: string) => db.tables.athletes.find((r) => r.id === pid)!;
const cardOf = (pid: string) => db.tables.feed_items.find((r) => r.author_athlete_id === pid)!;
const runOf = (pid: string) => db.tables.athlete_activities.find((r) => r.athlete_id === pid)!;
const get = async (pack = G1, q = '') => {
  const { GET } = await import('@/app/api/packs/[id]/pace-view/route');
  const res = await GET(new Request(`http://x/api/packs/${pack}/pace-view${q}`, { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id: pack }) });
  return { status: res.status, body: await res.json() as Row, cache: res.headers.get('cache-control') };
};
/** Everybody who is named, in whichever group. */
const shown = (body: Row) => {
  const groups = [body.steady?.inRange, body.steady?.faster, body.steady?.slower, ...(body.repeats?.groups ?? []), body.distance?.full].filter(Boolean) as Row[];
  return groups.flatMap((g) => g.people as Row[]).map((p) => p.name).sort();
};
const call = async (path: string, method: string, body: unknown, params: Row) => {
  const mod = await import(/* @vite-ignore */ `../app/api/${path}/route.ts`) as Record<string, (r: Request, c: { params: Promise<any> }) => Promise<Response>>;
  const res = await mod[method](new Request('http://x/', { method, headers: { authorization: 'Bearer t' }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) }), { params: Promise.resolve(params) });
  return { status: res.status, body: await res.json() as Row, cache: res.headers.get('cache-control') };
};
const hide = (activity: string, hidden: unknown = true) => call('activities/[id]/pack-result', 'PUT', { hidden }, { id: activity });
const cheer = (body: unknown = {}, method = 'POST', pack = G1) => call('packs/[id]/cheer', method, body, { id: pack });
const range = (method: 'GET' | 'PUT' = 'GET', body: unknown = null, pack = G1) => call('packs/[id]/pace-range', method, body, { id: pack });
const saveRange = (list: Row[]) => db.tables.app_settings.push({ key: `pack_pace_range:${G1}`, value: JSON.stringify(list.map((e) => ({ by: null, at: '2026-12-01T00:00:00.000Z', ...e }))), updated_at: '2026-12-01T00:00:00.000Z' });
const reps = (dow: number) => ({ dayOfWeek: dow, name: '6x1000', distanceMinKm: 9, steps: [{ order: 1, ...step('warmup', 2000, 350) }, { order: 2, type: 'repeat', durationType: 'distance', durationValue: 0, targetType: 'no_target', repeatCount: 6, repeatSteps: [{ order: 1, ...step('interval', 1000, 220) }, { order: 2, type: 'recovery', durationType: 'distance', durationValue: 200, targetType: 'no_target' }] }] });
/** Everybody's run becomes the six repeats, each person with their own paces. The target ends at 230, so 233 is still in range. */
const runReps = (of: (who: string) => number[]) => { for (const a of db.tables.athlete_activities) {
  a.laps = [{ distance: 2000, duration: 710, averagePace: 355 }, ...of(a.athlete_id).flatMap((p) => [{ distance: 1000, duration: p, averagePace: p }, { distance: 200, duration: 90, averagePace: 450 }])];
  a.distance = 9200; a.duration = a.moving_duration = 710 + 6 * 325;
} };

beforeAll(async () => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T18:00:00+02:00`) }); await import('@/app/api/packs/[id]/pace-view/route'); }, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  h.broken = null; h.told = []; h.sent = [];
  vi.setSystemTime(new Date(`${TODAY}T18:00:00+02:00`));
  db = createMemoryDb({ schema: SCHEMA, unique: { feed_likes: [['feed_item_id', 'athlete_id']], app_settings: [['key']] }, fail: (q) => (h.broken?.(q) ? { code: '57014', message: 'canceled' } : null) });
  [[G1, 'Group 1', '2:30'], [G2, 'Group 2', '2:45'], [G3, 'Group 3', '3:00']].forEach(([gid, name, goal], i) => db.tables.groups.push({ id: gid, coach_id: COACH_ID, name, created_at: `2026-01-0${i + 1}T00:00:00Z`, pace_profile: { marathonGoal: `SUB ${goal}` } }));
  P.forEach((p) => person(p));
  plan(tempo(2), easy(3));
  // Eight ran, two did not. The target is 280-290 and the range 10, so 270-300 is in range.
  [[ME, 285], [A, 295], [B, 258], [C, 284], [D, 340], [P[5], 288], [P[6], 281], [P[7], 304]].forEach(([p, pace]) => run(p as string, pace as number));
  turn(true); as(ME);
});

describe('the switch', () => {
  it('is off by default, for an admin alone to turn on, and not named to members', () => {
    expect(FEATURES.pack_pace_view.defaultEnabled).toBe(false);
    expect(isAdminOnlyFeature('pack_pace_view')).toBe(true);
    expect(SERVER_READ_FEATURES).toContain('pack_pace_view');
  });
  it('off: 404 from every route for everybody, nothing about people is read and nothing is written', async () => {
    db.tables.feature_enablements.splice(0, 9); turn(true, { scope_type: 'athlete', scope_id: ME }); // one person's row opens nothing
    const read: string[] = [];
    h.broken = (q) => { read.push(`${q.op} ${q.table}`); return false; };
    for (const more of [{}, { isStaff: true, role: 'admin', roles: ['admin'] }]) {
      as(ME, more);
      for (const ask of [() => get(), () => hide(runOf(ME).id), () => cheer(), () => cheer({ presses: ['x'] }, 'DELETE'), () => range(), () => range('PUT', { steady: 5, repeats: 2, version: null })]) {
        expect(await ask()).toMatchObject({ status: 404, body: { code: 'feature_off' } });
      }
    }
    expect([...new Set(read)]).toEqual(['select feature_enablements']);
    expect(h.told).toEqual([]);
  });
});

describe('who gets an answer', () => {
  it('a member: three groups by name, the caller only in the counts and in their own block, and nothing else', async () => {
    const { status, body, cache } = await get();
    expect(status).toBe(200);
    expect(cache).toBe('private, no-store');
    expect(Object.keys(body).sort()).toEqual(['asOf', 'cheer', 'date', 'distance', 'notYet', 'ran', 'range', 'repeats', 'size', 'state', 'steady', 'workout', 'you']);
    expect(body).toMatchObject({ state: 'ran', date: TODAY, size: 10, ran: 8, notYet: 2, range: 10, repeats: null, distance: null, cheer: { people: 7, given: 0 } });
    expect(body.workout).toEqual({ name: 'טמפו', type: expect.any(String), kind: 'steady', km: 10, target: { minSec: 280, maxSec: 290 }, repeats: null });
    const p = (n: number) => ({ athleteId: id(n), name: `p${n}`, avatarUrl: null });
    expect(body.steady).toEqual({
      inRange: { count: 5, includesYou: true, people: [p(2), p(4), p(6), p(7)] },
      faster: { count: 1, includesYou: false, people: [{ ...p(3), sec: -22, orMore: false }] },
      slower: { count: 2, includesYou: false, people: [{ ...p(8), sec: 14, orMore: false }, { ...p(5), sec: 30, orMore: true }] },
      noPace: 0,
    });
    expect(body.you).toEqual({ ran: true, seenAs: 'name', result: { group: 'inRange', sec: 0, paceSec: 285 }, hide: { activityId: runOf(ME).id, hidden: false, always: false } });
    expect(JSON.stringify(body)).not.toMatch(/171|secret@|tel-1|1980|score|"sec":50|340/);
  });
  it('the caller off the pace: in the count of their group, with their real number in their own block alone', async () => {
    db.tables.athlete_activities.splice(db.tables.athlete_activities.indexOf(runOf(ME) as never), 1); db.tables.feed_items.splice(db.tables.feed_items.indexOf(cardOf(ME) as never), 1);
    run(ME, 335);
    const { body } = await get();
    expect(body.steady.slower).toMatchObject({ count: 3, includesYou: true });
    expect(shown(body)).not.toContain('p1');
    expect(body.you.result).toEqual({ group: 'slower', sec: 45, paceSec: 335 });
  });
  it('30 or more: the order among them is by name and says nothing', async () => {
    for (const [who, pace] of [[C, 345], [A, 400]] as const) { const r = runOf(who); const [w1, w2] = r.laps; r.laps = [w1, w2, ...Array.from({ length: 8 }, () => ({ distance: 1000, duration: pace, averagePace: pace }))]; r.duration = r.moving_duration = 710 + 8 * pace; }
    expect((await get()).body.steady.slower.people.map((p: Row) => [p.name, p.sec, p.orMore])).toEqual([['p8', 14, false], ['p2', 30, true], ['p4', 30, true], ['p5', 30, true]]);
  });
  it('no session: 401', async () => { h.user = { none: true }; expect((await get()).status).toBe(401); });
  it.each([
    ['another pack', G2, ME], ['a group that is none of the packs', OTHER, ME], ['nobody by that id', id(77), ME], ['an account with no runner', G1, null],
  ])('%s: 403, for the card and for the cheer', async (_n, pack, who) => {
    db.tables.groups.push({ id: OTHER, coach_id: 'other', name: 'Group 1' });
    as(who as string | null);
    expect(await get(pack as string)).toMatchObject({ status: 403, body: { code: 'not_member' } });
    expect(await cheer({}, 'POST', pack as string)).toMatchObject({ status: 403, body: { code: 'not_member' } });
  });
  it('"none", which the app asks to learn if the switch is on: 403, and nobody is read', async () => {
    const read: string[] = [];
    h.broken = (q) => { read.push(q.table); return false; };
    expect(await get('none')).toMatchObject({ status: 403, body: { code: 'not_member' } });
    expect([...new Set(read)]).toEqual(['feature_enablements']);
  });
  it.each(['admin', 'coach', 'academy_coach'])('staff (%s): a member like the others in their own pack, 403 in another', async (role) => {
    as(ME, { isStaff: true, isSuperUser: role === 'admin', role, roles: [role] });
    row(A).default_hidden_fields = ['pace'];
    expect(shown((await get()).body)).not.toContain('p2');
    expect((await get(G2)).status).toBe(403);
  });
  it('a pack leader gets what a member gets', async () => {
    db.tables.pack_leaders.push({ pack_id: G1, athlete_id: ME }); row(A).default_hidden_fields = ['pace'];
    expect(shown((await get()).body)).toEqual(['p3', 'p4', 'p5', 'p6', 'p7', 'p8']);
  });
  it('the pack of today decides, not the one of the session', async () => {
    row(ME).group_id = G2;
    expect(await get()).toMatchObject({ status: 403, body: { code: 'not_member' } });
  });
  it.each<[string, Row, string]>([
    ['under 21', { birth_date: '2008-01-01' }, 'not_open'], ['no birth date', { birth_date: null }, 'not_open'], ['marked as youth', { is_youth: true }, 'not_open'], ['the youth mark is not known', { is_youth: null }, 'not_open'],
    ['waiting for approval', { approved: false }, 'not_member'], ['paused', { status: 'paused' }, 'not_member'], ['removed', { status: 'removed' }, 'not_member'], ['a test account', { is_test_account: true }, 'not_member'],
  ])('a caller who is %s: 403 and no names, and no cheer', async (_n, o, code) => {
    Object.assign(row(ME), o);
    const { status, body } = await get();
    expect([status, body.code]).toEqual([403, code]);
    expect(JSON.stringify(body)).not.toMatch(/p\d/);
    expect([(await cheer()).status, db.tables.feed_likes.length]).toEqual([403, 0]);
  });
  it('an admin who views as a member gets that member\'s answer, may write nothing, and as somebody under 21 gets nothing', async () => {
    as(ME, { viewingAsBy: 'admin@example.test', isStaff: false });
    expect((await get()).body.steady.inRange.count).toBe(5);
    for (const ask of [() => hide(runOf(ME).id), () => cheer(), () => cheer({ presses: ['x'] }, 'DELETE'), () => range('PUT', { steady: 5, repeats: 2, version: null })]) expect(await ask()).toMatchObject({ status: 403, body: { code: 'view_as' } });
    row(ME).birth_date = '2008-01-01';
    expect((await get()).status).toBe(403);
  });
});

describe('who is not named', () => {
  /** p2 is nowhere in the answer; the groups still add up to `ran`. */
  const out = async (who = A) => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(JSON.stringify(body)).not.toContain(who);
    expect(shown(body)).toEqual(['p3', 'p4', 'p5', 'p6', 'p7', 'p8']);
    const { inRange, faster, slower, noPace } = body.steady;
    expect(inRange.count + faster.count + slower.count + noPace).toBe(body.ran);
    return body;
  };
  // The run is in the feed for the caller: they ran, with no pace to show.
  const counted: Array<[string, () => unknown]> = [
    ['hides pace always', () => { row(A).default_hidden_fields = ['calories', 'pace']; }],
    ['hides pace on this run', () => { cardOf(A).payload = { hiddenFields: ['pace'] }; }],
    ['hid the result from the pack', () => db.tables.app_settings.push({ key: `pack_hidden:${A}:${runOf(A).id}`, value: '{}', updated_at: 'x' })],
    ['marked another run of the day "only me"', () => { run(A, 300, { start_time: `${TODAY}T17:00:00Z`, distance: 3000 }, { visibility: 'private' }); }],
    ['is on a break', () => { Object.assign(row(A), { availability: 'paused', availability_since: '2026-12-01T00:00:00Z' }); }],
    ['is injured', () => { Object.assign(row(A), { availability: 'injured', availability_since: '2026-12-01T00:00:00Z' }); }],
    ['asked not to be on the boards', () => { row(A).leaderboard_opt_out = true; }],
    ['has a week of their own', () => { db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: A, week_start_date: WEEK, status: 'pushed', created_at: `${WEEK}T00:00:00Z`, parsed_workouts: normalizeParsedWorkouts({ workouts: [tempo(2)] }) }); }],
    ['is on an easy week', () => { db.tables.feature_enablements.push({ feature: 'easy_week_club_person', scope_type: 'athlete', scope_id: A, enabled: true, set_at: '2026-12-20T00:00:00Z' }); }],
    ['ran with another pack', () => { db.tables.activity_plan_matches.push({ activity_id: runOf(A).id, athlete_id: A, workout_key: 'day-2-part-1', ran_lane: 2 }); }],
    ['did another day\'s workout', () => { db.tables.activity_plan_matches.push({ activity_id: runOf(A).id, athlete_id: A, workout_key: 'day-3-part-1' }); }],
  ];
  it.each(counted)('%s: in the one number, with no reason', async (_n, change) => { change(); expect(await out()).toMatchObject({ ran: 8, notYet: 2, steady: { noPace: 1 } }); });
  // The caller does not find the run in the feed, or may not see the person: as if nothing came in.
  const unseen: Array<[string, () => unknown]> = [
    ['marked the run "only me"', () => { cardOf(A).visibility = 'private'; }],
    ['marked it "only me", deleted the card and made another', () => { Object.assign(cardOf(A), { visibility: 'private', deleted_at: 'x' }); db.tables.feed_items.push({ id: uid(), type: 'activity', activity_id: runOf(A).id, author_athlete_id: A, visibility: 'club', payload: {}, deleted_at: null }); }],
    ['has a second copy that is "only me"', () => { run(A, 292, { start_time: `${TODAY}T06:01:00Z`, source: 'strava' }, { visibility: 'private' }); }],
    ['took the card off the feed', () => { cardOf(A).deleted_at = 'x'; }],
    ['has no card in the feed', () => { db.tables.feed_items.splice(db.tables.feed_items.indexOf(cardOf(A) as never), 1); }],
    ['shared to a circle only', () => { cardOf(A).payload = { circleOnly: true }; }],
    ['shared to another pack', () => { cardOf(A).payload = { audienceGroupId: G2 }; }],
    ['is marked as youth', () => { row(A).is_youth = true; }],
    ['was blocked by the caller', () => { db.tables.athlete_blocks.push({ blocker_athlete_id: ME, blocked_athlete_id: A }); }],
    ['ran on another day', () => { runOf(A).start_time = '2026-12-28T06:00:00Z'; }],
  ];
  it.each(unseen)('%s: not among those who ran, and no cheer goes there', async (_n, change) => {
    change();
    expect(await out()).toMatchObject({ size: 10, ran: 7, notYet: 3, steady: { noPace: 0 }, cheer: { people: 6 } });
    await cheer();
    expect(db.tables.feed_likes.map((l) => l.feed_item_id)).not.toContain(cardOf(A)?.id ?? 'none');
    expect(h.told.map((t) => t.authorAthleteId)).not.toContain(A);
  });
  it.each<[string, Row]>([['waiting', { approved: false }], ['paused', { status: 'paused' }], ['removed', { status: 'removed' }], ['a test account', { is_test_account: true }], ['in another pack', { group_id: G2 }]])(
    '%s: not in the size of the pack either', async (_n, o) => { Object.assign(row(A), o); expect(await out()).toMatchObject({ size: 9, ran: 7, notYet: 2 }); });
  // The run is in the feed for the caller, so the count has it: without it, the numbers would single out one person of the feed.
  const onlyCounted: Array<[string, () => unknown]> = [
    ['is under 21', () => { row(A).birth_date = '2008-01-01'; }],
    ['has no birth date', () => { row(A).birth_date = null; }],
    ['the youth mark is not known', () => { row(A).is_youth = null; }],
    ['is marked as youth, for staff who find them in the feed', () => { row(A).is_youth = true; as(ME, { isStaff: true, role: 'coach', roles: ['coach'] }); }],
  ];
  it.each(onlyCounted)('%s: the count follows the feed, with no name, and a cheer reaches everybody who is counted', async (_n, change) => {
    change();
    expect(await out()).toMatchObject({ size: 10, ran: 8, notYet: 2, steady: { noPace: 1 }, cheer: { people: 7, given: 0 } });
    db.tables.feed_likes.push({ id: uid(), feed_item_id: cardOf(B).id, athlete_id: ME, created_at: '2026-12-29T10:00:00.000Z' });
    const { body } = await cheer();
    expect(body).toMatchObject({ added: 6, people: 7, given: 7 });
    expect(h.told.filter((t) => t.authorAthleteId === A)).toEqual([{ feedItemId: cardOf(A).id, authorAthleteId: A, actorAthleteId: ME, actorName: 'p1', kind: 'like', itemType: 'activity' }]);
    expect((await get()).body.cheer).toEqual({ people: 7, given: 7 });
    // The undo takes back the same ones, this one too, and leaves the cheer that was there before.
    expect((await cheer({ presses: [body.press] }, 'DELETE')).body).toEqual({ removed: 6, people: 7, given: 1 });
    expect(db.tables.feed_likes.map((l) => l.feed_item_id)).toEqual([cardOf(B).id]);
  });
  it.each(onlyCounted)('%s: the feed itself takes the viewer\'s cheer on that run, with the same notice', async (_n, change) => {
    change();
    h.user = { ...h.user, name: 'p1' };
    expect((await call('feed/like', 'POST', { itemId: cardOf(A).id, liked: true }, {})).status).toBe(200);
    expect(db.tables.feed_likes.map((l) => [l.feed_item_id, l.athlete_id])).toEqual([[cardOf(A).id, ME]]);
    const alone = h.told.splice(0);
    db.tables.feed_likes.splice(0, 9);
    await cheer();
    expect(h.told.filter((t) => t.authorAthleteId === A)).toEqual(alone);
  });
  it.each(onlyCounted)('%s: in "without repeats" and in "ran less" too, and the kilometres are of everybody who is counted', async (_n, change) => {
    change();
    plan(reps(2)); runReps(() => [225, 225, 225, 225, 225, 225]);
    let { body } = await get();
    expect(body).toMatchObject({ ran: 8, repeats: { watches: 7, noRepeats: 1 } });
    expect(shown(body)).not.toContain('p2');
    plan(long(2)); for (const a of db.tables.athlete_activities) a.distance = 24_000;
    ({ body } = await get());
    expect(body).toMatchObject({ ran: 8, distance: { km: 192, full: { count: 7 }, less: 1 } });
    expect(shown(body)).not.toContain('p2');
  });
  it('blocked by the caller, or not in the feed: not counted, whatever is known about them', async () => {
    row(A).birth_date = null;
    db.tables.athlete_blocks.push({ blocker_athlete_id: ME, blocked_athlete_id: A });
    expect(await out()).toMatchObject({ ran: 7, notYet: 3 });
    db.tables.athlete_blocks.splice(0, 9); cardOf(A).visibility = 'private';
    expect(await out()).toMatchObject({ ran: 7, notYet: 3 });
  });
  it('the reason never shows: within each kind, the same answer to the letter', async () => {
    const texts = async (kind: Array<[string, () => unknown]>, pick: string[]) => {
      const all: string[] = [];
      for (const [name, change] of kind.filter(([n]) => pick.includes(n))) { const keep = structuredClone(db.tables); change(); all.push(JSON.stringify((await get()).body)); for (const t of Object.keys(keep)) db.tables[t].splice(0, 9999, ...keep[t]); expect(name).toBeTruthy(); }
      return new Set(all).size;
    };
    expect(await texts(counted, ['hides pace always', 'hides pace on this run', 'hid the result from the pack', 'is injured', 'is on an easy week', 'ran with another pack'])).toBe(1);
    expect(await texts(unseen, ['marked the run "only me"', 'is marked as youth', 'was blocked by the caller', 'took the card off the feed'])).toBe(1);
  });
  it('whoever blocked the caller is still there, as in the feed: a missing name would tell of the block', async () => {
    const before = (await get()).body;
    db.tables.athlete_blocks.push({ blocker_athlete_id: A, blocked_athlete_id: ME });
    expect((await get()).body).toEqual(before);
  });
  it('an injury that was cleared does not count', async () => {
    Object.assign(row(A), { availability: 'active', availability_since: '2026-12-01T00:00:00Z' });
    expect(shown((await get()).body)).toContain('p2');
  });
  it('the caller who hides pace: counted without a name, their own result still theirs, and "show again" is not offered', async () => {
    row(ME).default_hidden_fields = ['pace'];
    const { body } = await get();
    expect(body.steady).toMatchObject({ inRange: { count: 4, includesYou: false }, noPace: 1 });
    expect(body.you).toMatchObject({ seenAs: 'number', result: { group: 'inRange', paceSec: 285 }, hide: { hidden: false, always: true } });
  });
  it('the caller\'s own "only me" run: not in the numbers, and it says so to them', async () => {
    cardOf(ME).visibility = 'private';
    const { body } = await get();
    expect(body).toMatchObject({ ran: 7, you: { ran: true, seenAs: 'none' }, cheer: { people: 7 } });
  });
  it('the caller did not run yet', async () => {
    db.tables.athlete_activities.splice(db.tables.athlete_activities.indexOf(runOf(ME) as never), 1);
    expect((await get()).body).toMatchObject({ ran: 7, you: { ran: false, seenAs: null, result: null, hide: null } });
  });
});

describe('few people', () => {
  it('under 6 with a pace: the numbers alone, no groups and not how many have no pace', async () => {
    for (const p of [C, D]) row(p).default_hidden_fields = ['pace'];
    expect((await get()).body.steady).toMatchObject({ noPace: 2 });
    row(B).default_hidden_fields = ['pace'];
    const { body } = await get();
    expect(body).toMatchObject({ state: 'ran', ran: 8, steady: null, repeats: null, distance: null, you: { seenAs: 'number', result: { group: 'inRange' } } });
    expect(JSON.stringify(body)).not.toMatch(/"p\d/);
  });
});

describe('the workout', () => {
  it('repeats: how many were in range in each, and names by how many of theirs were', async () => {
    plan(reps(2));
    // 200 is fast, and in range. 233 is the last that is. 234 is not.
    const of: Record<string, number[]> = { [ME]: [225, 225, 225, 225, 225, 234], [A]: [200, 225, 233, 225, 225, 225], [B]: [240, 240, 240, 240, 240, 240] };
    runReps((who) => of[who] ?? [225, 225, 225, 225, 225, 225]);
    const { body } = await get();
    expect(body).toMatchObject({ range: 3, steady: null, distance: null, workout: { kind: 'repeats', target: { minSec: 220, maxSec: 230 }, repeats: { count: 6, metres: 1000 } } });
    expect(body.repeats).toMatchObject({ inRangeByRepeat: [7, 7, 7, 7, 7, 6], watches: 8, noRepeats: 0 });
    expect(body.repeats.groups.map((g: Row) => [g.inRange, g.count, g.includesYou, g.people.map((p: Row) => p.name)])).toEqual([[6, 6, false, ['p2', 'p4', 'p5', 'p6', 'p7', 'p8']], [5, 1, true, []], [0, 1, false, ['p3']]]);
    expect(body.you.result).toEqual({ inRange: 5, of: 6 });
    expect(body.repeats.groups.reduce((n: number, g: Row) => n + g.inRange * g.count, 0)).toBe(body.repeats.inRangeByRepeat.reduce((a: number, b: number) => a + b, 0));
  });
  it('a watch that did not keep the repeats: one of those with none to show', async () => {
    plan(reps(2)); runReps(() => [225, 225, 225, 225, 225, 225]);
    runOf(A).laps = Array.from({ length: 9 }, () => ({ distance: 1000, duration: 290, averagePace: 290 }));
    const { body } = await get();
    expect(body.repeats).toMatchObject({ watches: 7, noRepeats: 1 });
    expect(shown(body)).not.toContain('p2');
  });
  it('long: who ran all of it by name, who ran less only as a number, and the kilometres of all', async () => {
    plan(long(2));
    for (const a of db.tables.athlete_activities) a.distance = a.athlete_id === B ? 14_500 : 24_000;
    row(A).default_hidden_fields = ['pace'];
    const { body } = await get();
    expect(body).toMatchObject({ range: null, steady: null, repeats: null, workout: { type: 'long_run', kind: 'distance', target: null }, ran: 8 });
    expect(body.distance).toEqual({ km: 183, full: { count: 6, includesYou: true, people: [4, 5, 6, 7, 8].map((n) => ({ athleteId: id(n), name: `p${n}`, avatarUrl: null })) }, less: 2 });
    expect(body.you).toMatchObject({ seenAs: 'name', result: { full: true } });
    expect(JSON.stringify(body)).not.toMatch(/p2|p3|14\.5|14500/);
  });
  it('long, and a leader marked them with another pack that day: among those who ran less, unless the run itself says which pack', async () => {
    plan(long(2)); for (const a of db.tables.athlete_activities) a.distance = 24_000;
    expect(shown((await get()).body)).toContain('p2');
    db.tables.pack_attendance.push({ id: uid(), athlete_id: A, session_date: TODAY, pack_id: G2, status: 'present', source: 'leader' });
    const { body } = await get();
    expect(shown(body)).not.toContain('p2');
    expect(body.distance).toMatchObject({ full: { count: 7 }, less: 1 });
    db.tables.activity_plan_matches.push({ activity_id: runOf(A).id, athlete_id: A, workout_key: 'day-2-part-1', ran_lane: 1 });
    expect(shown((await get()).body)).toContain('p2');
  });
  it.each<[string, Row, boolean]>([
    ['"assigned", which is no evidence', { resolved_lane: 1, lane_source: 'assigned' }, false], ['with no source', { resolved_lane: 1, lane_source: null }, false],
    ['by an earlier mark', { resolved_lane: 1, lane_source: 'attendance' }, true], ['off the watch', { resolved_lane: 1, lane_source: 'watch' }, true], ['by hand', { ran_lane: 1, resolved_lane: 2, lane_source: 'assigned' }, true],
  ])('long, the pack was saved on the run %s, and a leader marked another pack: only evidence on the run comes first', async (_n, saved, named) => {
    plan(long(2)); for (const a of db.tables.athlete_activities) a.distance = 24_000;
    db.tables.activity_plan_matches.push({ activity_id: runOf(A).id, athlete_id: A, workout_key: 'day-2-part-1', ...saved });
    expect(shown((await get()).body)).toContain('p2');
    db.tables.pack_attendance.push({ id: uid(), athlete_id: A, session_date: TODAY, pack_id: G2, status: 'present', source: 'leader' });
    expect(shown((await get()).body).includes('p2')).toBe(named);
  });
  it('long, no mark: the pack saved on the run, before the pack they are in', async () => {
    plan(long(2)); for (const a of db.tables.athlete_activities) a.distance = 24_000;
    db.tables.activity_plan_matches.push({ activity_id: runOf(A).id, athlete_id: A, workout_key: 'day-2-part-1', resolved_lane: 2, lane_source: 'assigned' });
    expect(shown((await get()).body)).not.toContain('p2');
  });
  it('long, and the leaders\' marks were not read: 503', async () => {
    plan(long(2));
    h.broken = (q) => q.table === 'pack_attendance';
    expect(await get()).toMatchObject({ status: 503, body: { code: 'not_read' } });
  });
  it('long, and fewer than 4 ran all of it: no names and not how many', async () => {
    plan(long(2));
    for (const a of db.tables.athlete_activities) a.distance = [ME, A, B].includes(a.athlete_id) ? 24_000 : 10_000;
    expect((await get()).body.distance).toEqual({ km: 122, full: null, less: null });
  });
  it('fewer than 4 ran: no kilometres either', async () => {
    plan(easy(2)); db.tables.feed_items.splice(3, 99);
    expect((await get()).body).toMatchObject({ ran: 3, workout: { type: 'easy', kind: 'distance' }, distance: { km: null, full: null, less: null } });
  });
  it('the layout: strides after a tempo are not the repeats, two equal sets at two paces say nothing, no pace written says nothing', async () => {
    const { shapeOf } = await import('@/lib/packs/pace-view');
    const set = (n: number, ...inner: Row[]) => ({ type: 'repeat', repeatCount: n, repeatSteps: inner });
    const kind = (...steps: Row[]) => shapeOf({ dayOfWeek: 2, name: 'x', steps } as never, 'tempo' as never).card.kind;
    expect(kind(step('warmup', 2000, 350), step('active', 8000, 280), set(4, step('interval', 100, 200)))).toBe('steady');
    expect(kind(step('warmup', 2000, 350), set(3, step('interval', 3000, 260), step('recovery', 500, 400)))).toBe('repeats');
    expect(kind(set(4, step('interval', 1000, 220), step('interval', 1000, 260)))).toBe('distance');
    expect(kind(step('warmup', 2000, 350), { type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' })).toBe('distance');
  });
  it('a published one-day session on a day the week leaves empty: who did it, and nothing about pace; a draft one is not there', async () => {
    plan(easy(3));
    db.tables.day_sessions.push({ id: uid(), session_date: TODAY, title: 'אימון גשר', steps: tempo(2).steps, quality: true, nutrition: [], published_at: null });
    expect((await get()).body.state).toBe('rest');
    db.tables.day_sessions[0].published_at = '2026-12-28T00:00:00Z';
    expect((await get()).body).toMatchObject({ state: 'ran', workout: { name: 'אימון גשר', kind: 'distance' }, distance: { full: { count: 8 } } });
  });
  it('nobody ran yet: what is planned, and the workouts around it', async () => {
    db.tables.athlete_activities.splice(0, 99);
    expect((await get()).body).toEqual({ state: 'before', date: TODAY, workout: expect.objectContaining({ kind: 'steady' }), last: null, next: { date: '2026-12-30', name: 'קלה', type: 'easy' } });
  });
  it('no workout that day: the last and the next, from published weeks alone', async () => {
    plan(tempo(0), easy(4), { dayOfWeek: 3, name: 'חיזוק כוח', steps: [] });
    const week = (start: string, status: string, ...w: object[]) => db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: start, status, created_at: `${start}T00:00:00Z`, parsed_workouts: normalizeParsedWorkouts({ workouts: w }) });
    const t = expect.any(String);
    expect((await get()).body).toEqual({ state: 'rest', date: TODAY, last: { date: '2026-12-27', name: 'טמפו', type: t }, next: { date: '2026-12-31', name: 'קלה', type: 'easy' } });
    plan(easy(2)); // today only: beyond it the weeks around
    db.tables.weekly_plans[0].parsed_workouts = normalizeParsedWorkouts({ workouts: [] });
    week('2027-01-03', 'draft', tempo(1)); week('2026-12-20', 'pushed', long(6));
    expect((await get()).body).toEqual({ state: 'rest', date: TODAY, last: { date: '2026-12-26', name: 'ארוכה', type: 'long_run' }, next: null });
    db.tables.weekly_plans.find((p) => p.week_start_date === '2027-01-03')!.status = 'pushed';
    expect((await get()).body.next).toMatchObject({ date: '2027-01-04' });
  });
  it('the week is not out: a day with no one-day session gets no card, never a rest day, whoever ran', async () => {
    const theDay = (session_date: string) => db.tables.day_sessions.push({ id: uid(), session_date, title: 'אימון גשר', steps: tempo(2).steps, quality: true, nutrition: [], published_at: '2026-12-26T00:00:00Z' });
    const NO_CARD = { status: 404, cache: 'private, no-store', body: { error: 'the week is not published yet', code: 'no_plan' } };
    db.tables.weekly_plans.splice(0, 9);
    expect(await get()).toEqual(NO_CARD);
    theDay('2026-12-27');
    expect(await get()).toEqual(NO_CARD);
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'draft', created_at: `${WEEK}T00:00:00Z`, parsed_workouts: normalizeParsedWorkouts({ workouts: [tempo(4)] }) });
    expect(await get()).toEqual(NO_CARD);
    db.tables.weekly_plans[0].status = 'pushed'; // out: now nobody trains today
    expect((await get()).body).toMatchObject({ state: 'rest', last: { date: '2026-12-27', name: 'אימון גשר' }, next: { date: '2026-12-31' } });
    db.tables.weekly_plans.splice(0, 9); theDay(TODAY);
    expect((await get()).body).toMatchObject({ state: 'ran', workout: { name: 'אימון גשר' } });
  });
  it('the week was not read: 503, never "not published"', async () => {
    h.broken = (q) => q.table === 'weekly_plans';
    expect(await get()).toMatchObject({ status: 503, body: { code: 'not_read' } });
  });
  it('the last seven days only', async () => {
    for (const d of ['2026-12-30', '2026-12-22', 'x', '2026-02-31']) expect(await get(G1, `?date=${d}`)).toMatchObject({ status: 400, body: { code: 'bad_date' } });
    expect(await get(G1, '?date=2026-12-23')).toMatchObject({ status: 404, body: { code: 'no_plan' } }); // in the window; that week was never published
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-20', status: 'pushed', created_at: '2026-12-20T00:00:00Z', parsed_workouts: normalizeParsedWorkouts({ workouts: [tempo(1)] }) });
    expect((await get(G1, '?date=2026-12-23')).status).toBe(200);
  });
});

describe('hide my result from the pack', () => {
  it('takes the name away and leaves the number, twice is once, and showing again brings it back', async () => {
    const before = (await get()).body;
    const mine = runOf(ME).id;
    for (let i = 0; i < 2; i += 1) expect(await hide(mine)).toMatchObject({ status: 200, body: { activityId: mine, hidden: true, paceHidden: true }, cache: 'private, no-store' });
    expect(db.tables.app_settings).toHaveLength(1);
    expect((await get()).body).toMatchObject({ ran: 8, you: { seenAs: 'number', hide: { hidden: true, always: false } }, steady: { inRange: { count: 4, includesYou: false }, noPace: 1 } });
    as(A);
    expect(shown((await get()).body)).not.toContain('p1');
    as(ME);
    expect(cardOf(ME)).toMatchObject({ visibility: 'club', payload: { hiddenFields: ['pace'] }, deleted_at: null });
    expect((await hide(mine, false)).body).toEqual({ activityId: mine, hidden: false, paceHidden: false });
    expect((await get()).body).toEqual(before);
  });
  it('only for that run: another day is as it was', async () => {
    plan(tempo(1), tempo(2));
    for (const p of P.slice(0, 7)) run(p, 285, { start_time: '2026-12-28T06:00:00Z' });
    await hide(runOf(ME).id);
    expect((await get(G1, '?date=2026-12-28')).body.steady.inRange.includesYou).toBe(true);
  });
  it('showing again clears the mark of a second copy of that day too', async () => {
    const copy = run(ME, 285, { start_time: `${TODAY}T06:01:00Z`, source: 'strava' }, null);
    await hide(copy);
    expect((await get()).body.you.seenAs).toBe('number');
    await hide(runOf(ME).id, false);
    expect((await get()).body.you.seenAs).toBe('name');
  });
  it('a mark that stayed under an id that is gone still hides that run, and showing again clears it', async () => {
    const key = `pack_hidden:${id(77)}:${runOf(ME).id}`;
    db.tables.app_settings.push({ key, value: '{}', updated_at: 'x' }, { key: `pack_hidden:${id(77)}:${uid()}`, value: '{}', updated_at: 'x' });
    expect((await get()).body).toMatchObject({ steady: { inRange: { count: 4, includesYou: false }, noPace: 1 }, you: { seenAs: 'number', hide: { hidden: true } } });
    await hide(runOf(ME).id, false);
    expect((await get()).body.you).toMatchObject({ seenAs: 'name', hide: { hidden: false } });
    expect(db.tables.app_settings).toHaveLength(1); // the other run's
  });
  it('a pace that is hidden by default still wins', async () => {
    row(ME).default_hidden_fields = ['pace'];
    await hide(runOf(ME).id, false);
    expect((await get()).body.you).toMatchObject({ seenAs: 'number', hide: { always: true } });
  });
  it('nobody hides or shows for another, staff not either; a bad body or id writes nothing', async () => {
    for (const more of [{}, { isStaff: true, isSuperUser: true, role: 'admin', roles: ['admin'] }]) { as(ME, more); expect(await hide(runOf(A).id)).toMatchObject({ status: 404, body: { code: 'not_found' } }); }
    expect((await hide('x')).status).toBe(404);
    expect(await hide(runOf(ME).id, 'yes')).toMatchObject({ status: 400, body: { code: 'bad_body' } });
    expect(db.tables.app_settings).toEqual([]);
  });
  it('not saved is said', async () => {
    h.broken = (q) => q.table === 'app_settings';
    expect(await hide(runOf(ME).id)).toMatchObject({ status: 503, body: { code: 'not_saved' } });
  });
});

describe('hiding the result hides the run\'s pace for others too', () => {
  const mine = () => runOf(ME).id;
  /** The card as the feed gives it to p3: the real projection, with the run beside it as the feed's own read brings it. */
  const item = async () => {
    const [{ projectFeedItem }, { loadFeedContext }] = [await import('@/lib/feed/project'), await import('@/lib/feed/context')];
    const card = { ...cardOf(ME), athlete_activities: runOf(ME), athletes: { id: ME, name: 'p1', avatar_url: null, role: 'runner', extra_roles: [], groups: null } };
    return projectFeedItem(card as never, await loadFeedContext(db.client as never, [card] as never, { athleteId: B, isStaff: false })) as unknown as Row;
  };
  const patch = async (body: Row) => expect((await call('feed/items/[id]', 'PATCH', body, { id: cardOf(ME).id })).status).toBe(200);
  const stored = () => cardOf(ME).payload?.hiddenFields ?? [];
  const again = async (paceHidden: boolean) => expect((await hide(mine(), false)).body).toEqual({ activityId: mine(), hidden: false, paceHidden });
  it('hide: the card in the feed keeps its pace for another member (31.12.2026: pace is no longer hideable there); showing again brings the card back as it was', async () => {
    Object.assign(cardOf(ME), { payload: { tag: 'x', hiddenFields: ['calories'] }, body: 'words' });
    const before = await item();
    expect(before.activity.averagePace).toBeGreaterThan(0);
    await hide(mine());
    const { activity } = await item();
    // "Hide my result" is the pack view's and the records' alone now: the feed card and the run's page show the pace as before.
    expect(activity).toEqual(before.activity);
    expect(activity.averagePace).toBeGreaterThan(0);
    expect(cardOf(ME)).toMatchObject({ body: 'words', payload: { tag: 'x', hiddenFields: ['calories', 'pace'], paceByPack: true } });
    expect((await get()).body.you).toMatchObject({ seenAs: 'number', hide: { hidden: true, always: false } }); // so "show again" is offered
    await again(false);
    expect(cardOf(ME).payload).toEqual({ tag: 'x', hiddenFields: ['calories'] });
    expect(await item()).toEqual(before);
  });
  it('pace they hid before: showing the result again leaves it hidden, also after two presses', async () => {
    cardOf(ME).payload = { hiddenFields: ['pace'] };
    await hide(mine()); await hide(mine()); await again(true);
    expect(stored()).toEqual(['pace']);
    expect((await get()).body.you).toMatchObject({ seenAs: 'number', hide: { hidden: false, always: true } });
  });
  it('two presses of a hide that was the first: still taken back', async () => {
    await hide(mine()); await hide(mine()); await again(false);
    expect(stored()).toEqual([]);
  });
  it('pace hidden on every run: stays, also when the setting came after the run or after the hide', async () => {
    await hide(mine()); row(ME).default_hidden_fields = ['pace'];
    await again(true);
    expect(cardOf(ME).payload).toEqual({ hiddenFields: ['pace'] });
  });
  // 31.12.2026: the runner can no longer hide pace on the card themselves, so a save that says so writes no pace and the result's hide is taken back as before.
  it.each<[string, Row]>([['the list', { hiddenFields: ['pace'] }], ['a change', { hiddenChange: { hide: ['pace'] } }]])('pace they try to hide themselves meanwhile (%s): not stored, showing again takes the result back', async (_n, body) => {
    await hide(mine());
    // The marks can't be read at that moment, and the switch is off: the save is as ever.
    db.tables.feature_enablements.splice(0, 9); h.broken = (q) => q.table === 'app_settings';
    await patch(body);
    h.broken = null; turn(true);
    await again(false);
    expect(stored()).not.toContain('pace');
  });
  it.each<[string, Row]>([['the words', { body: 'new' }], ['a tag', { tag: 'x' }], ['another detail', { hiddenChange: { hide: ['calories'] } }]])('a save of %s says nothing about pace: showing again still takes it back', async (_n, body) => {
    await hide(mine()); await patch(body); await again(false);
    expect(stored()).not.toContain('pace');
  });
  it('they showed the pace themselves meanwhile: the result stays hidden, and showing it again changes nothing on the card', async () => {
    await hide(mine()); await patch({ hiddenChange: { show: ['pace'] } });
    expect((await get()).body.you.hide.hidden).toBe(true);
    await again(false);
    expect(stored()).toEqual([]);
  });
  it('every card of the run and of its copy, a deleted one too, and no other run\'s', async () => {
    const copy = run(ME, 285, { start_time: `${TODAY}T06:01:00Z`, source: 'strava' });
    const other = run(ME, 300, { start_time: `${TODAY}T17:00:00Z`, distance: 3000 });
    db.tables.feed_items.push({ id: uid(), type: 'activity', activity_id: mine(), author_athlete_id: ME, visibility: 'club', payload: null, deleted_at: 'x' });
    const lists = () => db.tables.feed_items.filter((c) => c.author_athlete_id === ME).map((c) => [c.activity_id === copy ? 'copy' : c.activity_id === other ? 'other' : 'run', c.payload?.hiddenFields ?? []]);
    await hide(mine());
    expect(lists()).toEqual([['run', ['pace']], ['copy', ['pace']], ['other', []], ['run', ['pace']]]);
    await again(false);
    expect(lists()).toEqual([['run', []], ['copy', []], ['other', []], ['run', []]]);
  });
  it('a write that failed in the middle: said, the result stays hidden, and the next press goes on', async () => {
    h.broken = (q) => q.table === 'feed_items' && q.op === 'update';
    expect(await hide(mine())).toMatchObject({ status: 503, body: { code: 'not_saved' } });
    h.broken = null;
    expect((await get()).body.you.hide.hidden).toBe(true);
    await hide(mine());
    expect(stored()).toEqual(['pace']);
    h.broken = (q) => q.table === 'app_settings' && q.op === 'delete';
    expect((await hide(mine(), false)).status).toBe(503);
    h.broken = null;
    expect((await get()).body.you.hide.hidden).toBe(true);
    await again(false);
    expect((await get()).body.you.seenAs).toBe('name');
  });
  it('nobody is told on their card who hid it: the answer to others has no trace of the pack', async () => {
    await hide(mine());
    expect((await item()).payload).toEqual({ hiddenFields: ['pace'] });
    expect(cardOf(ME).payload).toEqual({ hiddenFields: ['pace'], paceByPack: true });
  });
  it('the record boards go by it: no time from that run for another member, and back with "show again"', async () => {
    const { readHiddenPaceRuns, withoutHiddenPace } = await import('@/lib/prs/hidden-pace-board');
    const board = { buckets: [{ key: '5k', entries: [{ athleteId: ME, activityId: mine() }] }], breaks: { '5k': { [ME]: [{ activityId: mine() }] } } };
    const seen = async (athleteId: string, isStaff = false) => {
      const left = withoutHiddenPace(board as never, (await readHiddenPaceRuns(db.client as never, { athleteId, isStaff }))!, athleteId) as typeof board;
      return [left.buckets[0].entries.length, Object.keys(left.breaks['5k']).length];
    };
    expect(await seen(B)).toEqual([1, 1]);
    await hide(mine());
    expect([await seen(B), await seen(ME), await seen(B, true)]).toEqual([[0, 0], [1, 1], [1, 1]]);
    await again(false);
    expect(await seen(B)).toEqual([1, 1]);
  });
  it('switch off: nothing is written', async () => {
    db.tables.feature_enablements.splice(0, 9);
    expect((await hide(mine())).status).toBe(404);
    expect([stored(), db.tables.app_settings]).toEqual([[], []]);
  });
});

describe('cheer the pack', () => {
  const likes = () => db.tables.feed_likes.filter((l) => l.athlete_id === ME);
  it('one cheer and one notice for each person, a second press adds nothing, and the undo takes off only its own', async () => {
    db.tables.feed_likes.push({ id: uid(), feed_item_id: cardOf(A).id, athlete_id: ME, created_at: '2026-12-29T10:00:00.000Z' }, { id: uid(), feed_item_id: cardOf(B).id, athlete_id: C, created_at: '2026-12-29T10:00:00.000Z' });
    expect((await get()).body.cheer).toEqual({ people: 7, given: 1 });
    const first = await cheer();
    expect(first).toMatchObject({ status: 200, body: { added: 6, people: 7, given: 7, press: expect.any(String) }, cache: 'private, no-store' });
    expect(h.told.map((t) => t.authorAthleteId).sort()).toEqual([B, C, D, P[5], P[6], P[7]].sort());
    expect(h.told[0]).toMatchObject({ actorAthleteId: ME, actorName: 'p1', kind: 'like', itemType: 'activity' });
    vi.setSystemTime(new Date(`${TODAY}T18:01:00+02:00`));
    expect((await cheer()).body).toEqual({ added: 0, press: null, people: 7, given: 7 });
    expect(h.told).toHaveLength(6);
    expect((await get()).body.cheer).toEqual({ people: 7, given: 7 });
    expect((await cheer({ presses: [first.body.press] }, 'DELETE')).body).toEqual({ removed: 6, people: 7, given: 1 });
    expect(likes().map((l) => l.feed_item_id)).toEqual([cardOf(A).id]);
    expect(db.tables.feed_likes.filter((l) => l.athlete_id === C)).toHaveLength(1);
    expect((await cheer({ presses: [first.body.press] }, 'DELETE')).body.removed).toBe(0);
  });
  it('two presses at the same moment: one cheer and one notice each', async () => {
    const both = await Promise.all([cheer(), cheer()]);
    expect(both.reduce((n, r) => n + r.body.added, 0)).toBe(7);
    expect([likes().length, h.told.length]).toEqual([7, 7]);
  });
  it('somebody with two runs that day gets one, on the longest; the hidden result is cheered like the others', async () => {
    run(A, 300, { start_time: `${TODAY}T17:00:00Z`, distance: 3000 });
    db.tables.app_settings.push({ key: `pack_hidden:${B}:${runOf(B).id}`, value: '{}', updated_at: 'x' });
    await cheer();
    expect(h.told.filter((t) => t.authorAthleteId === A).map((t) => t.feedItemId)).toEqual([cardOf(A).id]);
    expect(h.told.map((t) => t.authorAthleteId)).toContain(B);
    expect(h.told.map((t) => t.authorAthleteId)).not.toContain(ME);
  });
  it('a day with no workout: nothing to cheer', async () => {
    plan(tempo(4));
    expect((await cheer()).body).toEqual({ added: 0, press: null, people: 0, given: 0 });
  });
  it('bad input, and not saved', async () => {
    expect(await cheer({ date: '2026-12-01' })).toMatchObject({ status: 400, body: { code: 'bad_date' } });
    for (const presses of [undefined, [], ['x'], Array(6).fill('2026-12-29T10:00:00.000Z')]) expect(await cheer({ presses }, 'DELETE')).toMatchObject({ status: 400, body: { code: 'bad_body' } });
    h.broken = (q) => q.table === 'feed_likes' && q.op !== 'select';
    expect(await cheer()).toMatchObject({ status: 503, body: { code: 'not_saved' } });
    expect(h.told).toEqual([]);
  });
});

describe('a runner who hides pace: nothing that comes from it leaves for anybody else', () => {
  const KEYS = /hidden|reason|percent|score|average|avg|duration|"laps"|ring|status/i;
  type Layout = 'steady' | 'repeats' | 'long' | 'easy';
  /** The same run at another pace: every field a pace could be read from. */
  const setPace = (who: string, pace: number, layout: Layout) => {
    const a = runOf(who);
    a.laps = layout === 'repeats'
      ? [{ distance: 2000, duration: 710, averagePace: 355 }, ...Array.from({ length: 6 }, () => [{ distance: 1000, duration: pace, averagePace: pace }, { distance: 200, duration: 90, averagePace: 450 }]).flat()]
      : [...Array.from({ length: 2 }, () => ({ distance: 1000, duration: 355, averagePace: 355 })), ...Array.from({ length: 8 }, () => ({ distance: 1000, duration: pace, averagePace: pace }))];
    a.duration = a.moving_duration = (a.laps as Row[]).reduce((n, l) => n + l.duration, 0);
    a.average_pace = a.duration / (a.distance / 1000);
  };
  const lay = (layout: Layout) => {
    if (layout === 'repeats') { plan(reps(2)); runReps(() => [225, 225, 225, 225, 225, 225]); }
    if (layout === 'long') { plan(long(2)); for (const a of db.tables.athlete_activities) a.distance = 24_000; }
    if (layout === 'easy') plan(easy(2));
  };
  const PACES: Record<Layout, number[]> = { steady: [285, 258, 200, 310, 420], repeats: [225, 200, 233, 234, 300], long: [285, 200, 420], easy: [340, 200, 420] };
  const hides: Record<string, () => void> = {
    'on every run': () => { row(A).default_hidden_fields = ['pace']; },
    'on this run': () => { cardOf(A).payload = { hiddenFields: ['pace'] }; },
  };
  /** Only the first `n` of the others, with p2, have a run in the feed. */
  const only = (n: number) => { const stay = [A, ...[ME, B, C, D, P[5], P[6], P[7]].slice(0, n)]; db.tables.feed_items.splice(0, 99, ...db.tables.feed_items.filter((c) => stay.includes(c.author_athlete_id))); };
  /** What `ask` gives, at each pace of p2. */
  const at = async (layout: Layout, ask: () => Promise<Row>) => { const all: string[] = []; for (const p of PACES[layout]) { setPace(A, p, layout); all.push(JSON.stringify(await ask())); } return new Set(all); };
  const layouts: Layout[] = ['steady', 'repeats', 'long', 'easy'];
  const cases = layouts.flatMap((layout) => Object.keys(hides).map((how) => [layout, how] as const));

  it.each(['steady', 'repeats'] as const)('%s: with nothing hidden the pace does change the answer, so these tests can see it', async (layout) => {
    lay(layout);
    expect((await at(layout, get)).size).toBeGreaterThan(1);
  });
  it.each(cases)('the card, %s, pace hidden %s: the same answer to the letter at every pace, with many and with few, for a member, a leader and staff', async (layout, how) => {
    lay(layout); hides[how]();
    db.tables.pack_leaders.push({ pack_id: G1, athlete_id: D });
    const keep = structuredClone(db.tables.feed_items);
    for (const n of [7, 6, 5, 4, 3, 1, 0]) {
      db.tables.feed_items.splice(0, 99, ...structuredClone(keep)); only(n);
      for (const [who, more] of [[ME, {}], [D, {}], [ME, { isStaff: true, role: 'coach', roles: ['coach'] }]] as const) {
        as(who, more);
        const answers = await at(layout, get);
        expect(answers.size).toBe(1);
        const { status, body } = JSON.parse([...answers][0]) as Row;
        expect([status, body.state, body.ran]).toEqual([200, 'ran', n + 1]);
        expect(shown(body)).not.toContain('p2');
        expect(JSON.stringify(body)).not.toContain(A);
        // The one number is a number, and no word in the answer says why.
        expect(JSON.stringify({ ...body, you: null })).not.toMatch(KEYS);
        if (body.steady) expect(body.steady.noPace).toBe(1);
        if (body.repeats) expect([body.repeats.noRepeats, body.repeats.watches, Math.max(...body.repeats.inRangeByRepeat) <= n]).toEqual([1, n, true]);
        if (body.distance?.full) expect(body.distance.less).toBe(n + 1 - body.distance.full.count);
        if (n < 6) expect([body.steady, body.repeats]).toEqual([null, null]);
      }
    }
  });
  it.each(cases)('the runner alone, %s, pace hidden %s: still their own result', async (layout, how) => {
    lay(layout); hides[how](); as(A);
    const { body } = await get();
    expect(body.you).toMatchObject({ ran: true, seenAs: 'number', hide: { always: true } });
    expect(body.you.result).toEqual({ steady: { group: 'inRange', sec: 5, paceSec: 295 }, repeats: { inRange: 6, of: 6 }, long: { full: true }, easy: { full: true } }[layout]);
  });
  it.each(Object.keys(hides))('a day with no workout, pace hidden %s: nothing about a run', async (how) => {
    plan(tempo(4)); hides[how]();
    const answers = await at('steady', get);
    expect(answers.size).toBe(1);
    expect(Object.keys((JSON.parse([...answers][0]) as Row).body).sort()).toEqual(['date', 'last', 'next', 'state']);
  });
  it.each(Object.keys(hides))('the cheer, its undo and the range, pace hidden %s: the same answers at every pace, numbers of people alone', async (how) => {
    hides[how](); db.tables.pack_leaders.push({ pack_id: G1, athlete_id: ME });
    const answers = await at('steady', async () => {
      const on = (await cheer()).body, off = (await cheer({ presses: [on.press] }, 'DELETE')).body;
      return { on, off, range: (await range()).body };
    });
    expect(answers.size).toBe(1);
    expect(JSON.parse([...answers][0])).toMatchObject({ on: { added: 7, press: expect.any(String), people: 7, given: 7 }, off: { removed: 7, people: 7, given: 0 } });
    expect(Object.keys((JSON.parse([...answers][0]) as Row).on).sort()).toEqual(['added', 'given', 'people', 'press']);
  });
  it.each(Object.keys(hides))('"hide my result", pace hidden %s: another gets only "not found", the runner only what they set', async (how) => {
    hides[how]();
    const theirs = await at('steady', () => hide(runOf(A).id));
    expect(theirs.size).toBe(1);
    expect((JSON.parse([...theirs][0]) as Row)).toMatchObject({ status: 404, body: { error: 'not found', code: 'not_found' } });
    as(A);
    for (const hidden of [true, false]) expect((await hide(runOf(A).id, hidden)).body).toEqual({ activityId: runOf(A).id, hidden, paceHidden: true }); // it was theirs before
  });
  it.each(Object.keys(hides))('the notices of a cheer, pace hidden %s: the real words, in both languages, say who cheered and no number', async (how) => {
    hides[how]();
    const { notifyFeedInteraction } = await vi.importActual<typeof import('@/lib/feed/notify')>('@/lib/feed/notify');
    const texts = await at('steady', async () => {
      h.told = []; h.sent = []; db.tables.feed_likes.splice(0, 99);
      await cheer();
      for (const t of h.told) await notifyFeedInteraction({ ...t, actorName: 'שם' } as never);
      return h.sent.map((n) => ({ to: n.athleteId, kind: n.kind, he: n.copy('he'), en: n.copy('en') }));
    });
    expect(texts.size).toBe(1);
    const sent = JSON.parse([...texts][0]) as Row[];
    expect(sent.map((n) => n.to).sort()).toEqual([A, B, C, D, P[5], P[6], P[7]].sort());
    for (const n of sent) { expect(n.kind).toBe('kudos'); expect(JSON.stringify([n.he, n.en])).toContain('שם'); expect(JSON.stringify([n.he, n.en])).not.toMatch(/\d|קצב|pace/i); }
  });
});

describe('the range', () => {
  const leader = () => db.tables.pack_leaders.push({ pack_id: G1, athlete_id: ME });
  const body = (o: Row = {}) => ({ steady: 15, repeats: 5, version: null, ...o });
  it('a leader of that pack sets it from tomorrow on; today and before stay by their own day', async () => {
    leader();
    expect((await range()).body).toEqual({ steady: 10, repeats: 3, next: null, changed: null, version: null, limits: { steady: { min: 5, max: 20 }, repeats: { min: 2, max: 8 } } });
    const saved = await range('PUT', body());
    expect(saved).toMatchObject({ status: 200, body: { steady: 10, repeats: 3, next: { from: '2026-12-30', steady: 15, repeats: 5 }, changed: { byName: 'p1' }, version: expect.any(String) } });
    expect((await get()).body).toMatchObject({ range: 10, steady: { inRange: { count: 5 } } });
    vi.setSystemTime(new Date('2026-12-30T18:00:00+02:00'));
    expect((await range()).body).toMatchObject({ steady: 15, next: null });
    expect((await get(G1, `?date=${TODAY}`)).body).toMatchObject({ range: 10, steady: { inRange: { count: 5 } } }); // yesterday's, asked today
  });
  it('the range of the day decides who is in range', async () => {
    saveRange([{ from: '2026-12-20', steady: 5, repeats: 2 }, { from: '2026-12-28', steady: 20, repeats: 8 }, { from: '2026-12-30', steady: 5, repeats: 2 }]);
    expect((await get()).body).toMatchObject({ range: 20, steady: { inRange: { count: 6 }, faster: { count: 1 }, slower: { count: 1 } } });
  });
  it('two people at once: the second is refused with what is stored, and writes nothing', async () => {
    leader();
    const { version } = (await range('PUT', body())).body;
    const second = await range('PUT', body({ steady: 20 }));
    expect(second).toMatchObject({ status: 409, body: { code: 'changed', current: { next: { steady: 15 }, version } } });
    expect((await range('PUT', body({ steady: 20, version }))).body.next).toMatchObject({ from: '2026-12-30', steady: 20 });
    expect(JSON.parse(db.tables.app_settings[0].value)).toHaveLength(1); // the same day's is replaced
    const at = (await range()).body.version;
    const both = await Promise.all([range('PUT', body({ steady: 6, version: at })), range('PUT', body({ steady: 7, version: at }))]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });
  it('who may: that pack\'s leader and staff, nobody else', async () => {
    expect((await range()).status).toBe(403);
    db.tables.pack_leaders.push({ pack_id: G2, athlete_id: ME }); // of another pack
    expect(await range('PUT', body())).toMatchObject({ status: 403, body: { code: 'forbidden' } });
    expect((await range('GET', null, G2)).status).toBe(200);
    as(A, { isStaff: true, role: 'coach', roles: ['coach'] });
    expect((await range('PUT', body())).status).toBe(200);
    expect((await range('GET', null, id(77))).status).toBe(403);
  });
  it('numbers outside the limits, or no version: 400 and nothing is written', async () => {
    leader();
    for (const o of [{ steady: 4 }, { steady: 21 }, { steady: 7.5 }, { repeats: 1 }, { repeats: 9 }, { repeats: null }, { steady: '10' }]) expect(await range('PUT', body(o))).toMatchObject({ status: 400, body: { code: 'invalid_range' } });
    expect(await range('PUT', body({ version: undefined }))).toMatchObject({ status: 400, body: { code: 'version_required' } });
    expect(db.tables.app_settings).toEqual([]);
  });
  it.each<[string, (q: Row) => boolean]>([['the leaders', (q) => q.table === 'pack_leaders'], ['the stored range', (q) => q.table === 'app_settings']])('%s not read: 503', async (_n, broken) => {
    leader(); h.broken = broken;
    expect(await range()).toMatchObject({ status: 503, body: { code: 'not_read' } });
    expect(await range('PUT', body())).toMatchObject({ status: 503, body: { code: 'not_saved' } });
  });
  it('a stored range that is not readable is an error, not the default', async () => {
    db.tables.app_settings.push({ key: `pack_pace_range:${G1}`, value: '[{"from":"x"}]', updated_at: 'x' });
    expect((await get()).status).toBe(503);
  });
});

describe('not read is an error, never a shorter or a fuller list', () => {
  const asks = (q: Row, feature: string) => q.table === 'feature_enablements' && String(q.filters).includes(feature);
  const has = (q: Row, col: string) => String(q.columns ?? '').includes(col);
  it('with everything read, the same switches on give an answer', async () => {
    for (const feature of ['pace_band_setting', MONITOR_SWITCH]) db.tables.feature_enablements.push({ feature, enabled: true, scope_type: 'club', scope_id: '*' });
    expect((await get()).body.steady.inRange.count).toBe(5);
  });
  it('a table of blocks that is not there is told by the code alone', async () => {
    const real = db.client.from;
    let code = 'PGRST205';
    db.client.from = ((t: string) => (t === 'athlete_blocks' ? { select: () => ({ eq: async () => ({ data: null, error: { code, message: 'athlete_blocks' } }) }) } : real.call(db.client, t))) as never;
    expect((await get()).status).toBe(200);
    code = '57014';
    expect((await get()).status).toBe(503);
  });
  it.each<[string, (q: Row) => boolean]>([
    ['the switch', (q) => q.table === 'feature_enablements' && String(q.filters).includes('pack_pace_view')],
    ['the packs', (q) => q.table === 'groups'],
    ['the members and what they hide', (q) => q.table === 'athletes' && has(q, 'default_hidden_fields')],
    ['the ages', (q) => q.table === 'athletes' && has(q, 'birth_date')],
    ['the test accounts', (q) => q.table === 'athletes' && has(q, 'is_test_account')],
    ['who is on a break', (q) => q.table === 'athletes' && has(q, 'availability')],
    ['the "only me" marks', (q) => q.table === 'feed_items' && has(q, 'athlete_activities')],
    ['the cards', (q) => q.table === 'feed_items' && has(q, 'deleted_at')],
    ['the blocks', (q) => q.table === 'athlete_blocks'],
    ['the results that were hidden', (q) => q.table === 'app_settings' && String(q.filters).includes('pack_hidden')],
    ['the range', (q) => q.table === 'app_settings' && String(q.filters).includes('pack_pace_range')],
    ['the one-day sessions', (q) => q.table === 'day_sessions'],
    ['the caller\'s cheers', (q) => q.table === 'feed_likes'],
    ['the runs', (q) => q.table === 'athlete_activities'],
    ['the plans', (q) => q.table === 'weekly_plans'],
    ['the matches', (q) => q.table === 'activity_plan_matches'],
    ['the pack history', (q) => q.table === 'athlete_pack_history'],
    ['who opted out of the boards', (q) => q.table === 'athletes' && has(q, 'leaderboard_opt_out')],
    ['who came, as the leader marked', (q) => q.table === 'pack_attendance'],
    ['the watch\'s steps', (q) => q.table === 'athlete_activities' && has(q, 'executed_workout')],
    ['the settings of the grading', (q) => q.table === 'academy_settings'],
    ['the switch of a run with no distance', (q) => asks(q, 'run_no_distance_half_time')],
    ['the switch of the pace band', (q) => asks(q, 'pace_band_setting')],
    ['the pace band', (q) => q.table === PACE_BAND_TABLE],
    ['the packs the pace band goes by', (q) => q.table === 'athletes' && String(q.columns).trim() === 'id, group_id'],
    ['who is on an easy week', (q) => asks(q, 'easy_week_club_person') && has(q, 'scope_id, enabled, set_at') && !has(q, 'feature')],
    ['whose plan is outside the system', (q) => asks(q, 'easy_week_club_person') && has(q, 'feature, scope_type')],
    ['the marks of a plan outside the system', (q) => asks(q, MONITOR_MARK) && has(q, 'scope_id, enabled, set_at')],
    ['the switch of workouts in pieces', (q) => asks(q, PIECES_FEATURE)],
  ])('%s: 503', async (_n, broken) => {
    for (const feature of ['pace_band_setting', MONITOR_SWITCH]) db.tables.feature_enablements.push({ feature, enabled: true, scope_type: 'club', scope_id: '*' });
    let hit = 0;
    h.broken = (q) => { const b = broken(q); if (b) hit += 1; return b; };
    const { status, body } = await get();
    expect(hit).toBeGreaterThan(0);
    expect([status, body.code]).toEqual([503, 'not_read']);
    expect(Object.keys(body).sort()).toEqual(['code', 'error']);
  });
});

it('a pack of 230: everybody is read, in parts of 100 at most, and nothing is written', async () => {
  for (let i = 100; i < 320; i += 1) { person(id(i)); run(id(i), 285); }
  const ops: Array<[string, string]> = []; let most = 0;
  h.broken = (q) => {
    ops.push([q.op, q.table]);
    for (const f of q.filters as string[]) most = Math.max(most, (String(f).match(/00000000-0000/g) ?? []).length);
    return false;
  };
  db.tables.activity_plan_matches.push({ activity_id: runOf(A).id, athlete_id: A, workout_key: 'day-2-part-1' });
  const { body } = await get();
  expect(body.ran).toBe(228);
  expect(body.steady.inRange.count + body.steady.faster.count + body.steady.slower.count).toBe(228);
  expect(ops.filter(([op]) => op !== 'select')).toEqual([]);
  expect(ops.length).toBeLessThan(120);
  expect(most).toBeLessThanOrEqual(200); // the easy-week read, which has its own size
});
