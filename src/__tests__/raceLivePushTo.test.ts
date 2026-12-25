import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

/** Live race: the pushes and the finisher card name the event's own race, and the pushes follow the shared recipient rule. */

const h = vi.hoisted(() => ({
  pushed: [] as { to: string[]; he: { title: string; body: string }; en: { title: string } }[],
  inbox: [] as { athleteId: string; title: string }[],
}));
type Sub = { athlete_id: string };
type Copy = { title: string; body: string };
vi.mock('@/lib/push', () => ({
  subscriptionsForAthletes: async (ids: string[]) => ids.map((id) => ({ athlete_id: id })),
  sendPushLocalized: async (subs: Sub[], build: (l: string) => Copy) => {
    h.pushed.push({ to: subs.map((s) => s.athlete_id), he: build('he'), en: build('en') });
    return { sent: subs.length, byAthlete: Object.fromEntries(subs.map((s) => [s.athlete_id, 1])) };
  },
  persistNotifications: async (rows: { athleteId: string; title: string }[]) => { h.inbox.push(...rows); },
}));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => { throw new Error('use the fake'); } }));

import { postFinisherCard, sendMilestonePush } from '@/lib/race-live/server';
import { clearYouthCache } from '@/lib/youth/world';

type Row = Record<string, unknown>;
/** Tables in memory; `failing` answers an error for a table, or for one filtered column ("athletes.is_youth"). */
function fake(tables: Record<string, Row[]>, failing: string[] = []): SupabaseClient {
  const from = (name: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    const asked: string[] = [name];
    let update: Row | null = null;
    const run = () => {
      if (asked.some((a) => failing.includes(a))) return { data: null, error: { message: 'timeout' } };
      const rows = (tables[name] ??= []).filter((r) => filters.every((f) => f(r)));
      if (update) for (const r of rows) Object.assign(r, update);
      return { data: rows, error: null };
    };
    const api = {
      select: () => api, limit: () => api,
      eq: (k: string, v: unknown) => { asked.push(`${name}.${k}`); if (!k.includes('->>')) filters.push((r) => r[k] === v); return api; },
      in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return api; },
      update: (p: Row) => { update = p; return api; },
      insert: async (p: Row) => { (tables[name] ??= []).push({ id: 'card', ...p }); return { error: null }; },
      maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
      then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, no),
    };
    return api;
  };
  return { from } as unknown as SupabaseClient;
}

const VALENCIA = { id: 'ev', name: "מרתון ולנסיה '26", location: 'Valencia, Spain', race_class: 'marathon' };
const TIBERIAS = { id: 'ev', name: 'מרתון טבריה', location: 'Tiberias', race_class: 'marathon' };
const athlete = (id: string, more: Row = {}) => ({ id, name: `Runner ${id}`, role: 'runner', extra_roles: [], is_youth: false, ...more });
const finish = (db: SupabaseClient, athleteId: string, to: string[]) =>
  sendMilestonePush(db, { eventId: 'ev', athleteId, milestone: 'finish', elapsedSec: 10721, predictedSec: null, to });
const SPLITS = [{ point: 'start' as const, elapsedSec: 0 }, { point: 'finish' as const, elapsedSec: 10721 }];

beforeEach(() => {
  h.pushed.length = 0; h.inbox.length = 0;
  clearYouthCache();
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

describe('the name of the race', () => {
  it('Valencia reads exactly as before', async () => {
    const tables: Record<string, Row[]> = { events: [VALENCIA], athletes: [athlete('r')], feed_items: [] };
    await finish(fake(tables), 'r', ['fan']);
    expect(h.pushed[0].he).toMatchObject({ title: 'מרתון ולנסיה 🎉', body: 'Runner r · סיום ב-2:58:41 🎉' });
    expect(h.pushed[0].en.title).toBe('Valencia Marathon 🎉');
    expect(h.inbox[0].title).toBe('מרתון ולנסיה 🎉');
    await postFinisherCard(fake(tables), 'ev', 'r', SPLITS);
    expect(tables.feed_items[0].body).toBe('מרתון ולנסיה · 2:58:41');
  });
  it('another race has its own name, in the push, the inbox and the card', async () => {
    const tables: Record<string, Row[]> = { events: [TIBERIAS], athletes: [athlete('r')], feed_items: [] };
    await finish(fake(tables), 'r', ['fan']);
    expect([h.pushed[0].he.title, h.pushed[0].en.title, h.inbox[0].title]).toEqual(Array(3).fill('מרתון טבריה 🎉'));
    await postFinisherCard(fake(tables), 'ev', 'r', SPLITS);
    expect(tables.feed_items[0].body).toBe('מרתון טבריה · 2:58:41');
  });
  it('an event that was not read is not called Valencia, and a card that is up keeps its name', async () => {
    const card = { id: 'c', type: 'achievement', author_athlete_id: 'r', body: 'מרתון טבריה · 2:59:00' };
    const tables: Record<string, Row[]> = { events: [TIBERIAS], athletes: [athlete('r')], feed_items: [card] };
    await finish(fake(tables, ['events']), 'r', ['fan']);
    expect([h.pushed[0].he.title, h.pushed[0].en.title]).toEqual(['מרוץ 🎉', 'Race 🎉']);
    await postFinisherCard(fake(tables, ['events']), 'ev', 'r', SPLITS);
    expect(card.body).toBe('מרתון טבריה · 2:58:41');
  });
});

describe('who hears about a runner', () => {
  const people = [athlete('adult'), athlete('fan'), athlete('young', { is_youth: true }), athlete('young2', { is_youth: true }), athlete('coach', { role: 'coach' })];
  const all = (but: string) => people.map((p) => p.id).filter((id) => id !== but);
  const told = () => ({ push: h.pushed.flatMap((p) => p.to), inbox: h.inbox.map((r) => r.athleteId) });

  it('a youth runner: the staff only', async () => {
    await finish(fake({ events: [VALENCIA], athletes: people }), 'young', all('young'));
    expect(told()).toEqual({ push: ['coach'], inbox: ['coach'] });
  });
  it('an adult runner: no youth', async () => {
    await finish(fake({ events: [VALENCIA], athletes: people }), 'adult', all('adult'));
    expect(told()).toEqual({ push: ['fan', 'coach'], inbox: ['fan', 'coach'] });
  });
  it('the youth list was not read: nobody', async () => {
    expect(await finish(fake({ events: [VALENCIA], athletes: people }, ['athletes.is_youth']), 'adult', all('adult'))).toBe(0);
    expect(told()).toEqual({ push: [], inbox: [] });
  });
});
