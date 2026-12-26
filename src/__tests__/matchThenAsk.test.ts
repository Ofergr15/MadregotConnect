// After a sync: the new run is matched to the plan, and "how was it" is asked. Which comes first, in both syncs. Nothing is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MATCH_FIRST_MS } from '@/lib/plans/match-then-ask';

const NOW = Date.parse('2026-12-25T10:00:00Z');
const h = vi.hoisted(() => ({ order: [] as string[], on: true as boolean | 'fails', match: 'ok' as 'ok' | 'throws' | 'hangs', daysAgo: 0, asked: [] as unknown[] }));

vi.mock('@/lib/features/server', async (o) => ({ ...(await o<object>()), isFeatureEnabled: async (f: string) => {
  if (f !== 'question_after_match') return false;
  if (h.on === 'fails') throw new Error('db');
  return h.on;
} }));
vi.mock('@/lib/plans/match-athlete-activities', () => ({ matchAthleteActivities: async () => {
  h.order.push('match');
  if (h.match === 'throws') throw new Error('match is down');
  if (h.match === 'hangs') await new Promise(() => {});
  h.order.push('matched');
  return { matched: 3, plans: 1 };
} }));
vi.mock('@/lib/post-workout', () => ({ notifyMainWorkoutFeedback: async (q: unknown) => { h.order.push('ask'); h.asked.push(q); } }));

const start = () => new Date(NOW - h.daysAgo * 86_400_000 - 2 * 3_600_000).toISOString().slice(0, 19);
vi.mock('@/lib/garmin/client', () => ({ GarminClient: class {
  async getActivities() { return [{ activityId: 1, activityName: 'run', activityType: 'running', distance: 10_000, duration: 3000, startTimeLocal: start().replace('T', ' ') }]; }
  async getActivityFull() { return null; }
  async getActivityTrace() { return { gpsPoints: [], stream: { sampleCount: 1, series: { t: [0], d: [0] } } }; }
} }));
vi.mock('@/lib/garmin/stream-store', () => ({ saveActivityStream: async () => true }));
vi.mock('@/lib/activity-dedup', async (o) => ({ ...(await o<object>()), findCrossSourceDuplicate: async () => null }));
vi.mock('@/lib/encryption', () => ({ decrypt: () => ({ access_token: 't', refresh_token: 'r', expires_at: 9e9 }) }));
vi.mock('@/lib/strava/client', () => ({ StravaClient: class {
  async getAllActivities() { return [{ id: 1, type: 'Run', name: 'run', start_date_local: `${start()}Z`, distance: 10_000, moving_time: 3000, elapsed_time: 3000, map: {} }]; }
} }));
vi.mock('@/lib/strava/enrich', () => ({ enrichStravaActivity: async () => undefined, getValidStravaToken: async () => 'token', isMissingColumnError: () => false, needsStravaEnrich: () => false }));
vi.mock('@/lib/activities/strength-sync', () => ({ syncStravaStrength: async () => 0, syncGarminStrength: async () => null }));
vi.mock('@/lib/badges/award-engine', () => ({ checkAndAwardBadges: async () => { h.order.push('badges'); } }));
vi.mock('@/lib/prs/new-record-alert', () => ({ notifyNewRecords: async () => undefined }));
vi.mock('@/lib/challenges/engine', () => ({ checkAndAwardChallenges: async () => undefined }));
vi.mock('@/lib/push', () => ({ notifyTeammatesOfActivity: async () => 0, notifyAthlete: async () => undefined }));
vi.mock('@/lib/shoes', () => ({ checkShoeAlert: async () => undefined }));
vi.mock('@/lib/youth/no-gps-store', async (o) => ({ ...(await o<object>()), youthGpsStoreGuard: async () => () => false }));
vi.mock('@/lib/providers/health', async (o) => ({ ...(await o<object>()), markProviderSynced: async () => undefined, markProviderAuthFailed: async () => undefined }));
vi.mock('@/lib/providers/profile', () => ({ fillMissingProfileFields: async () => [], garminProfileFields: async () => ({}), stravaProfileFields: async () => ({}) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: async () => ({ denied: null }), resolveVerifiedCaller: async () => ({ user: null, denied: null }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (table: string) => {
  const q: Record<string, unknown> = {};
  let write: Array<Record<string, unknown>> | null = null;
  for (const m of ['select', 'eq', 'or', 'not', 'neq', 'order', 'in', 'is', 'gte', 'lte', 'limit', 'range', 'update', 'returns']) q[m] = () => q;
  q.maybeSingle = async () => ({ data: write ? { id: 'row' } : null, error: null });
  q.upsert = (rows: Record<string, unknown> | Array<Record<string, unknown>>) => { write = [rows].flat(); return q; };
  q.then = (res: (v: unknown) => unknown) => {
    const data = table === 'athletes' ? [{ id: 'ath', name: 'A', garmin_auth: { email: 'x' }, strava_auth: 'enc', data_source: 'strava', active_shoe_id: null }]
      : table === 'athlete_activities' && write ? write.map((r) => ({ id: 'row', garmin_activity_id: r.garmin_activity_id })) : [];
    return Promise.resolve({ data, error: null }).then(res);
  };
  return q;
} }) }));

const { runSyncRequest } = await import('@/app/api/garmin/sync-activities/route');
const { runStravaSyncRequest } = await import('@/app/api/strava/sync-activities/route');

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  Object.assign(h, { order: [], on: true, match: 'ok', daysAgo: 0, asked: [] });
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe.each([['Garmin', runSyncRequest], ['Strava', runStravaSyncRequest]])('%s sync', (name, route) => {
  const sync = async (body: object = {}) => {
    const r = await route(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: 'ath', ...body }) }));
    return { status: r.status, result: (await r.json()).results[0] };
  };

  it.each([[true, ['match', 'matched', 'ask', 'badges']], [false, ['ask', 'match', 'matched', 'badges']], ['fails', ['ask', 'match', 'matched', 'badges']]] as const)('the switch %s: one match, one question, in this order', async (on, order) => {
    h.on = on;
    const { result } = await sync();
    expect(h.order).toEqual(order);
    expect(h.asked).toEqual([{ athleteId: 'ath', dateStr: '2026-12-25' }]);
    expect(result).toMatchObject({ synced: 1, ...(name === 'Strava' ? { planMatches: 3 } : {}) });
  });

  it.each([true, false])('the match fails (switch %s): asked once, not matched again, and the sync ends well', async (on) => {
    Object.assign(h, { on, match: 'throws' });
    expect(await sync()).toMatchObject({ status: 200, result: { synced: 1 } });
    expect([...h.order].sort()).toEqual(['ask', 'badges', 'match']);
  });

  it('the match does not end: asked when the limit is over, and the sync goes on without a second match', async () => {
    h.match = 'hangs';
    const done = sync();
    await vi.advanceTimersByTimeAsync(MATCH_FIRST_MS - 100);
    expect(h.order).toEqual(['match']);
    await vi.advanceTimersByTimeAsync(200);
    expect((await done).result).toMatchObject({ synced: 1 });
    expect(h.order).toEqual(['match', 'ask', 'badges']);
  });

  it.each([['a run of some days ago', 3, {}], ['a sync that sends nothing', 0, { suppressPush: true }]])('%s: matched, and nobody is asked', async (_n, daysAgo, body) => {
    h.daysAgo = daysAgo;
    expect((await sync(body)).result).toMatchObject({ synced: 1 });
    expect(h.asked).toEqual([]);
    expect(h.order.slice(0, 2)).toEqual(['match', 'matched']);
  });
});
