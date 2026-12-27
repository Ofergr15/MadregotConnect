import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * R125-09: two coaches with the same date open. The later save replaced the other one's session
 * without a word. With the `updatedAt` the form was opened on, a session saved since stops it (409,
 * with that session); a save that sends none works as it always did. Real route, one database.
 */
vi.useFakeTimers({ toFake: ['Date'] });
afterAll(() => { vi.useRealTimers(); });
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'me', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: true } }) }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => {} }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
const route = await import('@/app/api/day-session/route');

const DATE = '2030-01-15';
const put = async (over: object) => {
  vi.setSystemTime(Date.now() + 60_000);
  const r = await route.PUT(new Request('http://x/api/day-session', { method: 'PUT', body: JSON.stringify({ date: DATE, startTime: '19:00', place: 'Park', quickText: '6x1000', nutrition: [], publish: false, notify: false, ...over }) }));
  return { status: r.status, body: await r.json() };
};
const open = async () => (await (await route.GET(new Request(`http://x/api/day-session?date=${DATE}`))).json()).session;
const place = () => db.tables.day_sessions.map((r) => r.place);
beforeEach(() => {
  vi.setSystemTime(new Date('2030-01-10T08:00:00Z'));
  db = createMemoryDb({ schema: SCHEMA, unique: { day_sessions: [['session_date']] }, defaults: { day_sessions: () => ({ id: uid() }) } });
});

describe('PUT /api/day-session with the updatedAt that was seen', () => {
  it('nobody else saved: saved, and its answer carries the one for the next save', async () => {
    const first = await put({ updatedAt: null });
    expect(first.status).toBe(200);
    const second = await put({ place: 'Track', updatedAt: first.body.session.updatedAt });
    expect(second.status).toBe(200);
    expect((await put({ place: 'Beach', updatedAt: second.body.session.updatedAt })).status).toBe(200);
    expect(place()).toEqual(['Beach']);
  });

  it('saved by somebody else since: 409 with theirs, and theirs stays', async () => {
    await put({});
    const seen = (await open()).updatedAt;
    await put({ place: 'Theirs' });
    const r = await put({ place: 'Mine', updatedAt: seen });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'session_changed', session: { place: 'Theirs' } });
    expect(place()).toEqual(['Theirs']);
    // Loaded, and saved again on top of it.
    expect((await put({ place: 'Mine', updatedAt: r.body.session.updatedAt })).status).toBe(200);
  });

  it('a date that was empty when it was opened, and is not any more; and one deleted since', async () => {
    await put({ place: 'Theirs' });
    expect((await put({ place: 'Mine', updatedAt: null })).status).toBe(409);
    const seen = (await open()).updatedAt;
    db.tables.day_sessions.length = 0;
    const r = await put({ place: 'Mine', updatedAt: seen });
    expect([r.status, r.body.session]).toEqual([409, null]);
    expect(place()).toEqual([]);
  });

  it('a save that lands between the check and the write is not replaced', async () => {
    for (const had of [true, false]) {
      db.tables.day_sessions.length = 0;
      if (had) await put({});
      const seen = (await open())?.updatedAt ?? null;
      const from = db.client.from.bind(db.client);
      let reads = 0;
      const spy = vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
        // The route reads the date, then writes it: the other coach comes in between.
        if (t === 'day_sessions' && (reads += 1) === 2) {
          if (had) Object.assign(db.tables.day_sessions[0], { place: 'Theirs', updated_at: '2030-01-11T00:00:00+00:00' });
          else db.tables.day_sessions.push({ id: uid(), session_date: DATE, place: 'Theirs', steps: [], updated_at: '2030-01-11T00:00:00+00:00' });
        }
        return from(t);
      }) as never);
      expect((await put({ place: 'Mine', updatedAt: seen })).status).toBe(409);
      expect(place()).toEqual(['Theirs']);
      spy.mockRestore();
    }
  });

  it('the same save sent again after a lost answer is not a conflict with oneself', async () => {
    await put({});
    const seen = (await open()).updatedAt;
    expect((await put({ place: 'Mine', updatedAt: seen })).status).toBe(200);
    expect((await put({ place: 'Mine', updatedAt: seen })).status).toBe(200);
  });

  it('the moment is compared, not its spelling; a value that is no time is refused', async () => {
    await put({});
    const seen = (await open()).updatedAt as string;
    expect((await put({ place: 'Mine', updatedAt: new Date(seen).toISOString().replace('Z', '+00:00') })).status).toBe(200);
    expect((await put({ updatedAt: 'yesterday' })).status).toBe(400);
  });

  it('a save that sends none replaces the session, as before', async () => {
    await put({ place: 'Theirs' });
    expect((await put({ place: 'Mine' })).status).toBe(200);
    expect(place()).toEqual(['Mine']);
  });
});
