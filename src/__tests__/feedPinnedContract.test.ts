import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

/**
 * iOS contract (round 16, native ניהול › הודעות ועדכונים): GET /api/feed/pinned — the club posts pinned on
 * top of the feed, each a FeedItem plus `pinnedUntil`. The real handler, projection (`projectFeedItem`) and
 * feed context run against a fake Supabase client (the same builder as feedContract.test.ts). Faked: the
 * session, the DB, and the plan-verdict / quality-name readers that have their own suites.
 */

type Q = { table: string; ops: unknown[][] };
const log: Q[] = [];
let answer: (q: Q) => { data: unknown; error: unknown } = () => ({ data: null, error: null });
function builder(table: string) {
  const q: Q = { table, ops: [] };
  log.push(q);
  const b: any = {};
  for (const m of ['select', 'eq', 'in', 'is', 'or', 'lt', 'gt', 'gte', 'lte', 'order', 'limit']) {
    b[m] = (...args: unknown[]) => { q.ops.push([m, ...args]); return b; };
  }
  b.maybeSingle = async () => answer(q);
  b.single = async () => answer(q);
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(answer(q)).then(res, rej);
  return b;
}
const db = { from: (t: string) => builder(t) };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));

const ME = '11111111-1111-4111-8111-111111111111';
let session: unknown = { ok: true, user: { athleteId: ME, isStaff: true, name: 'המאמן', athleteStatus: 'active' } };
vi.mock('@/lib/auth-session', async (orig) => {
  const real = await orig<typeof import('@/lib/auth-session')>();
  return { authError: real.authError, requireSession: async () => session };
});
vi.mock('@/lib/feed/plan-verdicts', () => ({ loadFeedPlanVerdicts: async () => new Map() }));
vi.mock('@/lib/activities/quality-name', () => ({ qualityNames: async () => new Map(), qualityNamesForPage: async () => new Map() }));

const UNTIL = '2026-12-01T16:00:00+00:00';
const CLUB_POST = {
  id: 'fi-club', type: 'post', author_athlete_id: null, body: 'מחר אין אימון בפארק — נפגשים בנמל ב־05:30',
  media: [{ path: 'p/1.jpg', url: 'https://cdn.example/p/1.jpg', w: 1080, h: 720 }], payload: null,
  occurred_at: '2026-11-30T10:00:00+00:00', like_count: 4, comment_count: 1, athletes: null, athlete_activities: null,
  pinned_until: UNTIL,
};
let rows: unknown[] = [];

beforeEach(() => {
  log.length = 0;
  rows = [CLUB_POST];
  session = { ok: true, user: { athleteId: ME, isStaff: true, name: 'המאמן', athleteStatus: 'active' } };
  answer = (q) => {
    if (q.table === 'feed_items') return { data: rows, error: null };
    if (q.table === 'feed_likes' || q.table === 'feed_comments' || q.table === 'athletes') return { data: [], error: null };
    return { data: null, error: null };
  };
});

const get = async () => {
  const { GET } = await import('@/app/api/feed/pinned/route');
  return GET(new Request('http://x/api/feed/pinned', { headers: { authorization: 'Bearer t' } }));
};

describe('GET /api/feed/pinned fits the iOS contract', () => {
  it('a pinned club post → { items: [FeedItem & { pinnedUntil }] }', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expectIosContract('feed.pinned', body);
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({ id: 'fi-club', pinnedUntil: UNTIL });
  });

  it('nothing pinned → { items: [] }', async () => {
    rows = [];
    const body = await (await get()).json();
    expect(body).toEqual({ items: [] });
    expectIosContract('feed.pinned', body);
  });

  it('reads club posts only, still ahead (author null, pinned_until > now)', async () => {
    await get();
    const q = log.find((x) => x.table === 'feed_items')!;
    expect(q.ops).toContainEqual(['is', 'author_athlete_id', null]);
    expect(q.ops.some((o) => o[0] === 'gt' && o[1] === 'pinned_until')).toBe(true);
  });
});
