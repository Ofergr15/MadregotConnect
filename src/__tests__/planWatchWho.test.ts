// Whom the coach's "who received" names: the club's active runners. Not somebody who left, and under
// "no watch" nobody who waits for approval or has no club week. Synthetic people, in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));

const { planWatchStatus } = await import('@/lib/plans/watch-status');

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); });
afterEach(() => vi.useRealTimers());

describe('who received the week', () => {
  it('who left the club, or has no row any more, is not in the list or its count', async () => {
    const id = w.plan(null, [4], 'מועדון');
    w.delivery(w.runner('here'), id, 4);
    w.delivery(w.runner('left', { status: 'removed' }), id, 4);
    w.delivery('deleted', id, 4);
    expect((await planWatchStatus(id, WEEK)).runners.map((r) => r.athleteId)).toEqual(['here']);
  });

  it('who failed: not a youth nor an academy-only trainee, whom the club week is not for', async () => {
    const id = w.plan(null, [4], 'מועדון');
    const failed = { status: 'failed', garmin_workout_id: null, error_message: '429' };
    w.delivery(w.runner('club'), id, 0, failed);
    w.delivery(w.runner('both', { is_academy: true }), id, 0, failed);
    w.delivery(w.runner('youth', { is_youth: true }), id, 0, failed);
    w.delivery(w.runner('academy', { is_academy: true, group_id: null }), id, 0, failed);
    w.delivery(w.runner('has', { is_youth: true }), id, 4);
    expect((await planWatchStatus(id, WEEK)).runners.map((r) => r.athleteId)).toEqual(['both', 'club', 'has']);
    // Their own week is theirs.
    const own = w.plan('academy', [4], 'אישי');
    w.delivery('academy', own, 0, failed);
    expect((await planWatchStatus(own, WEEK)).runners.map((r) => [r.athleteId, r.state])).toEqual([['academy', 'failed']]);
  });

  it('"no watch" names club runners only', async () => {
    const id = w.plan(null, [4], 'מועדון');
    const none = { garmin_auth: null };
    w.runner('club', none);
    w.runner('both', { ...none, is_academy: true });
    w.runner('academy', { ...none, is_academy: true, group_id: null });
    w.runner('waits', { ...none, approved: false });
    w.runner('youth', { ...none, is_youth: true });
    expect((await planWatchStatus(id, WEEK)).noWatch.map((r) => r.athleteId)).toEqual(['both', 'club']);
  });
});
