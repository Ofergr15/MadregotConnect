import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads, filtersBy, type ReadCall } from './helpers/failing-reads';
import { COACH_ID } from '@/lib/constants';

/** POST /api/academy/assign: loads that were not read must not let a full coach take one more. */

let db: ReturnType<typeof createMemoryDb>;
let fails: (table: string, calls: ReadCall[]) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client, (t, c) => fails(t, c)) }));
const setPairCoaches = vi.fn(async () => ({ ok: true }));
vi.mock('@/lib/academy/pairing-server', () => ({
  requireAcademyManager: async () => ({ denied: null, caller: {} }),
  setPairCoaches: () => setPairCoaches(),
}));

const { POST } = await import('@/app/api/academy/assign/route');
const assign = () => POST(new Request('http://x/api/academy/assign', { method: 'POST', body: JSON.stringify({ athleteId: 'new', coachIds: ['c'] }) }));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  setPairCoaches.mockClear();
  fails = () => false;
  db = createMemoryDb({ schema: {
    athletes: ['id', 'coach_id', 'is_academy', 'approved', 'status', 'availability', 'academy_coach_id', 'academy_capacity'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
  } });
  db.tables.athletes.push(
    { id: 'c', coach_id: COACH_ID, is_academy: false, academy_capacity: 1 },
    { id: 't1', coach_id: COACH_ID, is_academy: true, academy_coach_id: 'c' },
    { id: 'new', coach_id: COACH_ID, is_academy: true },
  );
});

describe('POST /api/academy/assign', () => {
  it('a full coach is refused', async () => {
    expect((await assign()).status).toBe(409);
    expect(setPairCoaches).not.toHaveBeenCalled();
  });

  it.each([
    ['the trainees', (t: string, c: ReadCall[]) => t === 'athletes' && filtersBy(c, 'eq', 'is_academy')],
    ['the capacity', (t: string, c: ReadCall[]) => t === 'athletes' && c.some(([, a]) => String(a[0]).includes('academy_capacity'))],
  ])('%s not read: an error, and nobody is assigned', async (_what, f) => {
    fails = f;
    expect((await assign()).status).toBe(500);
    expect(setPairCoaches).not.toHaveBeenCalled();
  });
});
