import { beforeEach, describe, expect, it, vi } from 'vitest';
import { failingReads } from './helpers/failing-reads';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/** R119-11: the volume screen and the coach's runner lists when a read failed: an error, not an empty club or empty lists. */

let db: ReturnType<typeof createMemoryDb>;
let fails = '';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client as never, (table) => table === fails) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaff: async () => null, requireStaffCaller: async () => ({ denied: null, caller: {} }) }));
vi.mock('@/lib/athletes/weekly-volume', () => ({
  fetchWeeklyVolume: async (_db: unknown, o: { athleteIds: string[] }) => ({ weeks: ['2026-12-21'], byAthlete: new Map(o.athleteIds.map((id) => [id, [{ meters: 10000, runs: 1 }]])) }),
}));
const volume = await import('@/app/api/coach/volume/route');
const lists = await import('@/app/api/coach/lists/route');
const read = async (GET: (r: Request) => Promise<Response>, path: string) => {
  const res = await GET(new Request(`http://x/api/coach/${path}`));
  return { status: res.status, body: await res.json() };
};
const SCHEMA = {
  athletes: ['id', 'name', 'avatar_url', 'group_id', 'groups', 'coach_id', 'status'],
  athlete_lists: ['id', 'name', 'note', 'created_at'],
  athlete_list_members: ['list_id', 'athlete_id', 'athletes'],
};
const world = (schema: Record<string, string[]>) => {
  db = createMemoryDb({ schema });
  db.tables.athletes.push({ id: 'a', name: 'A', coach_id: COACH_ID, status: 'active', groups: null });
  db.tables.athlete_lists?.push({ id: 'l', name: 'Valencia', note: null, created_at: '2026-12-01' });
  db.tables.athlete_list_members?.push({ list_id: 'l', athlete_id: 'a' });
};
beforeEach(() => {
  fails = '';
  world(SCHEMA);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('volume', () => {
  it('read: the runner', async () => {
    expect((await read(volume.GET, 'volume')).body.athletes).toMatchObject([{ athleteId: 'a', thisWeekKm: 10 }]);
  });

  it('the roster was not read: an error, not a club without runners', async () => {
    fails = 'athletes';
    const { status, body } = await read(volume.GET, 'volume');
    expect(status).toBe(500);
    expect(body).not.toHaveProperty('athletes');
  });
});

describe('lists', () => {
  it('read: the list and who is in it', async () => {
    expect((await read(lists.GET, 'lists')).body).toMatchObject({ available: true, lists: [{ id: 'l', members: ['a'] }] });
  });

  it.each(['athlete_lists', 'athlete_list_members'])('%s not read: an error', async (table) => {
    fails = table;
    const { status, body } = await read(lists.GET, 'lists');
    expect(status).toBe(500);
    expect(body).not.toHaveProperty('lists');
  });

  it('no table yet: as before', async () => {
    world({ athletes: SCHEMA.athletes });
    expect(await read(lists.GET, 'lists')).toEqual({ status: 200, body: { lists: [], available: false } });
  });
});
