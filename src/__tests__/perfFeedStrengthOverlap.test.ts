import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * R10 (EFFICIENCY.md, item 5's "same spirit" note) — GET /api/feed: the strength cards' reads (the
 * viewer's strength_training flag, then athlete_activities) need only the page's activity ids, so they
 * run beside loadFeedContext instead of after it. Measured as an event order with a loadFeedContext that
 * takes a while: both strength reads land before it finishes (they used to start after it), the read
 * counts stay 1 + 1, and the items are the ones strengthForFeed builds from the same page.
 */

const log: string[] = [];
let viewerHasFlag = true;

type Row = { id: string; occurred_at: string; author_athlete_id: string; type: string; payload: null; athlete_activities: { id: string; activity_type: string } | null };
let feedRows: Row[] = [];
const strengthCols: Record<string, { training_effect: { aerobic: number } | null; suffer_score: number | null; exercise_sets: unknown[] | null }> = {};

function builder(table: string) {
  const ops: unknown[][] = [];
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'is', 'or', 'lt', 'order', 'limit']) {
    b[m] = (...args: unknown[]) => { ops.push([m, ...args]); return b; };
  }
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
    if (table === 'feed_items') {
      const limit = ops.find((o) => o[0] === 'limit')?.[1] as number;
      return Promise.resolve({ data: feedRows.slice(0, limit), error: null }).then(res, rej);
    }
    if (table === 'athlete_activities') {
      log.push('athlete_activities');
      const ids = (ops.find((o) => o[0] === 'in')?.[2] ?? []) as string[];
      return Promise.resolve({ data: ids.filter((id) => strengthCols[id]).map((id) => ({ id, ...strengthCols[id] })), error: null }).then(res, rej);
    }
    return Promise.resolve({ data: [], error: null }).then(res, rej);
  };
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t) }) }));

const ME = '11111111-1111-4111-8111-111111111111';
const MATE = '33333333-3333-4333-8333-333333333333';
vi.mock('@/lib/auth-session', async (orig) => ({
  authError: (await orig<typeof import('@/lib/auth-session')>()).authError,
  requireSession: async () => ({ ok: true, user: { athleteId: ME, isStaff: false, name: 'me', athleteStatus: 'active' } }),
}));
vi.mock('@/lib/moderation/blocks', () => ({ blockedAuthorIds: async () => new Set<string>() }));
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/pending-athletes')>()),
  pendingAthleteIds: async () => new Set<string>(),
}));
vi.mock('@/lib/athletes/test-accounts', () => ({ testAccountIds: async () => new Set<string>() }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: null, hidden: new Set<string>() }) }));
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async (key: string) => { log.push(`flag:${key}`); return viewerHasFlag; },
}));
// The page's likes/comments/verdicts: a few round trips' worth of waiting.
vi.mock('@/lib/feed/context', () => ({
  loadFeedContext: async () => {
    log.push('ctx-start');
    await new Promise((r) => setTimeout(r, 30));
    log.push('ctx-end');
    return {};
  },
}));
// The projection, reduced to what the strength pass reads: the activity's id, type and HR.
const project = (row: Row) => ({
  id: row.id,
  activity: row.athlete_activities ? { id: row.athlete_activities.id, activityType: row.athlete_activities.activity_type, averageHr: 120 } : null,
});
vi.mock('@/lib/feed/project', () => ({ FEED_SELECT: '*', projectFeedItem: (row: Row) => project(row) }));

const { GET } = await import('@/app/api/feed/route');
const { strengthForFeed } = await import('@/lib/activities/strength-feed');

const row = (k: number, act: Row['athlete_activities']): Row => ({
  id: `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`,
  occurred_at: new Date(Date.UTC(2026, 11, 11, 12, 0) - k * 60_000).toISOString(),
  author_athlete_id: MATE,
  type: 'activity',
  payload: null,
  athlete_activities: act,
});

beforeEach(() => {
  log.length = 0;
  viewerHasFlag = true;
  feedRows = [
    row(0, { id: 'run1', activity_type: 'running' }),
    row(1, { id: 'gym1', activity_type: 'strength_training' }),
    row(2, null),
    row(3, { id: 'gym2', activity_type: 'strength_training' }),
  ];
  for (const k of Object.keys(strengthCols)) delete strengthCols[k];
  strengthCols.gym1 = { training_effect: { aerobic: 2.5 }, suffer_score: 30, exercise_sets: [{ exercise: 'squat', reps: 10, setType: 'ACTIVE' }] };
  strengthCols.gym2 = { training_effect: null, suffer_score: null, exercise_sets: [{ exercise: 'row', reps: 8, setType: 'ACTIVE' }, { exercise: 'row', reps: 8, setType: 'ACTIVE' }] };
});

const getItems = async () => {
  const res = await GET(new Request('http://x/api/feed?limit=10'));
  expect(res.status).toBe(200);
  return ((await res.json()) as { items: unknown[] }).items;
};
describe('feed: strength reads overlap loadFeedContext (R10)', () => {
  it('flag + athlete_activities both run before loadFeedContext finishes, once each', async () => {
    await getItems();
    const ctxEnd = log.indexOf('ctx-end');
    expect(log.indexOf('flag:strength_training')).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('flag:strength_training')).toBeLessThan(ctxEnd);
    expect(log.indexOf('athlete_activities')).toBeLessThan(ctxEnd);
    expect(log.filter((e) => e === 'athlete_activities')).toHaveLength(1);
    expect(log.filter((e) => e.startsWith('flag:'))).toHaveLength(1);
  });

  /** strengthForFeed is the old post-pass (the single-item route still uses it). */
  it('the items equal strengthForFeed over the same projected page (flag on)', async () => {
    const items = await getItems();
    log.length = 0;
    const db = { from: (t: string) => builder(t) } as unknown as Parameters<typeof strengthForFeed>[0];
    const want = await strengthForFeed(db, feedRows.map(project) as never, ME);
    expect(items).toEqual(JSON.parse(JSON.stringify(want)));
    expect(items).toHaveLength(4);
    expect((items[1] as { activity: { strength: unknown } }).activity.strength).toMatchObject({ exercises: 1, sets: 1, aerobicTe: 2.5, relativeEffort: 30 });
  });

  it('the items equal strengthForFeed over the same page (flag off: strength cards dropped, no activities read)', async () => {
    viewerHasFlag = false;
    const items = await getItems();
    expect(log).not.toContain('athlete_activities');
    const db = { from: (t: string) => builder(t) } as unknown as Parameters<typeof strengthForFeed>[0];
    const want = await strengthForFeed(db, feedRows.map(project) as never, ME);
    expect(items).toEqual(JSON.parse(JSON.stringify(want)));
    expect((items as Array<{ id: string }>).map((i) => i.id)).toEqual([feedRows[0].id, feedRows[2].id]);
  });

  it('a page with no strength cards reads neither the flag nor athlete_activities', async () => {
    feedRows = [row(0, { id: 'run1', activity_type: 'running' }), row(1, null)];
    const items = await getItems();
    expect(log.filter((e) => e !== 'ctx-start' && e !== 'ctx-end')).toEqual([]);
    expect(items).toEqual(feedRows.map(project));
  });
});
