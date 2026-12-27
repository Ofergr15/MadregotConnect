import { AsyncLocalStorage } from 'node:async_hooks';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Reads that were made twice, or one behind another, for one answer; and a Garmin outage that was two events. */
vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= require('node:async_hooks').AsyncLocalStorage;
});

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  log: [] as string[],
  writes: 0,
  saved: [] as Array<{ value?: string }>,
  exchange: (async () => { throw Object.assign(new Error('x'), { response: { status: 503 } }); }) as () => Promise<unknown>,
  captured: [] as string[],
}));

vi.mock('@sentry/nextjs', () => ({
  captureMessage: (m: string) => { h.captured.push(`message: ${m}`); },
  captureException: (e: Error) => { h.captured.push(`exception: ${e.message}`); },
  flush: async () => true,
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      let rows: Row[] = h.tables[table] ?? [];
      let key = table;
      let single = false;
      const q: Record<string, unknown> = {};
      for (const m of ['or', 'is', 'gte', 'lte', 'lt', 'not', 'like', 'order', 'limit', 'range', 'returns', 'neq', 'gt']) q[m] = () => q;
      q.select = () => q;
      q.eq = (c: string, v: unknown) => { key += `.${c}`; rows = rows.filter((r) => r[c] === v); return q; };
      q.in = (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return q; };
      q.maybeSingle = () => { single = true; return q; };
      q.upsert = (row: { value?: string }) => { h.writes++; h.saved.push(row); return q; };
      q.delete = () => q;
      q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => {
        h.log.push(`start ${key}`);
        return new Promise((r) => setTimeout(r, 3))
          .then(() => { h.log.push(`end ${key}`); return { data: single ? rows[0] ?? null : rows, error: null, count: rows.length }; })
          .then(ok, no);
      };
      return q;
    },
  }),
}));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => ({ ok: true, user: { athleteId: 'me', isStaff: false, isSuperUser: false, role: 'runner', groupId: null } }),
}));
vi.mock('@/lib/auth/garmin-connect-gate', () => ({
  requireAthleteOrPending: async () => ({ ok: true, user: { athleteId: 'me' } }),
  requireAthleteOrPendingError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/garmin/auth-mfa', () => ({ exchangeTicketForTokens: () => h.exchange() }));
vi.mock('@/lib/data-sources/after-connect', () => ({ afterGarminConnect: async () => ({ watchResent: 0 }) }));
vi.mock('@/lib/records/club-record-card-server', () => ({ postClubRecordCards: async () => {} }));

import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external';
import { createServerClient } from '@/lib/supabase/server';
import { clearYouthCache } from '@/lib/youth/world';
import { getClubRecords, isStale, markClubRecordsStale } from '@/lib/prs/club-records-store';
import { installCapture5xx } from '@/lib/sentry/capture-5xx';
import { GET as feed } from '@/app/api/feed/route';
import { POST as ticket } from '@/app/api/me/data-sources/garmin/ticket/route';

const started = (key: string) => h.log.filter((l) => l === `start ${key}`).length;
const card = (id: string, author: string, at: string): Row => ({
  id, type: 'post', author_athlete_id: author, body: id, media: null, payload: null, occurred_at: at, visibility: 'club',
  like_count: 0, comment_count: 0, athletes: { id: author, name: author, avatar_url: null, role: 'runner', extra_roles: null, groups: null }, athlete_activities: null,
});

beforeEach(() => {
  h.log = []; h.writes = 0; h.saved = []; h.captured = []; h.tables = {};
  clearYouthCache();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('GET /api/feed', () => {
  it('asks who is pending and who is blocked once, beside the test accounts; hides the same people', async () => {
    h.tables = {
      athletes: [
        { id: 'me', approved: true }, { id: 'friend', approved: true }, { id: 'waiting', approved: false },
        { id: 'tester', approved: true, is_test_account: true }, { id: 'young', approved: true, is_youth: true }, { id: 'foe', approved: true },
      ],
      athlete_blocks: [{ blocker_athlete_id: 'me', blocked_athlete_id: 'foe' }],
      feed_items: ['friend', 'waiting', 'tester', 'young', 'foe', 'me'].map((a, i) => card(`p-${a}`, a, `2026-12-20T0${9 - i}:00:00Z`)),
    };
    const res = await feed(new Request('http://x/api/feed'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<{ id: string }> };
    expect(body.items.map((i) => i.id)).toEqual(['p-friend', 'p-me']);
    expect(started('athletes.approved')).toBe(1);
    expect(started('athlete_blocks.blocker_athlete_id')).toBe(1);
    expect(h.log.indexOf('start athletes.is_youth')).toBeLessThan(h.log.indexOf('end athletes.is_test_account'));
  });

  it('a member who is still waiting sees their own card', async () => {
    h.tables = {
      athletes: [{ id: 'me', approved: false }, { id: 'waiting', approved: false }],
      feed_items: [card('p-me', 'me', '2026-12-20T09:00:00Z'), card('p-waiting', 'waiting', '2026-12-20T08:00:00Z')],
    };
    const body = (await (await feed(new Request('http://x/api/feed'))).json()) as { items: Array<{ id: string }> };
    expect(body.items.map((i) => i.id)).toEqual(['p-me']);
  });
});

describe('the club records table', () => {
  const db = () => createServerClient();
  const roster = 'athletes.coach_id.status';

  it('many asking at once for a stale table: one walk of the history, one write, one answer', async () => {
    const all = await Promise.all([1, 2, 3, 4].map(() => getClubRecords(db())));
    expect(started(roster)).toBe(1);
    expect(h.writes).toBe(1);
    expect(new Set(all.map((a) => JSON.stringify(a.snapshot))).size).toBe(1);
    // It is not kept: the next one asks again.
    await getClubRecords(db());
    expect(started(roster)).toBe(2);
  });

  it('a refresh asked for by hand, and a read after a run was taken out, never get an older walk', async () => {
    await Promise.all([getClubRecords(db()), getClubRecords(db(), { refresh: true })]);
    expect(started(roster)).toBe(2);
    h.log = [];
    h.tables.app_settings = [{ key: 'club_records', value: JSON.stringify({ computedAt: new Date(0).toISOString(), buckets: [], athleteCount: 0 }) }];
    const older = getClubRecords(db());
    await new Promise((r) => setTimeout(r, 4)); // it has read the stored table and begun
    await markClubRecordsStale(db());
    await Promise.all([older, getClubRecords(db())]);
    expect(started(roster)).toBe(2);
  });

  it('each change dates the table back to its own moment, so another server cannot take it for the one before', async () => {
    h.tables.app_settings = [{ key: 'club_records', value: JSON.stringify({ computedAt: new Date().toISOString(), buckets: [], athleteCount: 0 }) }];
    await markClubRecordsStale(db());
    await markClubRecordsStale(db());
    const stamps = h.saved.map((r) => (JSON.parse(r.value ?? '{}') as { computedAt: string }).computedAt);
    expect(stamps).toHaveLength(2);
    expect(stamps[0]).not.toBe(stamps[1]);
    for (const computedAt of stamps) expect(isStale({ computedAt, buckets: [], athleteCount: 0 })).toBe(true);
  });
});

describe('POST garmin/ticket when Garmin does not answer', () => {
  it('502 as before, one event for the member, and no second one for the 502', async () => {
    const undo = installCapture5xx();
    try {
      const res = await (workAsyncStorage as unknown as AsyncLocalStorage<unknown>).run({ route: '/api/me/data-sources/garmin/ticket' }, () =>
        ticket(new Request('http://x/t', { method: 'POST', body: JSON.stringify({ ticket: 'ST-12345678-secretticket' }) })));
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: 'garmin_unreachable', code: 'garmin_unreachable' });
      expect(h.captured).toEqual(['message: Garmin auth oauth_preauthorized 503']);
    } finally { undo(); }
  });
});
