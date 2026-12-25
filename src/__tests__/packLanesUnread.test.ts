import { beforeEach, describe, expect, it } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { loadAttendedLanes, loadPackLanes } from '@/lib/groups/pack-history';
import { PacksNotRead } from '@/lib/plans/pack-key';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

/** With the packs unread everybody came out in pack 2. "Not known" is an error for whoever asks; no pack is still pack 2. */

const DAY = '2026-12-15';
const DOWN = { code: '57014', message: 'canceling statement due to statement timeout' };
let down: (q: QueryLog) => boolean = () => false;
let mem: ReturnType<typeof createMemoryDb>;
const setup = (history = true) => {
  mem = createMemoryDb({
    schema: {
      athletes: ['id', 'group_id', 'status', 'is_test_account'],
      groups: ['id', 'name', 'coach_id', 'pace_profile'],
      pack_attendance: ['athlete_id', 'session_date', 'pack_id', 'status', 'source'],
      ...(history ? { athlete_pack_history: ['athlete_id', 'group_id', 'from_date', 'created_at'] } : {}),
    },
    fail: (q) => (down(q) ? DOWN : null),
  });
  for (const [id, goal] of [['g1', 'SUB 2:30'], ['g2', 'SUB 2:45'], ['g3', 'SUB 3:00']]) mem.tables.groups.push({ id, name: id, coach_id: COACH_ID, pace_profile: { marathonGoal: goal } });
  mem.tables.athletes.push({ id: 'fast', group_id: 'g1', status: 'active', is_test_account: false }, { id: 'none', group_id: null, status: 'active', is_test_account: false });
  mem.tables.pack_attendance.push({ athlete_id: 'fast', session_date: DAY, pack_id: 'g3', status: 'present', source: 'leader' });
};
const lanes = () => loadPackLanes(mem.client as never, ['fast', 'none']);

beforeEach(() => { down = () => false; setup(); });

describe('loadPackLanes', () => {
  it('everything read: the pack by its goal, and the middle one for a runner with none', async () => {
    const lane = await lanes();
    expect([lane('fast', DAY), lane('none', DAY)]).toEqual([1, 2]);
  });

  it.each([
    ['the runners', (q: QueryLog) => q.table === 'athletes' && !!q.columns?.includes('group_id')],
    ['the packs', (q: QueryLog) => q.table === 'groups'],
    ['who moved', (q: QueryLog) => q.table === 'athlete_pack_history'],
    ['which group is the review group', (q: QueryLog) => q.table === 'athletes' && !!q.columns?.includes('is_test_account')],
  ])('%s not read: an error, never pack 2', async (_what, which) => {
    down = which;
    await expect(lanes()).rejects.toBeInstanceOf(PacksNotRead);
  });

  it('no history table yet: everybody is in the pack they are in today', async () => {
    setup(false);
    expect((await lanes())('fast', DAY)).toBe(1);
  });
});

describe('loadAttendedLanes', () => {
  it('the packs not read: the mark is no evidence, never pack 2', async () => {
    expect((await loadAttendedLanes(mem.client as never, ['fast'], [DAY]))('fast', DAY)).toBe(3);
    down = (q) => q.table === 'groups';
    expect((await loadAttendedLanes(mem.client as never, ['fast'], [DAY]))('fast', DAY)).toBeNull();
  });
});
