// C-12: Garmin takes a workout and refuses its date: the id is on record, and the next send takes off that one alone.
// C-07: a failed send is recorded on the day that failed, not on the week's Sunday.
// The real sender on a Garmin that lives in memory. Synthetic people only. Today is Wednesday (watch-world NOW).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';
import { buildDispatchReport } from '@/lib/academy/dispatch';

let w: ReturnType<typeof watchWorld>;
let refuse: string | null = null;
let refuseDelete = false;
/** Every workout id Garmin was asked to delete. */
const deleted: string[] = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class extends FakeGarminClient {
    async scheduleWorkout(id: string, date: string) { if (refuse) throw new Error(refuse); return super.scheduleWorkout(id, date); }
    async deleteWorkout(id: string) { deleted.push(id); if (refuseDelete) throw new Error('500'); return super.deleteWorkout(id); }
  },
}));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');

const rows = () => w.tables.workout_deliveries;
const notes = () => rows().filter((r) => r.status === 'failed' && !r.garmin_workout_id).map((r) => r.workout_date);
const send = (planId: string | null, days: number[], o: Record<string, unknown> = {}) => pushWeekToAthlete({
  supabase: w.client as never, athlete: w.tables.athletes[0] as never, plannedWorkouts: days.map((d) => w.workout(d, 'אימון')) as never,
  weekStartDate: WEEK, planId, paceTarget: false, notify: false, cleanDayOnce: true, ...o,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  w = watchWorld(); w.runner('a', { is_academy: true });
  refuse = null; refuseDelete = false; deleted.length = 0;
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a workout Garmin created and gave no date', () => {
  it('is on record right away, as failed, and the next send takes that one off and nothing else', async () => {
    const id = w.plan('a', [3], 'אישי');
    garmin.account.set('theirs', { date: dateOf(3), name: 'של הרץ', target: null });
    refuse = '400 bad date';
    expect(await send(id, [3])).toMatchObject({ status: 'failed', error: '400 bad date' });
    expect(rows().filter((r) => r.garmin_workout_id)).toMatchObject([{ garmin_workout_id: 'w1', workout_date: dateOf(3), status: 'failed', error_message: '400 bad date' }]);
    expect(deleted).toEqual([]);

    refuse = null;
    expect(await send(id, [3])).toMatchObject({ status: 'success' });
    expect(deleted).toEqual(['w1']);
    expect(onAccount()).toEqual([`${dateOf(3)} אימון`, `${dateOf(3)} של הרץ`]);
    expect(rows()).toMatchObject([{ garmin_workout_id: 'w2', status: 'success' }]);
  });

  it('a one-day session: recorded under its own key', async () => {
    refuse = '400 bad date';
    await send(null, [3], { deliveryKey: `day:${dateOf(3)}` });
    expect(rows()).toMatchObject([{ plan_id: null, garmin_workout_id: 'w1', workout_key: `day:${dateOf(3)}`, status: 'failed' }]);
  });

  it('the sessions that did get their date stay as they were recorded', async () => {
    const id = w.plan('a', [3, 4], 'אישי');
    const put = FakeGarminClient.prototype.scheduleWorkout;
    vi.spyOn(FakeGarminClient.prototype, 'scheduleWorkout').mockImplementation(async function (this: FakeGarminClient, wid: string, date: string) {
      if (date === dateOf(4)) throw new Error('400 bad date');
      return put.call(this, wid, date);
    });
    await send(id, [3, 4]);
    expect(rows().filter((r) => r.garmin_workout_id).map((r) => [r.workout_date, r.status])).toEqual([[dateOf(3), 'pending'], [dateOf(4), 'failed']]);
    expect(notes()).toEqual([dateOf(4)]);
  });

  it('a send that puts its old state back leaves no record of what it took off', async () => {
    const id = w.plan('a', [3], 'אישי');
    refuse = '400 bad date';
    await send(id, [3], { keepUntilSent: true });
    expect(deleted).toEqual(['w1']);
    expect(rows().filter((r) => r.garmin_workout_id)).toEqual([]);
  });

  describe('and no record of it either', () => {
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const from = w.client.from.bind(w.client);
      w.client.from = ((t: string) => {
        const q = from(t);
        if (t !== 'workout_deliveries') return q;
        const insert = q.insert.bind(q);
        q.insert = ((r: { garmin_workout_id?: string }) => (r.garmin_workout_id
          ? { select: () => ({ single: async () => ({ data: null, error: { message: 'down' } }) }) } : insert(r))) as never;
        return q;
      }) as never;
    });

    it.each([{}, { keepUntilSent: true }])('Garmin is asked once to delete that id, and nothing else (%o)', async (o) => {
      const id = w.plan('a', [3], 'אישי');
      garmin.account.set('theirs', { date: dateOf(3), name: 'של הרץ', target: null });
      expect(await send(id, [3], o)).toMatchObject({ status: 'failed', error: expect.stringContaining('could not record') });
      expect(deleted).toEqual(['w1']);
      expect([...garmin.account.keys()]).toEqual(['theirs']);
      expect(notes()).toEqual([dateOf(3)]);
    });

    it('that delete fails too: logged, the first failure is the one told, and the workout has no date', async () => {
      const id = w.plan('a', [3], 'אישי');
      refuseDelete = true;
      expect(await send(id, [3])).toMatchObject({ status: 'failed', error: expect.stringContaining('could not record') });
      expect(deleted).toEqual(['w1']);
      expect(console.error).toHaveBeenCalled();
      expect([...garmin.account.values()].map((x) => x.date)).toEqual(['']);
    });
  });
});

describe('the day a failure is recorded on', () => {
  it("a failed Wednesday is Wednesday's, and the status report shows it though Sunday arrived", async () => {
    const id = w.plan('a', [0, 3], 'אישי');
    w.delivery('a', id, 0);
    garmin.fail = 'Garmin said no';
    await send(id, [3]);
    expect(notes()).toEqual([dateOf(3)]);
    const report = buildDispatchReport({
      athletes: [{ id: 'a', name: 'a', connection: 'ok' }] as never, deliveries: rows() as never, activityDays: new Set([`a:${dateOf(0)}`]), today: dateOf(3),
    });
    expect(report.needsAttention).toMatchObject([{ date: dateOf(3), state: 'send_failed', detail: 'Garmin said no' }]);
  });

  it('a whole week that stopped before its first session: the first day still ahead', async () => {
    const id = w.plan('a', [0, 4, 5], 'אישי');
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => { if (t === 'weekly_plans') throw new Error('down'); return from(t); }) as never;
    await send(id, [0, 4, 5]);
    expect(notes()).toEqual([dateOf(4)]);
  });

  it("the day going through clears its note, and one an older version left on Sunday; another day's stays", async () => {
    const id = w.plan('a', [3, 4], 'אישי');
    const note = (d: number) => rows().push({ id: `n${d}`, athlete_id: 'a', plan_id: id, workout_date: dateOf(d), workout_data: {}, status: 'failed', garmin_workout_id: null, error_message: 'x', created_at: '2026-12-22T00:00:00Z' });
    [0, 3, 4].forEach(note);
    await send(id, [3]);
    expect(notes()).toEqual([dateOf(4)]);
    await send(id, [4]);
    expect(notes()).toEqual([]);
  });

  it('a failed session that was moved to another day: its note goes with it', async () => {
    const id = w.plan('a', [5], 'אישי');
    rows().push({ id: 'n', athlete_id: 'a', plan_id: id, workout_date: dateOf(4), workout_data: {}, status: 'failed', garmin_workout_id: null, error_message: 'x', created_at: '2026-12-22T00:00:00Z' });
    await send(id, [5]);
    expect(notes()).toEqual([]);
  });
});
