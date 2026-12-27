import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A TWO-A-DAY MUST REACH THE WATCH AS TWO WORKOUTS (feedback c2fc7174).
 *
 * Before each session the push deletes what Garmin already holds for that plan and
 * day, so a re-push replaces instead of duplicating. Run per session, that cleanup
 * found the morning run this same push had just created, and deleted it: only the
 * evening reached the watch, and both rows said success. These tests drive the
 * real delivery against a fake Garmin account and a fake deliveries table.
 */

const garmin = vi.hoisted(() => ({ account: new Set<string>(), next: 1, deleted: [] as string[] }));

vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    async createWorkout() { const id = String(garmin.next++); garmin.account.add(id); return id; }
    async scheduleWorkout() {}
    async deleteWorkout(id: string) { garmin.deleted.push(id); garmin.account.delete(id); }
    async verifyWorkoutOnAccount(id: string) { if (!garmin.account.has(id)) throw new Error('not on account'); }
  },
}));
vi.mock('@/lib/garmin/converter', () => ({ convertToGarminWorkout: () => ({}) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn() }));

import { pushWeekToAthlete } from '@/lib/garmin/push-week';

// A send skips the days that have passed (lib/garmin/push-week.ts): these stand in the week they send.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-27T06:00:00Z') });

type Row = Record<string, unknown> & { id: string };

/** Just enough of supabase-js for push-week: select with eq/not/neq filters, insert, update. */
function fakeDb(rows: Row[]) {
  let n = 0;
  // The runner is in the club: a push asks that first (lib/watch/approved.ts).
  const athletes = { select: () => ({ in: async (_k: string, ids: string[]) => ({ data: ids.map((id) => ({ id, approved: true, status: 'active', role: 'runner' })), error: null }) }) };
  // No week of their own: whose day it is, is read before a send.
  const noWeeks: Record<string, unknown> = { select: () => noWeeks, eq: () => noWeeks, in: () => noWeeks, then: (ok: (v: unknown) => unknown) => ok({ data: [], error: null }) };
  const from = (table?: string) => {
    if (table === 'athletes') return athletes;
    if (table === 'weekly_plans' || table === 'feature_enablements') return noWeeks; // no switch is on
    const filters: Array<(r: Row) => boolean> = [];
    let pendingUpdate: Record<string, unknown> | null = null;
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return q; },
      not: (k: string) => { filters.push(r => r[k] != null); return q; },
      neq: (k: string, v: unknown) => { filters.push(r => r[k] !== v); return q; },
      in: (k: string, vs: unknown[]) => {
        for (const r of rows) if (vs.includes(r[k]) && pendingUpdate) Object.assign(r, pendingUpdate);
        return Promise.resolve({ error: null });
      },
      update: (u: Record<string, unknown>) => { pendingUpdate = u; return q; },
      insert: (r: Record<string, unknown>) => {
        const row = { ...r, id: `row-${++n}` } as Row;
        rows.push(row);
        return { select: () => ({ single: () => Promise.resolve({ data: { id: row.id }, error: null }) }) };
      },
      then: (ok: (v: { data: Row[] }) => unknown) => ok({ data: rows.filter(r => filters.every(f => f(r))) }),
    };
    return q;
  };
  return { from } as never;
}

const week = [
  { dayOfWeek: 1, workoutKey: 'day-1-part-1-single', steps: [{}] },
  { dayOfWeek: 2, workoutKey: 'day-2-part-1-morning', steps: [{}] },
  { dayOfWeek: 2, workoutKey: 'day-2-part-2-evening', steps: [{}] },
] as never[];

const push = (rows: Row[], cleanDayOnce: boolean) => pushWeekToAthlete({
  supabase: fakeDb(rows),
  athlete: { id: 'a1', name: 'A', garmin_auth: {} },
  plannedWorkouts: week,
  weekStartDate: '2026-09-27',
  planId: 'p1',
  paceTarget: false,
  notify: false,
  cleanDayOnce,
});

describe('a day with two workouts', () => {
  beforeEach(() => { garmin.account.clear(); garmin.next = 1; garmin.deleted = []; });

  it('keeps both on the watch', async () => {
    const res = await push([], true);
    expect(res.status).toBe('success');
    expect([...garmin.account].sort()).toEqual(['1', '2', '3']);
    expect(garmin.deleted).toEqual([]);
  });

  it('still replaces what an earlier push put there, both sessions of it', async () => {
    const rows: Row[] = [];
    await push(rows, true);
    await push(rows, true);
    expect([...garmin.account].sort()).toEqual(['4', '5', '6']);
    expect(garmin.deleted.sort()).toEqual(['1', '2', '3']);
  });

  it('without it too, the evening leaves the morning this same send has just put there', async () => {
    await push([], false);
    expect(garmin.deleted).toEqual([]);
    expect([...garmin.account].sort()).toEqual(['1', '2', '3']);
  });

  // Was super-user-only "until rollout": an athlete's own "put it on my watch" and
  // any other coach's send still lost the morning run of every two-a-day.
  it('is on for every sender, on both ways of sending', async () => {
    const { readFileSync } = await import('fs');
    // The athlete's own sends all go through lib/watch/own-send.ts; own-week.ts sends what staff just wrote for one day.
    for (const f of ['src/app/api/garmin/push-workouts/route.ts', 'src/lib/watch/own-week.ts', 'src/lib/watch/own-send.ts']) {
      expect(readFileSync(f, 'utf8')).toMatch(/cleanDayOnce: true\b/);
    }
  });

  // The academy senders and the plan builder were left on the owner-only switch, so a
  // trainee's two-a-day sent by any other coach still lost its morning run.
  it('is on for the academy senders and the plan builder too', async () => {
    const { readFileSync } = await import('fs');
    const senders = [
      'src/app/api/academy/day-plan/route.ts',
      'src/app/api/academy/pace-update/route.ts',
      'src/app/api/academy/copy-week/route.ts',
      'src/app/api/academy/dispatch/resend/route.ts',
      'src/app/api/academy/missed-week/route.ts',
      'src/lib/plan-builder/server.ts',
    ];
    for (const f of senders) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).toMatch(/cleanDayOnce: true/);
      expect(src, f).not.toMatch(/cleanDayOnce: caller\.isSuperUser/);
    }
  });
});

// A custom week moves a session after the club week already went out: the club week
// put Wednesday's tempo on Wednesday, the re-push puts it on Monday. Cleaning by the
// new day alone left the Wednesday copy on the watch beside the Monday one.
describe('a session moved to another day and sent again', () => {
  beforeEach(() => { garmin.account.clear(); garmin.next = 1; garmin.deleted = []; });

  const send = (rows: Row[], plannedWorkouts: unknown[]) => pushWeekToAthlete({
    supabase: fakeDb(rows), athlete: { id: 'a1', name: 'A', garmin_auth: {} },
    plannedWorkouts: plannedWorkouts as never[], weekStartDate: '2026-09-27', planId: 'p1',
    paceTarget: false, notify: false, cleanDayOnce: true,
  });

  it('takes the old copy off the watch, and leaves the other days alone', async () => {
    const rows: Row[] = [];
    await send(rows, [{ dayOfWeek: 1, workoutKey: 'day-1-part-1-single', steps: [{}] }, { dayOfWeek: 3, workoutKey: 'day-3-part-1-single', steps: [{}] }]);
    expect([...garmin.account].sort()).toEqual(['1', '2']); // Mon = 1, Wed = 2
    // Only the moved session is re-sent: Wednesday's tempo, now on Monday.
    await send(rows, [{ dayOfWeek: 1, workoutKey: 'day-3-part-1-single', steps: [{}] }]);
    expect(garmin.deleted).toContain('2');                  // the Wednesday copy
    expect(garmin.account.has('2')).toBe(false);
    expect(garmin.account.has('3')).toBe(true);             // the new Monday copy
  });
});
