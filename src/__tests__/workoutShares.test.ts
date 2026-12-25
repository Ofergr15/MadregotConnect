import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { expectIosContract } from './helpers/ios-contract';
import { COACH_ID } from '@/lib/constants';
import {
  SHARE_LIMIT_PER_HOUR,
  gpsKeys,
  nextStatus,
  notifiesSender,
  parseRespond,
  parseShareRequest,
  responseCopy,
  shareCopy,
  shareRateLimited,
  activitySummary,
  kmLabel,
  planDaySummary,
} from '@/lib/workout-shares/model';

/**
 * Workout sharing (d0112): the model rules, then every route against an in-memory DB — identity from the
 * JWT only, club members only, no GPS in any response, rate limits, stable error codes, the two flags, and
 * the iOS contract for each body.
 */

const ME = uid(), MATE = uid(), PACKMATE = uid(), STRANGER = uid(), OUTSIDER = uid();
const G2 = uid(), G3 = uid();
const ACT = uid(), OTHERS_ACT = uid();

// ── model ──────────────────────────────────────────────────────────────────────────────────────────────────

describe('model: what a share request may say', () => {
  it('needs exactly one target and exactly one workout', () => {
    expect(parseShareRequest({ toAthleteId: MATE, activityId: ACT }).ok).toBe(true);
    expect(parseShareRequest({ groupId: G2, planDay: { weekStart: '2026-11-29', day: 3 } }).ok).toBe(true);
    expect(parseShareRequest({ activityId: ACT })).toEqual({ ok: false, code: 'invalid_target' });
    expect(parseShareRequest({ toAthleteId: MATE, groupId: G2, activityId: ACT })).toEqual({ ok: false, code: 'invalid_target' });
    expect(parseShareRequest({ toAthleteId: MATE })).toEqual({ ok: false, code: 'invalid_workout' });
    expect(parseShareRequest({ toAthleteId: MATE, activityId: ACT, planDay: { weekStart: '2026-11-29', day: 1 } })).toEqual({ ok: false, code: 'invalid_workout' });
  });
  it('validates ids, dates and days', () => {
    expect(parseShareRequest({ toAthleteId: 'x', activityId: ACT })).toEqual({ ok: false, code: 'invalid_target' });
    expect(parseShareRequest({ toAthleteId: MATE, planDay: { weekStart: '2026-02-30', day: 1 } })).toEqual({ ok: false, code: 'invalid_workout' });
    expect(parseShareRequest({ toAthleteId: MATE, planDay: { weekStart: '2026-11-29', day: 7 } })).toEqual({ ok: false, code: 'invalid_workout' });
    expect(parseShareRequest({ toAthleteId: MATE, planDay: { weekStart: '2026-11-29', day: 1.5 } })).toEqual({ ok: false, code: 'invalid_workout' });
    expect(parseShareRequest(null)).toEqual({ ok: false, code: 'invalid_body' });
  });
  it('cleans the message and caps it at 280', () => {
    const r = parseShareRequest({ toAthleteId: MATE, activityId: ACT, message: '  בואו\u0007 נרוץ  ' });
    expect(r.ok && r.value.message).toBe('בואו נרוץ');
    expect(parseShareRequest({ toAthleteId: MATE, activityId: ACT, message: 'x'.repeat(281) })).toEqual({ ok: false, code: 'invalid_body' });
    const empty = parseShareRequest({ toAthleteId: MATE, activityId: ACT, message: '   ' });
    expect(empty.ok && empty.value.message).toBeNull();
  });
  it('ignores any identity field in the body', () => {
    const r = parseShareRequest({ fromAthleteId: STRANGER, athleteId: STRANGER, toAthleteId: MATE, activityId: ACT });
    expect(r.ok && Object.keys(r.value).sort()).toEqual(['message', 'target', 'workout']);
  });
});

describe('model: answers and limits', () => {
  it('seen never overwrites an answer; join ↔ decline may change', () => {
    expect(nextStatus('sent', 'seen')).toBe('seen');
    expect(nextStatus('joined', 'seen')).toBe('joined');
    expect(nextStatus('declined', 'seen')).toBe('declined');
    expect(nextStatus('joined', 'decline')).toBe('declined');
    expect(nextStatus(null, 'join')).toBe('joined');
  });
  it('only a changed real answer notifies the sender', () => {
    expect(notifiesSender('seen', 'joined')).toBe(true);
    expect(notifiesSender('joined', 'joined')).toBe(false);
    expect(notifiesSender(null, 'seen')).toBe(false);
  });
  it('parses the action strictly', () => {
    expect(parseRespond({ action: 'join' })).toBe('join');
    expect(parseRespond({ action: 'joined' })).toBeNull();
    expect(parseRespond(null)).toBeNull();
  });
  it('rate: 20 an hour, 50 a day', () => {
    const now = Date.parse('2026-12-01T10:00:00Z');
    const ago = (min: number) => new Date(now - min * 60_000).toISOString();
    expect(shareRateLimited(Array.from({ length: SHARE_LIMIT_PER_HOUR - 1 }, () => ago(5)), now)).toBe(false);
    expect(shareRateLimited(Array.from({ length: SHARE_LIMIT_PER_HOUR }, () => ago(5)), now)).toBe(true);
    expect(shareRateLimited(Array.from({ length: 50 }, () => ago(300)), now)).toBe(true);
    expect(shareRateLimited(Array.from({ length: 49 }, () => ago(300)), now)).toBe(false);
  });
  it('copy: neutral Hebrew, no gender slash, English too', () => {
    for (const c of [shareCopy('he', 'דנה כהן', null), responseCopy('he', 'דנה', 'joined'), responseCopy('he', null, 'declined')]) {
      expect(`${c.title} ${c.body}`).not.toMatch(/\/ת|\/ה\b|\(ה\)/);
    }
    expect(shareCopy('he', 'דנה כהן', null).title).toBe('דנה שיתפו איתך אימון');
    expect(shareCopy('en', 'Dana Cohen', 'come').body).toBe('come');
  });
  it('gpsKeys finds a track anywhere in a body', () => {
    expect(gpsKeys({ a: [{ b: { summary_polyline: 'x' } }] })).toEqual(['.a[0].b.summary_polyline']);
    expect(gpsKeys({ share: { id: 'x', planDay: null } })).toEqual([]);
  });
});

// ── routes ─────────────────────────────────────────────────────────────────────────────────────────────────

const caller = { current: { athleteId: ME as string | null, isStaff: false, viewingAsBy: undefined as string | undefined } };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async (r: Request) => (r.headers.get('authorization')
    ? { denied: null, caller: { email: 'x', isSuperUser: false, canApprove: false, role: 'runner', ...caller.current } }
    : { denied: new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }), caller: {} }),
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flags = { native_workout_share: true, notif_workout_share: true };
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async (f: keyof typeof flags) => flags[f] === true,
}));
const sent: Array<{ kind: string; recipients: unknown; payload: Record<string, unknown> }> = [];
vi.mock('@/lib/notifications/send', () => ({
  sendNotification: async (kind: string, recipients: string[], payload: Record<string, unknown>) => {
    sent.push({ kind, recipients, payload });
    return { mode: 'members', recipients: recipients.length, sent: recipients.length, deduped: 0, notRouted: 0, dedupUnrecorded: false };
  },
}));

const { POST: CREATE, GET: LIST } = await import('@/app/api/workout-shares/route');
const { POST: RESPOND } = await import('@/app/api/workout-shares/[id]/respond/route');

const H = { authorization: 'Bearer t', 'content-type': 'application/json' };
const create = (body: unknown, headers: Record<string, string> = H) =>
  CREATE(new Request('http://x/api/workout-shares', { method: 'POST', headers, body: JSON.stringify(body) }));
const list = (q: string) => LIST(new Request(`http://x/api/workout-shares?${q}`, { headers: H }));
const respond = (id: string, body: unknown) =>
  RESPOND(new Request(`http://x/api/workout-shares/${id}/respond`, { method: 'POST', headers: H, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
const json = async (r: Response) => ({ status: r.status, body: await r.json() });
const as = (id: string, extra: Partial<typeof caller.current> = {}) => { caller.current = { athleteId: id, isStaff: false, viewingAsBy: undefined, ...extra }; };

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'avatar_url', 'group_id', 'status', 'coach_id'],
      groups: ['id', 'name'],
      athlete_activities: ['id', 'athlete_id', 'summary_polyline', 'name', 'distance'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status'],
      athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'],
      workout_shares: ['id', 'from_athlete', 'to_athlete', 'group_id', 'plan_week_start', 'plan_day', 'activity_id', 'message', 'status', 'created_at', 'updated_at'],
      workout_share_responses: ['share_id', 'athlete_id', 'status', 'updated_at'],
    },
    unique: { workout_share_responses: [['share_id', 'athlete_id']] },
    defaults: { workout_shares: () => ({ id: uid(), created_at: new Date().toISOString(), updated_at: new Date().toISOString() }) },
  });
  db.tables.athletes.push(
    { id: ME, name: 'אני כהן', avatar_url: null, group_id: G2, status: 'active', coach_id: COACH_ID },
    { id: MATE, name: 'דנה לוי', avatar_url: 'a.png', group_id: G3, status: 'active', coach_id: COACH_ID },
    { id: PACKMATE, name: 'יואב', avatar_url: null, group_id: G2, status: 'active', coach_id: COACH_ID },
    { id: STRANGER, name: 'ממתין', avatar_url: null, group_id: G2, status: 'invited', coach_id: COACH_ID },
    { id: OUTSIDER, name: 'מועדון אחר', avatar_url: null, group_id: G2, status: 'active', coach_id: uid() },
  );
  db.tables.groups.push({ id: G2, name: 'Group 2' }, { id: G3, name: 'Group 3' });
  db.tables.athlete_activities.push({ id: ACT, athlete_id: ME, summary_polyline: 'secret', name: 'ריצת בוקר', distance: 9480 }, { id: OTHERS_ACT, athlete_id: MATE, summary_polyline: 'secret' });
  flags.native_workout_share = true; flags.notif_workout_share = true;
  sent.length = 0;
  as(ME);
});

describe('POST /api/workout-shares', () => {
  it('shares my activity with a teammate: 201, contract, notification, no GPS', async () => {
    const r = await json(await create({ toAthleteId: MATE, activityId: ACT, message: 'בואו' }));
    expect(r.status).toBe(201);
    expectIosContract('workout-shares.create', r.body);
    expect(gpsKeys(r.body)).toEqual([]);
    expect(JSON.stringify(r.body)).not.toContain('secret');
    expect(r.body.share).toMatchObject({ from: { id: ME }, toAthleteId: MATE, activityId: ACT, status: 'sent', message: 'בואו' });
    expect(sent).toEqual([expect.objectContaining({ kind: 'workout_share', recipients: [MATE] })]);
    expect(sent[0].payload).toMatchObject({ actorAthleteId: ME, objectId: r.body.share.id });
    expect(db.tables.workout_shares[0].from_athlete).toBe(ME);
  });

  it('the sender is the JWT, whatever the body says', async () => {
    await create({ fromAthleteId: MATE, athleteId: MATE, toAthleteId: PACKMATE, planDay: { weekStart: '2026-11-29', day: 2 } });
    expect(db.tables.workout_shares[0].from_athlete).toBe(ME);
  });

  it('a pack share notifies the active members of my pack except me', async () => {
    const r = await json(await create({ groupId: G2, planDay: { weekStart: '2026-11-29', day: 2 } }));
    expect(r.status).toBe(201);
    expect(sent[0].recipients).toEqual([PACKMATE]);
  });

  it('a pack share skips members who blocked me', async () => {
    db.tables.athlete_blocks.push({ blocker_athlete_id: PACKMATE, blocked_athlete_id: ME });
    await create({ groupId: G2, planDay: { weekStart: '2026-11-29', day: 2 } });
    expect(sent[0].recipients).toEqual([]);
  });

  it('notif_workout_share off: the share is stored, nobody is notified', async () => {
    flags.notif_workout_share = false;
    const r = await json(await create({ toAthleteId: MATE, activityId: ACT }));
    expect(r.status).toBe(201);
    expect(r.body.notified).toBe(0);
    expect(sent).toEqual([]);
  });

  it.each([
    ['not signed in', () => create({ toAthleteId: MATE, activityId: ACT }, { 'content-type': 'application/json' }), 401, undefined],
    ['flag off', () => { flags.native_workout_share = false; return create({ toAthleteId: MATE, activityId: ACT }); }, 404, 'feature_off'],
    ['not a club member', () => { as(STRANGER); return create({ toAthleteId: MATE, activityId: ACT }); }, 403, 'not_member'],
    ['another club', () => { as(OUTSIDER); return create({ toAthleteId: MATE, activityId: ACT }); }, 403, 'not_member'],
    ['no athlete row', () => { as(null as unknown as string); return create({ toAthleteId: MATE, activityId: ACT }); }, 403, 'not_member'],
    ['viewing as someone', () => { as(ME, { viewingAsBy: 'admin' }); return create({ toAthleteId: MATE, activityId: ACT }); }, 403, 'not_member'],
    ['to myself', () => create({ toAthleteId: ME, activityId: ACT }), 400, 'self_share'],
    ['to an invited (not active) member', () => create({ toAthleteId: STRANGER, activityId: ACT }), 400, 'invalid_target'],
    ['to another club', () => create({ toAthleteId: OUTSIDER, activityId: ACT }), 400, 'invalid_target'],
    ['to someone I blocked', () => { db.tables.athlete_blocks.push({ blocker_athlete_id: ME, blocked_athlete_id: MATE }); return create({ toAthleteId: MATE, activityId: ACT }); }, 400, 'invalid_target'],
    ['to someone who blocked me', () => { db.tables.athlete_blocks.push({ blocker_athlete_id: MATE, blocked_athlete_id: ME }); return create({ toAthleteId: MATE, activityId: ACT }); }, 400, 'invalid_target'],
    ['to another pack', () => create({ groupId: G3, planDay: { weekStart: '2026-11-29', day: 1 } }), 400, 'invalid_target'],
    ['someone else\'s activity', () => create({ toAthleteId: MATE, activityId: OTHERS_ACT }), 400, 'invalid_workout'],
    ['a bad body', () => create({ toAthleteId: MATE }), 400, 'invalid_workout'],
  ])('%s → %i %s', async (_n, run, status, code) => {
    const r = await json(await (run as () => Promise<Response>)());
    expect(r.status).toBe(status);
    if (code) expect(r.body.code).toBe(code);
    expect(db.tables.workout_shares).toHaveLength(0);
  });

  it('rate limited after 20 in an hour (429 rate_limited)', async () => {
    const t = new Date().toISOString();
    for (let i = 0; i < 20; i++) db.tables.workout_shares.push({ id: uid(), from_athlete: ME, to_athlete: MATE, status: 'sent', created_at: t });
    const r = await json(await create({ toAthleteId: MATE, activityId: ACT }));
    expect(r).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
  });

  it('table not there yet (401 unapplied) → 503 not_ready', async () => {
    db = createMemoryDb({ schema: { athletes: ['id', 'name', 'avatar_url', 'group_id', 'status', 'coach_id'], athlete_activities: ['id', 'athlete_id'], athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'] } });
    db.tables.athletes.push({ id: ME, name: 'x', group_id: G2, status: 'active', coach_id: COACH_ID }, { id: MATE, name: 'y', group_id: G3, status: 'active', coach_id: COACH_ID });
    db.tables.athlete_activities.push({ id: ACT, athlete_id: ME });
    const r = await json(await create({ toAthleteId: MATE, activityId: ACT }));
    expect(r).toMatchObject({ status: 503, body: { code: 'not_ready' } });
  });
});

describe('GET /api/workout-shares', () => {
  async function seed() {
    as(ME);
    const direct = (await json(await create({ toAthleteId: MATE, activityId: ACT }))).body.share.id as string;
    const pack = (await json(await create({ groupId: G2, planDay: { weekStart: '2026-11-29', day: 4 } }))).body.share.id as string;
    return { direct, pack };
  }

  it('incoming: shares to me and to my pack, not mine; contract; no GPS', async () => {
    const { direct, pack } = await seed();
    as(MATE);
    const mate = await json(await list('box=incoming'));
    expect(mate.body.shares.map((s: { id: string }) => s.id)).toEqual([direct]);
    expectIosContract('workout-shares.list', mate.body);
    expect(gpsKeys(mate.body)).toEqual([]);
    as(PACKMATE);
    const pm = await json(await list('box=incoming'));
    expect(pm.body.shares.map((s: { id: string }) => s.id)).toEqual([pack]);
    expect(pm.body.shares[0]).toMatchObject({ from: { id: ME, name: 'אני כהן' }, planDay: { weekStart: '2026-11-29', day: 4 }, myStatus: null, counts: null });
    as(ME);
    expect((await json(await list('box=incoming'))).body.shares).toEqual([]);
  });

  it('outgoing: mine, with answer counts', async () => {
    const { pack } = await seed();
    as(PACKMATE);
    await respond(pack, { action: 'join' });
    as(ME);
    const r = await json(await list('box=outgoing'));
    expectIosContract('workout-shares.list', r.body);
    expect(r.body.shares).toHaveLength(2);
    expect(r.body.shares.find((s: { id: string }) => s.id === pack).counts).toEqual({ seen: 0, joined: 1, declined: 0 });
  });

  it('a sender I blocked disappears from my incoming', async () => {
    await seed();
    db.tables.athlete_blocks.push({ blocker_athlete_id: MATE, blocked_athlete_id: ME });
    as(MATE);
    expect((await json(await list('box=incoming'))).body.shares).toEqual([]);
  });

  it('pages with limit + before', async () => {
    for (let i = 0; i < 3; i++) db.tables.workout_shares.push({ id: uid(), from_athlete: MATE, to_athlete: ME, plan_week_start: '2026-11-29', plan_day: i, status: 'sent', created_at: `2026-11-30T0${i}:00:00.000Z` });
    const p1 = await json(await list('box=incoming&limit=2'));
    expect(p1.body.shares.map((s: { planDay: { day: number } }) => s.planDay.day)).toEqual([2, 1]);
    expect(p1.body.nextBefore).toBe('2026-11-30T01:00:00.000Z');
    const p2 = await json(await list(`box=incoming&limit=2&before=${encodeURIComponent(p1.body.nextBefore)}`));
    expect(p2.body.shares.map((s: { planDay: { day: number } }) => s.planDay.day)).toEqual([0]);
    expect(p2.body.nextBefore).toBeNull();
  });

  it('a bad box is 400 invalid_body; flag off is 404 feature_off', async () => {
    expect((await json(await list('box=all'))).body.code).toBe('invalid_body');
    flags.native_workout_share = false;
    expect(await json(await list('box=incoming'))).toMatchObject({ status: 404, body: { code: 'feature_off' } });
  });
});

describe('POST /api/workout-shares/:id/respond', () => {
  it('the recipient joins: status, contract, the sender is notified once', async () => {
    const id = (await json(await create({ toAthleteId: MATE, activityId: ACT }))).body.share.id as string;
    sent.length = 0;
    as(MATE);
    const r = await json(await respond(id, { action: 'join' }));
    expect(r.status).toBe(200);
    expectIosContract('workout-shares.respond', r.body);
    expect(gpsKeys(r.body)).toEqual([]);
    expect(r.body.share).toMatchObject({ status: 'joined', myStatus: 'joined' });
    expect(sent).toEqual([expect.objectContaining({ kind: 'workout_share_response', recipients: [ME] })]);
    expect(sent[0].payload.objectId).toBe(`${id}:${MATE}:joined`);
    // the same answer again changes nothing and notifies nobody
    await respond(id, { action: 'join' });
    expect(sent).toHaveLength(1);
    // seen after joined keeps joined
    expect((await json(await respond(id, { action: 'seen' }))).body.share.myStatus).toBe('joined');
  });

  it('a pack member answers for themself; the share row keeps sent', async () => {
    const id = (await json(await create({ groupId: G2, planDay: { weekStart: '2026-11-29', day: 1 } }))).body.share.id as string;
    as(PACKMATE);
    const r = await json(await respond(id, { action: 'decline' }));
    expect(r.body.share).toMatchObject({ status: 'sent', myStatus: 'declined' });
    expect(db.tables.workout_share_responses).toEqual([expect.objectContaining({ share_id: id, athlete_id: PACKMATE, status: 'declined' })]);
  });

  it('seen notifies nobody', async () => {
    const id = (await json(await create({ toAthleteId: MATE, activityId: ACT }))).body.share.id as string;
    sent.length = 0;
    as(MATE);
    await respond(id, { action: 'seen' });
    expect(sent).toEqual([]);
  });

  it('anyone but a recipient gets 404 not_found — including the sender', async () => {
    const id = (await json(await create({ toAthleteId: MATE, activityId: ACT }))).body.share.id as string;
    expect((await json(await respond(id, { action: 'join' }))).body.code).toBe('not_found');
    as(PACKMATE);
    expect((await json(await respond(id, { action: 'join' }))).body.code).toBe('not_found');
    expect((await json(await respond(uid(), { action: 'join' }))).body.code).toBe('not_found');
    expect((await json(await respond('nope', { action: 'join' }))).body.code).toBe('not_found');
  });

  it('a bad action is 400 invalid_body', async () => {
    const id = (await json(await create({ toAthleteId: MATE, activityId: ACT }))).body.share.id as string;
    as(MATE);
    expect(await json(await respond(id, { action: 'maybe' }))).toMatchObject({ status: 400, body: { code: 'invalid_body' } });
  });
});

// ── 13.12: the card's `workout: { title, sub }` ───────────────────────────────────────────────────────────

describe('workout summary', () => {
  it('model: name + km, never a pace; nothing to name → null', () => {
    expect(kmLabel(9480)).toBe('9.5 ק״מ');
    expect(kmLabel(10000)).toBe('10 ק״מ');
    expect(kmLabel(0)).toBeNull();
    expect(planDaySummary({ workoutName: '8×400 מ׳' }, 9500)).toEqual({ title: '8×400 מ׳', sub: '9.5 ק״מ' });
    expect(planDaySummary({ workoutName: '  ' }, 9500)).toBeNull();
    expect(planDaySummary(null, null)).toBeNull();
    expect(activitySummary({ name: '', distance: 5000 })).toEqual({ title: 'ריצה', sub: '5 ק״מ' });
  });

  it('an activity share names the run and its km, in create, list and respond', async () => {
    const r = await json(await create({ toAthleteId: MATE, activityId: ACT }));
    expect(r.body.share.workout).toEqual({ title: 'ריצת בוקר', sub: '9.5 ק״מ' });
    expectIosContract('workout-shares.create', r.body);
    as(MATE);
    const l = await json(await list('box=incoming'));
    expect(l.body.shares[0].workout).toEqual({ title: 'ריצת בוקר', sub: '9.5 ק״מ' });
    expectIosContract('workout-shares.list', l.body);
    const a = await json(await respond(r.body.share.id, { action: 'join' }));
    expect(a.body.share.workout).toEqual({ title: 'ריצת בוקר', sub: '9.5 ק״מ' });
    expect(JSON.stringify(l.body)).not.toMatch(/pace|secret/);
  });

  it("a plan-day share names that day's club workout; a personal week is never read", async () => {
    db.tables.weekly_plans.push(
      { id: uid(), coach_id: COACH_ID, status: 'pushed', athlete_id: null, week_start_date: '2026-11-29', parsed_workouts: { workouts: [
        { dayOfWeek: 2, workoutName: 'אינטרוולים 8×400', steps: [{ type: 'interval', durationType: 'distance', durationValue: 400 }] },
        { dayOfWeek: 4, workoutName: 'ריצה קלה', steps: [{ type: 'run', durationType: 'distance', durationValue: 8000 }] },
      ] } },
      { id: uid(), coach_id: COACH_ID, status: 'pushed', athlete_id: ME, week_start_date: '2026-12-06', parsed_workouts: { workouts: [
        { dayOfWeek: 1, workoutName: 'אישי — סודי', steps: [{ type: 'run', durationType: 'distance', durationValue: 5000 }] },
      ] } },
    );
    const club = await json(await create({ groupId: G2, planDay: { weekStart: '2026-11-29', day: 4 } }));
    expect(club.body.share.workout).toMatchObject({ title: 'ריצה קלה' });
    const personal = await json(await create({ toAthleteId: MATE, planDay: { weekStart: '2026-12-06', day: 1 } }));
    expect(personal.body.share.workout).toBeNull();
    const rest = await json(await create({ toAthleteId: MATE, planDay: { weekStart: '2026-11-29', day: 6 } }));
    expect(rest.body.share.workout).toBeNull();
  });

  it("someone else's activity is never named", async () => {
    db.tables.workout_shares.push({ id: uid(), from_athlete: ME, to_athlete: MATE, group_id: null, plan_week_start: null, plan_day: null,
      activity_id: OTHERS_ACT, message: null, status: 'sent', created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    as(MATE);
    const l = await json(await list('box=incoming'));
    expect(l.body.shares[0].workout).toBeNull();
  });
});
