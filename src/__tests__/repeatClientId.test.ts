// The same words sent again after a lost answer, with the id the client made for them: one row, told once. Without an id, as
// before. Invented people; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { onMovedClock } from './helpers/moved-clock';
import { COACH_ID } from '@/lib/constants';

const CID = 'a1b2c3d4-1111-4222-8333-444455556666';
let db: ReturnType<typeof createMemoryDb>;
let me = 'run';
let noId = false; // every read of a row by its id fails
const told: Array<{ athleteId: string; kind: string }> = [];
type Row = Record<string, unknown>;
const inbox = () => db.tables.scheduled_notifications as Row[];
const keep = (p: Row) => {
  told.push(p as (typeof told)[number]);
  inbox().push({ id: `n${told.length}-${Math.random()}`, kind: p.kind, url: p.url, audience_id: p.athleteId, object_id: p.objectId ?? null, dedup_key: p.dedupKey ?? null, sent_count: 1, created_at: new Date().toISOString() });
};
const ROLE: Record<string, string> = { run: 'runner', mate: 'runner', c1: 'coach', boss: 'admin' };

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const caller = () => ({ denied: null, caller: { athleteId: me, email: `${me}@example.test`, role: ROLE[me], roles: [ROLE[me]], isStaff: ROLE[me] !== 'runner', isSuperUser: false } });
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => caller(), requireStaffCaller: async () => caller() }));
vi.mock('@/lib/auth-session', () => ({ requireAthlete: async () => ({ ok: true, user: { athleteId: me, name: me, isStaff: false } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (p: Row) => { keep(p); return { subscriptions: 1, delivered: 1 }; },
  subscriptionsForAthletes: async () => [], localesForAthletes: async () => new Map(),
  persistNotifications: async (rows: Row[]) => { rows.forEach(keep); return true; },
}));
vi.mock('@/lib/notifications/routing', async (o) => ({ ...(await o<object>()), rolesForKind: async () => null, recipientsForKind: async () => null }));
vi.mock('@/lib/academy/thread-server', () => ({ academyManagerAthleteIds: async () => [] }));
vi.mock('@/lib/features/server', async (o) => ({ ...(await o<object>()), isFeatureEnabled: async () => true }));
vi.mock('@/lib/athletes/away-server', async (o) => ({ ...(await o<object>()), injuryStaffOnly: async () => false }));
vi.mock('@/lib/feedback/pain-relations', async (o) => ({ ...(await o<object>()), neutralPainWords: async () => new Set() }));
vi.mock('@/lib/feed/author-gate', () => ({ itemAuthorHiddenFrom: async () => false, recipientsWhoMaySee: async (_d: unknown, _i: string, ids: string[]) => ids }));
vi.mock('@/lib/moderation/blocks', () => ({ recipientsWhoBlocked: async () => new Set(), blockedAuthorIds: async () => new Set() }));
vi.mock('@/lib/youth/world', async (o) => ({ ...(await o<object>()), sameWorldRecipients: async (_d: unknown, _a: string, ids: string[]) => ids }));
vi.mock('@/lib/feed/test-account-filter', () => ({ visibleItemCount: async (_d: unknown, _t: string, _i: string, n: number) => n ?? 0, hiddenInteractorsFor: async () => new Set(), withoutHiddenInteractors: (x: unknown) => x }));
vi.mock('next/server', async (o) => ({ ...(await o<object>()), after: (fn: () => Promise<void>) => { void fn(); } }));

const pain = await import('@/app/api/pain-reports/route');
const painReply = await import('@/app/api/pain-reports/[id]/reply/route');
const comments = await import('@/app/api/feed/comments/route');
const note = await import('@/app/api/coach/message/route');
const thread = await import('@/app/api/workout-feedback/[id]/messages/route');

const call = async (run: (r: Request) => Promise<Response>, body: object) => {
  const r = await run(new Request('http://x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
};
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const file = (o: object = {}) => call(pain.POST, { area: 'knee', side: 'left', severity: 5, since: 'today', effect: 'altered', ...o });
/** A repeat waits a moment for the first one to finish, for a comment after the answer went out. */
const settled = (ms = 2_300) => new Promise((r) => setTimeout(r, ms));
/** A repeat waits 2 seconds of its own: on the test's clock, so that no test comes near its limit. */
const moved = (work: () => Promise<void>) => async () => { await onMovedClock(work); };
const now = () => ({ created_at: new Date().toISOString() });

beforeEach(() => {
  me = 'run'; noId = false; told.length = 0;
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'email', 'avatar_url', 'role', 'extra_roles', 'coach_id', 'group_id', 'status', 'approved', 'is_academy', 'academy_coach_id', 'is_youth', 'availability', 'availability_set_by', 'availability_since'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      pain_reports: ['id', 'athlete_id', 'area', 'side', 'severity', 'since', 'effect', 'note', 'activity_id', 'status', 'resolved_by', 'created_at', 'edited_at', 'withdrawn_at', 'resolved_at', 'seen_at', 'seen_by', 'last_followup_on', 'escalated_at'],
      pain_report_messages: ['id', 'report_id', 'sender_id', 'from_staff', 'body', 'created_at'],
      feed_comments: ['id', 'feed_item_id', 'athlete_id', 'body', 'deleted_at', 'created_at'], feed_items: ['id', 'comment_count', 'author_athlete_id', 'type', 'payload', 'deleted_at', 'visibility', 'activity_id'],
      workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'pain', 'created_at', 'athlete_last_read_at', 'coach_last_read_at', 'coach_reply', 'coach_reply_at', 'coach_reply_by'],
      workout_feedback_messages: ['id', 'feedback_id', 'sender_athlete_id', 'body', 'created_at'],
      scheduled_notifications: ['id', 'kind', 'url', 'audience_id', 'object_id', 'dedup_key', 'sent_count', 'created_at'],
    },
    unique: { pain_reports: [['id']], pain_report_messages: [['id']], feed_comments: [['id']], workout_feedback_messages: [['id']] },
    defaults: { pain_reports: () => ({ status: 'open', seen_at: null, ...now() }), pain_report_messages: now, feed_comments: now, workout_feedback_messages: now },
    fail: (q) => (noId && q.op === 'select' && q.filters.some((f) => f === `id=eq.${CID}`) ? { code: '57014', message: 'timed out' } : null),
  });
  for (const [id, role] of Object.entries(ROLE)) db.tables.athletes.push({ id, name: id, email: `${id}@club.test`, role, extra_roles: [], coach_id: COACH_ID, status: 'active', approved: true, is_academy: false, is_youth: false, availability: 'active' });
  db.tables.feed_items.push({ id: 'item', comment_count: 1, author_athlete_id: 'mate', type: 'post', payload: null });
  db.tables.workout_feedback.push({ id: 'fb', athlete_id: 'run', garmin_activity_id: null, coach_reply: 'rest', coach_reply_at: '2026-12-01T08:00:00.000Z', coach_reply_by: 'c1@club.test' });
});

describe('a pain report', () => {
  const rows = () => db.tables.pain_reports;
  const of = (kind: string) => told.filter((t) => t.kind === kind).map((t) => t.athleteId).sort();
  const alerts = () => of('pain_report');

  it('sent again: the same report, staff told once, marked once', moved(async () => {
    const first = await file({ clientId: CID, markInjured: true });
    expect(first).toMatchObject({ status: 200, body: { report: { id: CID }, availability: 'injured' } });
    const who = alerts();
    expect(who).toContain('c1');
    expect(await file({ clientId: CID, markInjured: true })).toEqual(first);
    expect(rows()).toHaveLength(1);
    expect(alerts()).toEqual(who);
    expect(of('availability_change')).toEqual(['boss']);
  }));
  it('the first request stopped before anybody was told: the repeat tells them', async () => {
    await file({ clientId: CID, markInjured: true });
    const who = alerts();
    told.length = 0; inbox().length = 0;
    rows()[0].created_at = new Date(Date.now() - 86_400_000).toISOString();
    db.tables.athletes.find((a) => a.id === 'run')!.availability = 'active';
    expect((await file({ clientId: CID, markInjured: true })).body.availability).toBe('injured');
    expect(alerts()).toEqual(who);
    expect(of('availability_change')).toEqual(['boss']);
    expect(rows()).toHaveLength(1);
  });
  it('only the injury notice was not sent: the repeat sends that one', moved(async () => {
    await file({ clientId: CID, markInjured: true });
    db.tables.scheduled_notifications = db.tables.scheduled_notifications.filter((n) => n.kind !== 'availability_change');
    told.length = 0;
    await file({ clientId: CID, markInjured: true });
    expect(told.map((t) => t.kind)).toEqual(['availability_change']);
  }));
  it('a new injury in another place, while injured already, is told in full', async () => {
    await file({ clientId: CID, markInjured: true });
    told.length = 0;
    await file({ clientId: 'b1b2c3d4-1111-4222-8333-444455556666', area: 'ankle', markInjured: true });
    expect(alerts()).toContain('c1');
    expect(of('availability_change')).toEqual(['boss']);
  });
  it('withdrawn, handled, or back to running since: nobody is told, and nobody is marked injured again', moved(async () => {
    await file({ clientId: CID, markInjured: true });
    told.length = 0;
    db.tables.athletes.find((a) => a.id === 'run')!.availability = 'active';
    rows()[0].status = 'withdrawn';
    expect(await file({ clientId: CID, markInjured: true })).toEqual({ status: 409, body: { error: 'The report was withdrawn', code: 'withdrawn' } });
    rows()[0].status = 'resolved';
    expect(await file({ clientId: CID, markInjured: true })).toMatchObject({ status: 200, body: { report: { status: 'resolved' }, recipients: 0, availability: null } });
    rows()[0].status = 'open';
    expect((await file({ clientId: CID, markInjured: true })).body.availability).toBe('active');
    expect(told).toEqual([]);
    expect(db.tables.athletes.find((a) => a.id === 'run')!.availability).toBe('active');
  }));
  it('withdrawn, and reported again with a new id: saved and told', async () => {
    await file({ clientId: CID });
    rows()[0].status = 'withdrawn';
    expect((await file({ clientId: CID })).status).toBe(409);
    expect(rows()).toHaveLength(1);
    told.length = 0;
    expect((await file({ clientId: 'b1b2c3d4-1111-4222-8333-444455556666' })).status).toBe(200);
    expect(rows()).toHaveLength(2);
    expect(alerts()).toContain('c1');
  });
  it.each<[string, () => void, object]>([
    ['the first one cannot be read', () => { noId = true; }, {}],
    ['other details under the same id', () => {}, { severity: 8 }],
    ["somebody else's id", () => { db.tables.pain_reports[0].athlete_id = 'mate'; }, {}],
  ])('%s: saved and told as a new one', async (_n, change, more) => {
    await file({ clientId: CID });
    change();
    told.length = 0;
    const r = await file({ clientId: CID, ...more });
    expect(r.status).toBe(200);
    expect(r.body.report.id).not.toBe(CID);
    expect(r.body.report.athleteId).toBe('run');
    expect(rows()).toHaveLength(2);
    expect(alerts()).toContain('c1');
  });
  it.each([undefined, null, 'abc', 7])('clientId %s: two are two, as before', async (clientId) => {
    await file({ clientId }); await file({ clientId });
    expect(rows()).toHaveLength(2);
  });
});

type Case = [string, string, string, () => Record<string, unknown>[], (words: string, clientId?: unknown) => Promise<{ status: number; body: Record<string, unknown> }>, () => number];
const TEXTS: Case[] = [
  ['a reply to a pain report', 'c1', 'sender_id', () => db.tables.pain_report_messages, (text, clientId) => call((r) => painReply.POST(r, at('p1')), { text, clientId }), () => told.length],
  ['a comment', 'run', 'athlete_id', () => db.tables.feed_comments, (body, clientId) => call(comments.POST, { itemId: 'item', body, clientId }), () => told.length],
  ['a message to the coach about a run', 'run', 'sender_athlete_id', () => db.tables.workout_feedback_messages, (body, clientId) => call((r) => thread.POST(r, at('fb')), { body, clientId }), () => told.length],
];
describe.each(TEXTS)('%s', (_n, who, owner, rows, write, heard) => {
  beforeEach(() => { me = who; db.tables.pain_reports.push({ id: 'p1', athlete_id: 'run', status: 'open', seen_at: null, ...now() }); });
  const idOf = (b: Record<string, unknown>) => ((b.comment ?? b.message ?? b) as { id: string }).id;

  it('sent again: the same one, told once', moved(async () => {
    const first = await write('hello', CID);
    expect(first.status).toBe(200);
    expect(idOf(first.body)).toBe(CID);
    const again = await write('hello', CID);
    expect(again).toEqual({ status: 200, body: 'notified' in first.body ? { ...first.body, notified: null } : first.body });
    expect(rows()).toHaveLength(1);
    await settled();
    expect(heard()).toBe(1);
  }));
  it('saved, and stopped before anybody was told: the repeat tells them', moved(async () => {
    await write('hello', CID);
    told.length = 0; inbox().length = 0;
    expect((await write('hello', CID)).status).toBe(200);
    await vi.waitFor(() => expect(heard()).toBe(1), { timeout: 5_000 });
    expect(rows()).toHaveLength(1);
  }));
  it('two at the same instant: one row, told once', moved(async () => {
    const both = await Promise.all([write('hello', CID), write('hello', CID)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(rows()).toHaveLength(1);
    await settled();
    expect(heard()).toBe(1);
  }));
  it("other words under the same id, or somebody else's id: a new one of the writer's own", async () => {
    await write('hello', CID);
    expect(idOf((await write('hello again', CID)).body)).not.toBe(CID);
    rows()[0][owner] = 'mate';
    const r = await write('hello', CID);
    expect(r.status).toBe(200);
    expect(idOf(r.body)).not.toBe(CID);
    expect(rows()).toHaveLength(3);
    await settled(100);
    // Several answers of a runner in one conversation are one notice, as before.
    if (owner !== 'sender_athlete_id') expect(heard()).toBe(3);
  });
  it('without an id: two are two, as before', async () => {
    await write('hello'); await write('hello');
    expect(rows()).toHaveLength(2);
    await settled(100);
    expect(heard()).toBe(owner === 'sender_athlete_id' ? 1 : 2);
    if (owner !== 'sender_athlete_id') expect(inbox().every((n) => n.dedup_key === null)).toBe(true);
  });
});

describe('a note from a coach to a runner', () => {
  const send = (text: string, clientId?: unknown) => call(note.POST, { athleteId: 'run', text, clientId });
  beforeEach(() => { me = 'c1'; });
  it('sent again: told once, the same answer; other words, or another coach, are told', async () => {
    const first = await send('well done', CID);
    expect(first).toEqual({ status: 200, body: { sent: true, result: { subscriptions: 1, delivered: 1 } } });
    expect(await send('well done', CID)).toEqual(first);
    expect(told).toHaveLength(1);
    await send('well done, rest', CID);
    me = 'boss';
    await send('well done', CID);
    expect(told).toHaveLength(3);
  });
  it('not written down the first time: the repeat sends it; without an id two are two', async () => {
    await send('well done', CID);
    inbox().length = 0;
    await send('well done', CID);
    expect(told).toHaveLength(2);
    await send('hi'); await send('hi');
    expect(told).toHaveLength(4);
  });
});

it('a comment that was removed since is not shown as sent and not written again', async () => {
  const send = () => call(comments.POST, { itemId: 'item', body: 'hello', clientId: CID });
  await send();
  db.tables.feed_comments[0].deleted_at = new Date().toISOString();
  expect(await send()).toMatchObject({ status: 409, body: { code: 'deleted' } });
  expect(db.tables.feed_comments).toHaveLength(1);
});
