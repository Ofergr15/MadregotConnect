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
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => true }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: async (...a: unknown[]) => { pushes.push(a[1]); return { sent: 1 }; } }));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: async () => ({}), resolveAudience: async () => [] }));
vi.mock('@/lib/week-setup/server', async (orig) => ({ ...(await orig<object>()), logWeek: async () => {} }));

const { POST: message } = await import('@/app/api/admin/publish/message/route');
const { POST: decide } = await import('@/app/api/admin/content/drafts/route');
const { POST: circle } = await import('@/app/api/admin/club-stories/route');
const { CLUB_WIDE_NOTICE, PEOPLE_NEED_PUSH, PEOPLE_NO_CIRCLE, reachAnswer } = await import('@/lib/publish/reach');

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
/** 23.12: the flag is on by default, so "off" is the off row. */
const packOff = () => mem.tables.feature_enablements.push({ feature: 'pack_feed_audience', scope_type: 'club', scope_id: '*', enabled: false, set_by: null, set_at: null });
const drafts = () => JSON.parse((mem.tables.app_settings.find((r) => r.key === 'content_drafts')?.value as string) ?? '[]') as Array<{ id: string }>;

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA });
  pushes.length = 0;
  level = 3;
  user.canApprove = true;
  user.isStaff = true;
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
    packOff();
    const r = await send({ audience: PACKS, push });
    expect(r).toMatchObject({ status: 200, body: { visibleTo: 'club', notice: CLUB_WIDE_NOTICE } });
    expect(posts()).toHaveLength(1);
    expect(audienceGroupOf(posts()[0].payload)).toBeNull();
  });

  it('flag off: a scheduled one says it too, before it goes out', async () => {
    packOff();
    const r = await send({ audience: PACKS, push: true, scheduleAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(r.body).toMatchObject({ scheduled: true, visibleTo: 'club', notice: CLUB_WIDE_NOTICE });
    expect(posts()).toEqual([]);
  });

  it('flag off: an approved pack draft hands the notice to the approver', async () => {
    packOff();
    mem.tables.app_settings.push({ key: 'content_drafts', updated_at: null, value: JSON.stringify([{
      id: 'd1', kind: 'messages', path: '/api/admin/publish/message', body: { text: 'לדבוקה', audience: PACKS, push: false }, byId: null, byName: null, at: '2026-12-20', title: 'x',
    }]) });
    const r = (await decide(req('/api/admin/content/drafts', { id: 'd1', action: 'approve' }))) as Response;
    expect(await r.json()).toMatchObject({ ok: true, result: { notice: CLUB_WIDE_NOTICE } });
  });
});

describe('packs, with no row (on by default since 23.12)', () => {
  it('each pack gets its own post, and nobody is told the whole club sees it', async () => {
    const r = await send({ audience: PACKS, push: false });
    expect(r.status).toBe(200);
    expect(r.body).not.toHaveProperty('notice');
    expect(posts().map((p) => audienceGroupOf(p.payload)).sort()).toEqual([...PACKS.groupIds].sort());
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
