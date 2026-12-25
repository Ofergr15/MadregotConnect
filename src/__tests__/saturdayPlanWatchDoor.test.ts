// The real watch send records its runner as told of the week (lib/plan-builder/week-told.ts), and is
// silent for a coming week they were told of already. Switch saturday_plan_push; off = as before.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => ({})), notifyAthletes: vi.fn(async () => []) }));
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { notifyAthlete } = await import('@/lib/push');
const { claimTold } = await import('@/lib/plan-builder/week-told');

const NEXT = '2026-12-27';
const send = () => pushWeekToAthlete({ supabase: w.client, athlete: w.tables.athletes[0], plannedWorkouts: [w.workout(2, 'טמפו')], weekStartDate: NEXT, planId: 'p' } as never);
const flag = () => w.tables.feature_enablements.push({ feature: 'saturday_plan_push', scope_type: 'club', scope_id: '*', enabled: true });

describe('the watch push is one of the doors that tell', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T09:00:00Z') }); vi.mocked(notifyAthlete).mockClear(); w = watchWorld(); w.runner('r'); });
  it('sends its message and records the runner, so no other door tells them', async () => {
    flag();
    expect((await send()).status).toBe('success');
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(await claimTold(w.client, NEXT, 'club', ['r'], 'saturday')).toEqual([]);
  });
  it('told already: the workout is on the watch, and nothing more is said', async () => {
    flag();
    await claimTold(w.client, NEXT, 'club', ['r'], 'publish');
    expect((await send()).status).toBe('success');
    expect(onAccount()).toEqual(['2026-12-29 טמפו']);
    expect(notifyAthlete).not.toHaveBeenCalled();
  });
  it('switch off: its message as before, nothing recorded', async () => {
    await send();
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(w.tables.scheduled_notifications).toEqual([]);
  });
});
