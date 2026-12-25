// R122-02: a coach's week that waits for Garmin does not go to somebody who left the academy meanwhile. A youth's own
// week goes as before, and when it could not be read who is a youth the line waits: not sent, not closed.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NOW, WEEK, watchWorld } from './helpers/watch-world';
import { failingReads } from './helpers/failing-reads';

let w: ReturnType<typeof watchWorld>;
const h = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { athlete: { id: string } }) => { h.sent.push(o.athlete.id); return { status: 'success' }; } }));

const { retryPush, runScheduledPlanPublishes } = await import('@/lib/plan-builder/server');
const { clearYouthCache } = await import('@/lib/youth/world');
const ago = new Date(NOW.getTime() - 60_000).toISOString();
const line = () => w.tables.plan_push_status[0];
const waiting = (o: Record<string, unknown>) => {
  w.runner('a', o);
  const plan_id = w.plan('a', [4], 'אישי');
  w.tables.weekly_plan_versions.push({ id: 'v', plan_id, state: 'published', week_start: WEEK, athlete_id: 'a', version: 1, body: { workouts: [w.workout(4, 'אישי')] }, created_at: ago, published_at: ago, source: null });
  w.tables.plan_push_status.push({ athlete_id: 'a', version_id: 'v', state: 'backoff', error_code: 'garmin_down', error: null, attempts: 1, retry_at: ago, updated_at: ago });
};
const tick = (db: unknown = w.client) => runScheduledPlanPublishes(db as never, NOW);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
  w = watchWorld(); h.sent = []; clearYouthCache();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('still in the academy: it goes', async () => {
  waiting({ is_academy: true });
  await tick();
  expect([h.sent, line().state]).toEqual([['a'], 'sent']);
});

it('left the academy: not sent by the clock or by the coach, and the line stops waiting', async () => {
  waiting({ is_academy: false });
  await retryPush(w.client as never, 'v', ['a']);
  expect(h.sent).toEqual([]);
  await tick();
  expect([h.sent, line().state, line().retry_at]).toEqual([[], 'skipped', null]);
});

it('a youth who is not in the academy: it goes as before', async () => {
  waiting({ is_academy: false, is_youth: true });
  await tick();
  expect([h.sent, line().state]).toEqual([['a'], 'sent']);
});

it('the runner, or who is a youth, was not read: it waits as it is, and goes once it is read', async () => {
  waiting({ is_academy: false, is_youth: true });
  const before = { ...line() };
  for (const column of ['id', 'is_youth']) {
    await tick(failingReads(w.client as never, (t, calls) => t === 'athletes' && calls.some(([m, a]) => m === 'eq' && a[0] === column)));
    expect([column, h.sent, line()]).toEqual([column, [], before]);
  }
  await tick();
  expect(h.sent).toEqual(['a']);
});
