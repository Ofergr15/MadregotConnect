import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { FEATURES } from '@/lib/features/flags';
import { createMemoryDb, uid } from './helpers/memory-db';

/** 167b: "X joined the pack" in the pack's chat. The real rules over a memory database and a memory Stream. */
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let failing: string | null = null;
const open = () => createMemoryDb({ schema: SCHEMA, fail: (q) => (failing === q.table ? { code: '57014', message: 'timeout' } : null) });
let db = open();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@/lib/push', () => ({ notifyAthlete: notify, notifyAthletes: notify }));

/** Memory Stream: a room is there only once somebody opened it, and an id is taken for good. */
const rooms = new Set<string>();
const sent = new Map<string, { room: string; message: Record<string, unknown>; options: unknown }>();
vi.mock('@/lib/stream/server', async (orig) => ({ ...(await orig<object>()), getStreamServerClient: () => ({
  upsertUsers: async () => ({}),
  channel: (_t: string, room: string) => ({ sendMessage: async (message: { id: string }, options: unknown) => {
    if (!rooms.has(room)) throw new Error(`Can't find channel with id messaging:${room}`);
    if (sent.has(message.id)) throw new Error(`a message with ID ${message.id} already exists`);
    sent.set(message.id, { room, message, options });
    return { message };
  } }),
}) }));

const { cameIntoPack, runJoinedLines } = await import('@/lib/group-chat/joined-line');
const { groupChannelId } = await import('@/lib/group-chat/server');
const { threadLines } = await import('@/lib/group-chat/web');

const [P1, P2, NEW, OLD] = Array.from({ length: 4 }, uid);
const T0 = Date.parse('2026-12-23T10:00:00Z'), MIN = 60_000;
const at = (min: number) => new Date(T0 + min * MIN).toISOString();
const person = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, email: `${name[0]}@example.test`, group_id: P1, status: 'active', approved: true, approved_at: at(-600_000), created_at: at(-600_010), role: 'runner', extra_roles: null,
  birth_date: '1990-01-01', is_youth: false, is_test_account: false, is_academy: false, ...over,
});
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
/** As recordPackChange writes it. */
const move = (id: string, to: string, min: number, by = 'coach') => {
  const h = db.tables.athlete_pack_history, from = row(id).group_id;
  if (!h.some((r) => r.athlete_id === id)) h.push({ id: uid(), athlete_id: id, group_id: from, from_date: '2000-01-01', created_at: at(min), changed_by: 'seed' });
  h.push({ id: uid(), athlete_id: id, group_id: to, from_date: at(min).slice(0, 10), created_at: at(min), changed_by: by });
  row(id).group_id = to;
};
const flag = (feature: string, enabled = true) => db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled });
const run = (min: number) => runJoinedLines(db.client as never, new Date(T0 + min * MIN));
const lines = () => [...sent.values()].map((s) => [s.room === groupChannelId(P1) ? 'P1' : 'P2', s.message.text]);

beforeEach(() => {
  failing = null; db = open(); sent.clear(); rooms.clear(); notify.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
  rooms.add(groupChannelId(P1)); rooms.add(groupChannelId(P2));
  db.tables.groups.push({ id: P1, name: 'Group 1' }, { id: P2, name: 'Group 2' });
  db.tables.athletes.push(person(OLD, 'Avi Cohen'));
  flag('pack_chat_joined_line'); flag('native_pack_chat');
});
afterEach(() => vi.restoreAllMocks());

it('off by default, and off writes nothing', async () => {
  expect(FEATURES.pack_chat_joined_line.defaultEnabled).toBe(false);
  db.tables.feature_enablements = [{ feature: 'native_pack_chat', scope_type: 'club', scope_id: '*', enabled: true }];
  move(OLD, P2, 0);
  expect(await run(15)).toBe(0);
  expect(lines()).toEqual([]);
});

it('moved to another pack: one line there, with the first name alone, none where they left, and nobody gets a push', async () => {
  move(OLD, P2, 0);
  expect(await run(5)).toBe(0); // it may still be undone
  expect(await run(11)).toBe(1);
  for (const m of [12, 20, 60, 170]) expect(await run(m)).toBe(0);
  expect(lines()).toEqual([['P2', 'הצטרפות חדשה לדבוקה: Avi']]);
  expect([...sent.values()][0]).toMatchObject({ message: { type: 'system', silent: true, user_id: OLD, pack_event: 'joined' }, options: { skip_push: true } });
  expect(notify).not.toHaveBeenCalled();
});

it('let into the club: the pack they were put in, counted from the approval', async () => {
  db.tables.athletes.push(person(NEW, 'Noa Levi', { created_at: at(-3000), approved_at: null, approved: false }));
  db.tables.athlete_pack_history.push({ id: uid(), athlete_id: NEW, group_id: P1, from_date: at(-3000).slice(0, 10), created_at: at(-3000), changed_by: 'self' });
  expect(await run(0)).toBe(0);
  Object.assign(row(NEW), { approved: true, approved_at: at(0) });
  await run(15); await run(30);
  expect(lines()).toEqual([['P1', 'הצטרפות חדשה לדבוקה: Noa']]);
});

it('a move that was undone at once leaves no line in either pack', async () => {
  move(OLD, P2, 0); move(OLD, P1, 4);
  for (const m of [5, 11, 15, 60]) await run(m);
  expect(lines()).toEqual([]);
});

it('back after a real time away: a line of its own', async () => {
  move(OLD, P2, 0); await run(12);
  move(OLD, P1, 5000); await run(5012); await run(5020);
  expect(lines().map(([r]) => r)).toEqual(['P2', 'P1']);
});

it.each([
  ['removed from the club', { status: 'removed' }], ['out of the pack', { group_id: null }], ['under 21 by the mark', { is_youth: true }], ['under 21 by the birth date', { birth_date: '2010-01-01' }],
  ['of an unknown age', { birth_date: null }], ['a coach', { role: 'coach' }], ['a test account', { is_test_account: true }], ['with no name', { name: '' }],
])('%s: no line', async (_n, over) => {
  move(OLD, P2, 0);
  Object.assign(row(OLD), over);
  expect(await run(15)).toBe(0);
  expect(lines()).toEqual([]);
});

it('not about somebody who left the chat or does not have it, and a chat nobody opened is not opened', async () => {
  move(OLD, P2, 0);
  db.tables.group_chat_mutes.push({ group_id: P2, athlete_id: OLD, muted: false, left_at: at(1) });
  await run(15);
  db.tables.group_chat_mutes = [];
  db.tables.feature_enablements = db.tables.feature_enablements.filter((r) => r.feature !== 'native_pack_chat');
  await run(16);
  flag('native_pack_chat'); rooms.clear();
  expect(await run(17)).toBe(0);
  expect(lines()).toEqual([]);
});

it.each(['athletes', 'athlete_pack_history'])('%s not read: nothing is written, and the next run does it', async (table) => {
  move(OLD, P2, 0);
  failing = table;
  await expect(run(15)).rejects.toBeTruthy();
  failing = null;
  expect(await run(20)).toBe(1);
});

it('turned on later: nothing about who joined before that', async () => {
  move(OLD, P2, 0);
  expect(await run(181)).toBe(0);
});

describe('when they came', () => {
  const m = (group_id: string, min: number) => ({ group_id, from_date: at(min).slice(0, 10), created_at: at(min) });
  const old = { approved_at: at(-600_000), created_at: at(-600_010) };
  it('a pack that was changed with no row says nothing', () => expect(cameIntoPack(old, [m(P1, 0)], P2)).toBeNull());
  it('a moment in another pack does not make them new, and keeps the first date', () => expect(cameIntoPack(old, [m(P2, 0), m(P1, 20), m(P2, 25)], P2)).toBe(at(0)));
});

it('the website draws it as a line and not as their words', () => {
  const [l] = threadLines([{ id: 'x', type: 'system', text: 'הצטרפות חדשה לדבוקה: Avi', user: { id: OLD, name: 'Avi Cohen' } }], OLD);
  expect(l).toMatchObject({ system: true, mine: false });
});
