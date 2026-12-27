import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { audienceGroupOf } from '@/lib/feed/audience';
import { CLUB_STORIES_KEY } from '@/lib/feed/club-stories';

/**
 * 22.12: "publish › message" with the push off wrote ONE club-wide feed post whatever the audience was, so a message to
 * one person could be read by the whole club. Per audience type, through the real routes:
 *  - people + no push: refused in words, nothing published, also at level 2 (no draft) and on approving an old draft;
 *  - a pack: the pack's own post with `pack_feed_audience` on; off, the club post as before, and the answer says so;
 *  - everyone: as before.
 */
const SCHEMA = {
  feed_items: ['id', 'type', 'author_athlete_id', 'body', 'media', 'payload', 'group_id', 'visibility', 'occurred_at', 'pinned_until', 'deleted_at'],
  scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'image_url', 'audience_type', 'audience_id', 'schedule_type', 'scheduled_at', 'recur_interval', 'recur_unit', 'next_run_at', 'status', 'created_by', 'last_sent_at', 'sent_count'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  app_settings: ['key', 'value', 'updated_at'],
  athletes: ['id', 'name', 'email'],
};
let mem = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
const user = { email: 'a@x.test', athleteId: 'me', name: 'Approver', canApprove: true, isSuperUser: false, isStaff: true, role: 'coach', roles: ['coach'] };
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
vi.mock('@/lib/auth/require-approver', () => ({ requireApprover: async () => ({ denied: null, email: 'a@x.test' }) }));
let level = 3;
vi.mock('@/lib/access/grants', async (orig) => ({ ...(await orig<object>()), readGrants: async () => ({}), levelsFor: () => ({ messages: level, circle: level }) }));
const pushes: unknown[] = [];
/** The nth send (from 1) finds its people unreadable, so its row waits for the scanner; 0 = none, -1 = all. */
let unread = 0;
/** The database refuses these queries. */
let refuse: (q: { table: string; op: string; payload: unknown }) => boolean = () => false;
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => true }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: async (...a: unknown[]) => {
  pushes.push(a[1]);
  if (unread === -1 || pushes.length === unread) throw new (await import('@/lib/notifications/people-not-read')).PeopleNotRead('the club');
  return { sent: 1 };
} }));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: async () => ({}), resolveAudience: async () => [] }));
vi.mock('@/lib/week-setup/server', async (orig) => ({ ...(await orig<object>()), logWeek: async () => {} }));

const { POST: message } = await import('@/app/api/admin/publish/message/route');
const { POST: decide } = await import('@/app/api/admin/content/drafts/route');
const { POST: circle } = await import('@/app/api/admin/club-stories/route');
const { CLUB_WIDE_NOTICE, NOT_PINNED, PEOPLE_NEED_PUSH, PEOPLE_NO_CIRCLE, reachAnswer } = await import('@/lib/publish/reach');

const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const PEOPLE = { mode: 'people', athleteIds: [uuid(1), uuid(2)] };
const PACKS = { mode: 'groups', groupIds: [uuid(8), uuid(9)] };
const req = (path: string, body: unknown) => new Request(`https://x.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const send = async (body: Record<string, unknown>) => {
  const r = await message(req('/api/admin/publish/message', { text: 'שורה\nגוף', ...body }));
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};
const posts = () => mem.tables.feed_items;
const packOn = () => mem.tables.feature_enablements.push({ feature: 'pack_feed_audience', scope_type: 'club', scope_id: '*', enabled: true, set_by: null, set_at: null });
const drafts = () => JSON.parse((mem.tables.app_settings.find((r) => r.key === 'content_drafts')?.value as string) ?? '[]') as Array<{ id: string }>;

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA, fail: (q) => (refuse(q) ? { message: 'refused' } : null) });
  refuse = () => false;
  pushes.length = 0;
  unread = 0;
  level = 3;
  user.canApprove = true;
  user.isStaff = true;
});

describe('a pin on a message that is not up yet', () => {
  const ALL = { audience: { mode: 'all' }, push: true, pin: 'day' };
  it('sent now: pinned, and nothing to say', async () => {
    const r = await send(ALL);
    expect(r.body).not.toHaveProperty('pinned');
    expect(r.body).not.toHaveProperty('notice');
    expect(posts().map((p) => !!p.pinned_until)).toEqual([true]);
  });
  it.each([['one line', 'שורה אחת'], ['an empty line between', 'שורה\n\nגוף'], ['a long first line', `${'א'.repeat(90)}\nגוף`]])('sent now, %s: the post is found and pinned', async (_n, text) => {
    const r = await send({ ...ALL, text });
    expect(r.body).not.toHaveProperty('notice');
    expect(posts().map((p) => !!p.pinned_until)).toEqual([true]);
  });
  it('still waiting: the answer says it is not pinned, and an earlier post with the same words is left alone', async () => {
    await send({ audience: { mode: 'all' }, push: true });
    mem.tables.app_settings.length = 0; // that one went out more than ten minutes ago (lib/publish/earlier-try)
    unread = -1;
    const r = await send(ALL);
    expect(r.body).toMatchObject({ waiting: true, pinned: false, notice: NOT_PINNED.waits });
    expect(posts().map((p) => !!p.pinned_until)).toEqual([false]);
  });
  it('one pack is up and one waits: the first is pinned, and the answer says some are not', async () => {
    packOn();
    unread = 2;
    const r = await send({ audience: PACKS, push: true, pin: 'day' });
    expect(r.body).toMatchObject({ waiting: true, pinned: false, notice: NOT_PINNED.some });
    expect(posts().map((p) => !!p.pinned_until)).toEqual([true]);
  });
  const lose = (...packs: string[]) => { refuse = (q) => q.table === 'feed_items' && q.op === 'insert' && packs.includes((q.payload as { group_id: string }).group_id); };
  it('one pack\'s post was not written: said in its own words, not "will still go up"', async () => {
    packOn();
    lose(uuid(9));
    const r = await send({ audience: PACKS, push: true, pin: 'day' });
    expect(r).toMatchObject({ status: 200, body: { pinned: false, notice: NOT_PINNED.lost } });
    expect(r.body).not.toHaveProperty('waiting');
    expect(posts().map((p) => [p.group_id, !!p.pinned_until])).toEqual([[uuid(8), true]]);
  });
  it('an earlier post of another pack with the same words does not stand in for the lost one, and is not pinned', async () => {
    packOn();
    await send({ audience: { mode: 'groups', groupIds: [uuid(7)] }, push: true });
    lose(uuid(9));
    expect((await send({ audience: PACKS, push: true, pin: 'day' })).body).toMatchObject({ pinned: false, notice: NOT_PINNED.lost });
    expect(posts().map((p) => [p.group_id, !!p.pinned_until])).toEqual([[uuid(7), false], [uuid(8), true]]);
  });
  it('one pack waits and the other\'s post was not written: both are said', async () => {
    packOn();
    lose(uuid(8));
    unread = 2;
    expect((await send({ audience: PACKS, push: true, pin: 'day' })).body).toMatchObject({ waiting: true, pinned: false, notice: `${NOT_PINNED.some} ${NOT_PINNED.lost}` });
  });
  it('the club\'s one post was not written: not found in the feed', async () => {
    refuse = (q) => q.table === 'feed_items' && q.op === 'insert';
    expect((await send(ALL)).body).toMatchObject({ pinned: false, notice: NOT_PINNED.missing });
  });
  it.each([true, false])('the pin is refused after it was published (push %s): a success that says so, never a failure to try again', async (push) => {
    refuse = (q) => q.table === 'feed_items' && q.op === 'update';
    const r = await send({ ...ALL, push });
    expect(r).toMatchObject({ status: 200, body: { pinned: false, notice: NOT_PINNED.failed } });
    expect(posts()).toHaveLength(1);
    expect(pushes).toHaveLength(push ? 1 : 0);
  });
  it('one of the packs\' pins is refused: the other is still pinned', async () => {
    packOn();
    let n = 0;
    refuse = (q) => q.table === 'feed_items' && q.op === 'update' && ++n === 1;
    expect((await send({ audience: PACKS, push: true, pin: 'day' })).body).toMatchObject({ pinned: false, notice: NOT_PINNED.failed });
    expect(posts().map((p) => !!p.pinned_until)).toEqual([false, true]);
  });
  it('scheduled: says it too', async () => {
    const r = await send({ ...ALL, scheduleAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(r.body).toMatchObject({ scheduled: true, pinned: false, notice: NOT_PINNED.waits });
  });
  it('named people: no post, so nothing about a pin', async () => {
    expect((await send({ audience: PEOPLE, push: true, pin: 'day' })).body).not.toHaveProperty('pinned');
  });
  it('waiting without a pin: as before', async () => {
    unread = -1;
    expect((await send({ audience: { mode: 'all' }, push: true })).body).not.toHaveProperty('pinned');
  });
});

it('it went out and its row could not be marked as sent: a success, so nobody sends it again', async () => {
  refuse = (q) => q.table === 'scheduled_notifications' && q.op === 'update';
  expect(await send({ audience: { mode: 'all' }, push: true })).toMatchObject({ status: 200, body: { sent: 1 } });
  expect(pushes).toHaveLength(1);
  expect(posts()).toHaveLength(1);
  // The every-minute cron reads what is due by next_run_at: this row has none.
  expect(mem.tables.scheduled_notifications.map((r) => r.next_run_at)).toEqual([null]);
});

describe('people', () => {
  it('push off: refused in Hebrew, and nothing is published or sent, with the pack flag on too', async () => {
    for (const flag of [false, true]) {
      if (flag) packOn();
      const r = await send({ audience: PEOPLE, push: false });
      expect(r).toEqual({ status: 400, body: { ...PEOPLE_NEED_PUSH } });
    }
    expect(PEOPLE_NEED_PUSH.error).toMatch(/[א-ת]/);
    expect(posts()).toEqual([]);
    expect(mem.tables.scheduled_notifications).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it('push on: each person is sent it, and there is no feed post', async () => {
    const r = await send({ audience: PEOPLE, push: true });
    expect(r.body).toMatchObject({ notifications: 2, visibleTo: 'none' });
    expect(r.body).not.toHaveProperty('notice');
    expect(pushes).toEqual([{ audience: 'athlete', id: uuid(1) }, { audience: 'athlete', id: uuid(2) }]);
    expect(posts()).toEqual([]);
  });

  it('a publisher whose posts need approval is told at once; no draft is kept', async () => {
    user.canApprove = false;
    level = 2;
    expect((await send({ audience: PEOPLE, push: false })).status).toBe(400);
    expect(drafts()).toEqual([]);
    expect((await send({ audience: { mode: 'all' }, push: false })).status).toBe(202);
    expect(drafts()).toHaveLength(1);
  });

  it('approving a draft kept before this change: refused with the same words, still in the list, nothing published', async () => {
    mem.tables.app_settings.push({ key: 'content_drafts', updated_at: null, value: JSON.stringify([{
      id: 'd1', kind: 'messages', path: '/api/admin/publish/message', body: { text: 'אישי', audience: PEOPLE, push: false }, byId: null, byName: null, at: '2026-12-20', title: 'x',
    }]) });
    const r = (await decide(req('/api/admin/content/drafts', { id: 'd1', action: 'approve' }))) as Response;
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ ...PEOPLE_NEED_PUSH });
    expect(drafts()).toHaveLength(1);
    expect(posts()).toEqual([]);
  });
});

describe('packs', () => {
  it.each([true, false])('flag on, push %s: one post per pack, only that pack\'s, and no notice', async (push) => {
    packOn();
    const r = await send({ audience: PACKS, push });
    expect(r.body).toMatchObject({ visibleTo: 'pack' });
    expect(r.body).not.toHaveProperty('notice');
    expect(posts().map((p) => [audienceGroupOf(p.payload), p.group_id, p.visibility])).toEqual([[uuid(8), uuid(8), 'group'], [uuid(9), uuid(9), 'group']]);
  });

  it.each([true, false])('flag off, push %s: the club post as before, and the answer says the whole club sees it', async (push) => {
    const r = await send({ audience: PACKS, push });
    expect(r).toMatchObject({ status: 200, body: { visibleTo: 'club', notice: CLUB_WIDE_NOTICE } });
    expect(posts()).toHaveLength(1);
    expect(audienceGroupOf(posts()[0].payload)).toBeNull();
  });

  it('a scheduled one says it too, before it goes out', async () => {
    const r = await send({ audience: PACKS, push: true, scheduleAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(r.body).toMatchObject({ scheduled: true, visibleTo: 'club', notice: CLUB_WIDE_NOTICE });
    expect(posts()).toEqual([]);
  });

  it('an approved pack draft hands the notice to the approver', async () => {
    mem.tables.app_settings.push({ key: 'content_drafts', updated_at: null, value: JSON.stringify([{
      id: 'd1', kind: 'messages', path: '/api/admin/publish/message', body: { text: 'לדבוקה', audience: PACKS, push: false }, byId: null, byName: null, at: '2026-12-20', title: 'x',
    }]) });
    const r = (await decide(req('/api/admin/content/drafts', { id: 'd1', action: 'approve' }))) as Response;
    expect(await r.json()).toMatchObject({ ok: true, result: { notice: CLUB_WIDE_NOTICE } });
  });
});

describe('the circle (עיגול מדרגות), which has no audience of its own', () => {
  const stories = () => JSON.parse((mem.tables.app_settings.find((r) => r.key === CLUB_STORIES_KEY)?.value as string) ?? '[]') as unknown[];
  const post = async (audience?: unknown) => {
    const r = await circle(req('/api/admin/club-stories', { title: 'שורה', text: 'גוף', days: 1, push: false, ...(audience ? { audience } : {}) }));
    return { status: r.status, body: await r.json() };
  };
  it('with a message to named people: refused, nothing goes up, no draft at level 2', async () => {
    expect(await post(PEOPLE)).toEqual({ status: 400, body: { ...PEOPLE_NO_CIRCLE } });
    user.canApprove = false; user.isStaff = false; level = 2;
    expect((await post(PEOPLE)).status).toBe(400);
    expect(stories()).toEqual([]);
    expect(drafts()).toEqual([]);
  });
  it('for everyone, for packs, or with no audience (installed apps): as before', async () => {
    for (const a of [{ mode: 'all' }, PACKS, undefined]) expect((await post(a)).status).toBe(200);
    expect(stories()).toHaveLength(3);
  });
});

describe('the website asks before anything is sent', () => {
  const page = readFileSync('src/app/(app)/dashboard/content/publish/page.tsx', 'utf8');
  it('people + the circle, or people without the push: the reason is on screen and publish is off; the circle carries the audience', () => {
    expect(page).toContain("place === 'both' ? PEOPLE_NO_CIRCLE.error : peopleOnly && !push ? PEOPLE_NEED_PUSH.error : null");
    expect(page).toContain("canSend = kind === 'message' ? !tooWide &&");
    expect(page).toMatch(/\{tooWide && <p role="alert"/);
    expect(page).toContain('...toCircle, push: false, audience');
  });
});

describe('everyone', () => {
  it.each([true, false])('push %s: one club post, as before', async (push) => {
    const r = await send({ audience: { mode: 'all' }, push });
    expect(r).toMatchObject({ status: 200, body: { visibleTo: 'club' } });
    expect(r.body).not.toHaveProperty('notice');
    expect(posts()).toHaveLength(1);
  });
});

describe('reachAnswer (the notification center and surveys use it too)', () => {
  it('per audience type', () => {
    expect(reachAnswer('all', true)).toEqual({ visibleTo: 'club' });
    expect(reachAnswer('athlete', false)).toEqual({ visibleTo: 'none' });
    expect(reachAnswer('group', true)).toEqual({ visibleTo: 'pack' });
    expect(reachAnswer('group', false)).toEqual({ visibleTo: 'club', notice: CLUB_WIDE_NOTICE });
    expect(reachAnswer('academy', true)).toEqual({ visibleTo: 'club', notice: CLUB_WIDE_NOTICE });
  });
});
