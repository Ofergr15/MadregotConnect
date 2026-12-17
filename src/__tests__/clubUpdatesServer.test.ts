import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { mentionToken } from '@/lib/feed/mentions';
import { DEFAULT_CONFIG } from '@/lib/club-updates/model';

/**
 * lib/club-updates/server — "עדכונים מהמועדון": config, the stream (rows → cards), topics,
 * and the push after the undo window. In-memory DB; Next's cache passes through; the push
 * sender is a spy.
 */

const revalidateTag = vi.fn();
vi.mock('next/cache', () => ({ unstable_cache: (fn: (...a: unknown[]) => unknown) => fn, revalidateTag: (...a: unknown[]) => revalidateTag(...a) }));
const notifyAthlete = vi.fn(async (_o: Record<string, unknown>) => ({ delivered: 1 }));
vi.mock('@/lib/push', () => ({ notifyAthlete: (o: Record<string, unknown>) => notifyAthlete(o) }));

const srv = await import('@/lib/club-updates/server');

const COLS = ['id', 'author_athlete_id', 'topic_id', 'body', 'image_url', 'breaking', 'pinned', 'notify_at', 'notified_at', 'edited_at', 'deleted_at', 'created_at'];
const SCHEMA = {
  app_settings: ['key', 'value', 'updated_at'],
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'role', 'extra_roles', 'status'],
  club_updates: COLS,
  club_update_reactions: ['update_id', 'athlete_id', 'emoji'],
  club_update_topics: ['id', 'name', 'event_id', 'pinned_text', 'opens_at', 'closes_at'],
};
let mem: ReturnType<typeof createMemoryDb>;

const WRITER = uid(), RUNNER = uid(), RUNNER2 = uid(), CLUB = uid(), LEFT = uid();
const row = (over: Record<string, unknown> = {}) => ({
  id: uid(), author_athlete_id: WRITER, topic_id: null, body: 'hello', image_url: null, breaking: false, pinned: false,
  notify_at: null, notified_at: null, edited_at: null, deleted_at: null, created_at: '2026-12-10T08:00:00.000Z', ...over,
});

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA, unique: { app_settings: [['key']] } });
  mem.tables.athletes.push(
    { id: WRITER, coach_id: COACH_ID, name: '  יעל כהן ', avatar_url: 'a.png', role: 'runner', extra_roles: ['coach'], status: 'active' },
    { id: RUNNER, coach_id: COACH_ID, name: 'דן', avatar_url: null, role: 'runner', extra_roles: null, status: 'active' },
    { id: RUNNER2, coach_id: COACH_ID, name: 'רוני', avatar_url: null, role: 'runner', extra_roles: null, status: 'active' },
    { id: CLUB, coach_id: COACH_ID, name: 'מדרגות', avatar_url: null, role: 'admin', extra_roles: null, status: 'active' },
    { id: LEFT, coach_id: COACH_ID, name: 'עזב', avatar_url: null, role: 'runner', extra_roles: null, status: 'inactive' },
  );
  revalidateTag.mockClear();
  notifyAthlete.mockClear();
  notifyAthlete.mockImplementation(async () => ({ delivered: 1 }));
});

describe('config', () => {
  it('defaults when unset, round-trips through app_settings, overwrites in place', async () => {
    expect(await srv.readConfig(mem.client)).toEqual(DEFAULT_CONFIG);
    expect(await srv.writeConfig(mem.client, { enabled: true, writerIds: [WRITER] })).toBe(true);
    expect(await srv.writeConfig(mem.client, { enabled: true, writerIds: [WRITER, RUNNER] })).toBe(true);
    expect(mem.tables.app_settings).toHaveLength(1);
    expect(mem.tables.app_settings[0].key).toBe(srv.CONFIG_KEY);
    expect(await srv.readConfig(mem.client)).toEqual({ enabled: true, writerIds: [WRITER, RUNNER] });
  });
  it('writeConfig answers false on a failed write', async () => {
    mem = createMemoryDb({ schema: { ...SCHEMA, app_settings: ['key', 'value'] } });
    expect(await srv.writeConfig(mem.client, { enabled: true, writerIds: [] })).toBe(false);
  });
});

describe('small helpers', () => {
  it('isMissingTable: the codes of an unmigrated database only', () => {
    for (const code of ['42P01', 'PGRST205', 'PGRST200']) expect(srv.isMissingTable({ code })).toBe(true);
    expect(srv.isMissingTable({ code: '42703' })).toBe(false);
    expect(srv.isMissingTable(null)).toBe(false);
    expect(srv.isMissingTable(undefined)).toBe(false);
  });
  it('roleLabel: admin over coach over staff, extra roles counted', () => {
    expect(srv.roleLabel('admin', null)).toBe('מנהל');
    expect(srv.roleLabel('runner', ['admin'])).toBe('מנהל');
    expect(srv.roleLabel('coach', null)).toBe('מאמן');
    expect(srv.roleLabel('runner', ['academy_coach'])).toBe('מאמן');
    expect(srv.roleLabel(null, null)).toBe('צוות');
  });
  it('sinceKey floors to the minute; empty is null; junk passes through', () => {
    expect(srv.sinceKey('2026-12-10T08:15:42.123Z')).toBe('2026-12-10T08:15:00.000Z');
    expect(srv.sinceKey(null)).toBeNull();
    expect(srv.sinceKey('')).toBeNull();
    expect(srv.sinceKey('yesterday')).toBe('yesterday');
  });
  it('UUID_RE', () => {
    expect(srv.UUID_RE.test(WRITER)).toBe(true);
    expect(srv.UUID_RE.test(`${WRITER}x`)).toBe(false);
  });
  it('wantsPush: breaking, or a tag of somebody other than the author', () => {
    expect(srv.wantsPush('x', true, WRITER)).toBe(true);
    expect(srv.wantsPush('x', false, WRITER)).toBe(false);
    expect(srv.wantsPush(`hi ${mentionToken('דן', RUNNER)}`, false, WRITER)).toBe(true);
    expect(srv.wantsPush(`me ${mentionToken('יעל', WRITER)}`, false, WRITER)).toBe(false);
  });
});

describe('loadRow / project / listUpdates', () => {
  it('loadRow: the row, or null', async () => {
    const r = row();
    mem.tables.club_updates.push(r);
    expect(await srv.loadRow(mem.client, r.id)).toMatchObject({ id: r.id, body: 'hello' });
    expect(await srv.loadRow(mem.client, uid())).toBeNull();
  });

  it('project: author card, reactions in the fixed order with the viewer’s own marked', async () => {
    const r = row();
    const orphan = row({ author_athlete_id: uid() });
    mem.tables.club_update_reactions.push(
      { update_id: r.id, athlete_id: RUNNER, emoji: '🎉' },
      { update_id: r.id, athlete_id: RUNNER2, emoji: '🔥' },
      { update_id: r.id, athlete_id: RUNNER, emoji: '🔥' },
    );
    const [card, other] = await srv.project(mem.client, [r, orphan], RUNNER2);
    expect(card.author).toEqual({ id: WRITER, name: 'יעל כהן', avatarUrl: 'a.png', role: 'מאמן' });
    expect(card.reactions).toEqual([{ emoji: '🔥', count: 2, mine: true }, { emoji: '🎉', count: 1, mine: false }]);
    expect(other.author).toMatchObject({ name: 'מדרגות', avatarUrl: null, role: 'צוות' });
    expect(other.reactions).toEqual([]);
    expect(await srv.project(mem.client, [], RUNNER)).toEqual([]);
  });

  it('newest first, deleted ones gone, an old pin appended past the limit', async () => {
    const oldPin = row({ pinned: true, body: 'pinned', created_at: '2026-01-01T00:00:00.000Z' });
    mem.tables.club_updates.push(
      oldPin,
      row({ body: 'a', created_at: '2026-12-10T08:00:00.000Z' }),
      row({ body: 'b', created_at: '2026-12-11T08:00:00.000Z' }),
      row({ body: 'gone', created_at: '2026-12-12T08:00:00.000Z', deleted_at: '2026-12-12T08:01:00.000Z' }),
    );
    const { updates, missing } = await srv.listUpdates(mem.client, null, { limit: 2 });
    expect(missing).toBe(false);
    expect(updates.map((u) => u.body)).toEqual(['b', 'a', 'pinned']);
  });

  it('since and topic filters; an empty topic filter matches nothing', async () => {
    const T = uid();
    mem.tables.club_updates.push(
      row({ body: 'old', created_at: '2026-12-01T08:00:00.000Z', topic_id: T }),
      row({ body: 'new-in-topic', created_at: '2026-12-11T08:00:00.000Z', topic_id: T }),
      row({ body: 'new-other', created_at: '2026-12-11T09:00:00.000Z' }),
    );
    const since = await srv.listUpdates(mem.client, null, { limit: 10, since: '2026-12-05T00:00:30Z' });
    expect(since.updates.map((u) => u.body)).toEqual(['new-other', 'new-in-topic']);
    const topic = await srv.listUpdates(mem.client, null, { limit: 10, topicIds: [T] });
    expect(topic.updates.map((u) => u.body)).toEqual(['new-in-topic', 'old']);
    expect(await srv.listUpdates(mem.client, null, { limit: 10, topicIds: [] })).toEqual({ updates: [], missing: false });
  });

  it('before migration 154: missing, not an error', async () => {
    const { club_updates: _c, ...rest } = SCHEMA;
    mem = createMemoryDb({ schema: rest });
    expect(await srv.listUpdates(mem.client, null, { limit: 5 })).toEqual({ updates: [], missing: true });
  });

  it('any other read error is thrown (never cached as empty)', async () => {
    mem = createMemoryDb({ schema: { ...SCHEMA, club_updates: COLS.filter((c) => c !== 'image_url') } });
    await expect(srv.listUpdates(mem.client, null, { limit: 5 })).rejects.toMatchObject({ code: '42703' });
  });
});

describe('listTopics', () => {
  it('by event and by id, earliest-opening first, mapped to camelCase', async () => {
    const E = uid();
    const t1 = { id: uid(), name: 'Expo', event_id: E, pinned_text: 'p', opens_at: '2026-12-02T00:00:00Z', closes_at: null };
    const t2 = { id: uid(), name: 'Race day', event_id: E, pinned_text: null, opens_at: '2026-12-01T00:00:00Z', closes_at: '2026-12-03T00:00:00Z' };
    const t3 = { id: uid(), name: 'Other', event_id: null, pinned_text: null, opens_at: '2026-11-01T00:00:00Z', closes_at: null };
    mem.tables.club_update_topics.push(t1, t2, t3);
    const byEvent = await srv.listTopics(mem.client, { eventId: E });
    expect(byEvent.topics.map((t) => t.name)).toEqual(['Race day', 'Expo']);
    expect(byEvent.topics[1]).toEqual({ id: t1.id, eventId: E, name: 'Expo', pinnedText: 'p', opensAt: t1.opens_at, closesAt: null });
    expect((await srv.listTopics(mem.client, { ids: [t3.id] })).topics.map((t) => t.name)).toEqual(['Other']);
  });
  it('missing table → missing; other errors throw', async () => {
    const { club_update_topics: _t, ...rest } = SCHEMA;
    mem = createMemoryDb({ schema: rest });
    expect(await srv.listTopics(mem.client, {})).toEqual({ topics: [], missing: true });
    mem = createMemoryDb({ schema: { ...SCHEMA, club_update_topics: ['id', 'name'] } });
    await expect(srv.listTopics(mem.client, {})).rejects.toMatchObject({ code: '42703' });
  });
});

describe('sendUpdatePush', () => {
  const targets = () => notifyAthlete.mock.calls.map(([o]) => o.athleteId).sort();

  it('breaking → every active member but the author and the club account; claims once', async () => {
    const r = row({ breaking: true, body: 'מבזק: האימון בוטל' });
    mem.tables.club_updates.push(r);
    expect(await srv.sendUpdatePush(mem.client, r.id)).toBe(2);
    expect(targets()).toEqual([RUNNER, RUNNER2].sort());
    const call = notifyAthlete.mock.calls[0][0] as { kind: string; category: string; url: string; tag: string; copy: (l: string) => { title: string; body: string } };
    expect(call).toMatchObject({ kind: 'club_update', category: 'news', url: `/updates?u=${r.id}`, tag: `club-update-${r.id}`, actorAthleteId: WRITER });
    expect(call.copy('he')).toEqual({ title: '🟠 מבזק · מדרגות', body: 'מבזק: האימון בוטל' });
    expect(call.copy('en').title).toBe('🟠 Breaking · Madregot');
    expect(mem.tables.club_updates[0].notified_at).toBeTruthy();
    expect(revalidateTag).toHaveBeenCalled();

    notifyAthlete.mockClear();
    expect(await srv.sendUpdatePush(mem.client, r.id)).toBe(0);
    expect(notifyAthlete).not.toHaveBeenCalled();
  });

  it('a tag → only the tagged runner, as a mention, with the writer’s first name and the plain text', async () => {
    const r = row({ body: `כל הכבוד ${mentionToken('דן', RUNNER)}!` });
    mem.tables.club_updates.push(r);
    expect(await srv.sendUpdatePush(mem.client, r.id)).toBe(1);
    expect(targets()).toEqual([RUNNER]);
    const call = notifyAthlete.mock.calls[0][0] as { kind: string; category: string; copy: (l: string) => { title: string; body: string } };
    expect(call).toMatchObject({ kind: 'club_update_mention', category: 'teammates' });
    expect(call.copy('he')).toEqual({ title: 'אזכור מ־יעל בעדכונים מהמועדון', body: 'כל הכבוד @דן!' });
    expect(call.copy('en').title).toBe('יעל wrote about you in the club updates');
  });

  it('breaking with a tag: the tagged runner gets the mention, nobody twice', async () => {
    const r = row({ breaking: true, body: `${mentionToken('דן', RUNNER)} מוביל` });
    mem.tables.club_updates.push(r);
    await srv.sendUpdatePush(mem.client, r.id);
    expect(targets()).toEqual([RUNNER, RUNNER2].sort());
    const kinds = Object.fromEntries(notifyAthlete.mock.calls.map(([o]) => [o.athleteId, o.kind]));
    expect(kinds).toEqual({ [RUNNER]: 'club_update_mention', [RUNNER2]: 'club_update' });
  });

  it('a deleted update (ביטול in the window) sends nothing', async () => {
    const r = row({ breaking: true, deleted_at: '2026-12-10T08:00:05Z' });
    mem.tables.club_updates.push(r);
    expect(await srv.sendUpdatePush(mem.client, r.id)).toBe(0);
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(mem.tables.club_updates[0].notified_at).toBeNull();
  });

  it('a long body is cut to 140 characters; one failed send does not stop the rest', async () => {
    const r = row({ breaking: true, body: 'א'.repeat(200) });
    mem.tables.club_updates.push(r);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    notifyAthlete.mockImplementationOnce(async () => { throw new Error('apns down'); });
    expect(await srv.sendUpdatePush(mem.client, r.id)).toBe(1);
    const body = (notifyAthlete.mock.calls[0][0] as { copy: (l: string) => { body: string } }).copy('he').body;
    expect(body).toHaveLength(140);
    expect(body.endsWith('…')).toBe(true);
  });

  it('an author with no name signs as the club', async () => {
    const r = row({ author_athlete_id: uid(), body: `hi ${mentionToken('דן', RUNNER)}` });
    mem.tables.club_updates.push(r);
    await srv.sendUpdatePush(mem.client, r.id);
    expect((notifyAthlete.mock.calls[0][0] as { copy: (l: string) => { title: string } }).copy('he').title).toBe('אזכור מ־המועדון בעדכונים מהמועדון');
  });
});
