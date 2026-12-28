import { beforeEach, describe, expect, it, vi } from 'vitest';

// GET /api/activities/analysis `linked`: the warm-up / cool-down saved as a run of its own goes by its own mark.
// The real handler and the real shared rule; only the caller and the database are stand-ins. Synthetic data only.
const ACT = '00000000-0000-4000-8000-000000000c01';
const COOL = '00000000-0000-4000-8000-000000000c02';
const OWNER = 'owner-athlete';
const h = vi.hoisted(() => ({ caller: {} as Record<string, unknown>, visibility: 'club', marksFail: false, piece: false }));

vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }),
}));
vi.mock('@/lib/auth/pending-athletes', () => ({ isPendingAthlete: async () => false, seesPending: () => false }));
vi.mock('@/lib/athletes/test-accounts', async (o) => ({ ...(await o<object>()), hiddenFromCaller: async () => false }));
vi.mock('@/lib/garmin/stream-store', () => ({ loadActivityStream: async () => null }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      let asked: unknown[] = [];
      const row = { id: ACT, athlete_id: OWNER, start_time: '2026-11-19T06:00:00', distance: 10000, duration: 2700, average_pace: 270, start_lat: null, start_lng: null, laps: null, executed_workout: null };
      const many = () => {
        if (table === 'athlete_activities' && h.piece) return { data: [{ id: COOL, start_time: '2026-11-19T06:20:00', distance: 12100, duration: 3385 }], error: null };
        if (table === 'athlete_activities') return { data: [{ id: COOL, start_time: '2026-11-19T06:50:00', distance: 2000, duration: 700 }], error: null };
        if (table !== 'feed_items') return { data: [], error: null };
        // Only the linked run's mark: the run itself is open to the club.
        if (!asked.includes(COOL)) return { data: [], error: null };
        return h.marksFail ? { data: null, error: { code: '57014', message: 'timeout' } } : { data: [{ activity_id: COOL, visibility: h.visibility }], error: null };
      };
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'or', 'eq', 'neq', 'not', 'gte', 'lte', 'lt', 'limit', 'order', 'range', 'is']) b[m] = () => b;
      b.in = (_c: string, ids: unknown[]) => { asked = ids; return b; };
      b.maybeSingle = async () => ({ data: table === 'athlete_activities' ? (h.piece ? { ...row, distance: 2100, duration: 690 } : row) : null, error: null });
      b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(many()).then(ok, bad);
      return b;
    },
  }),
}));

const { GET } = await import('@/app/api/activities/analysis/route');
const MATE = { athleteId: 'teammate', isStaff: false, isSuperUser: false };
const linked = async () => {
  const res = await GET(new Request(`http://x/api/activities/analysis?activityId=${ACT}`));
  expect(res.status).toBe(200);
  const text = await res.text();
  return { value: JSON.parse(text).linked, text };
};
const SHOWN = { id: COOL, start: '06:50', km: 2, after: true };

beforeEach(() => { h.caller = MATE; h.visibility = 'club'; h.marksFail = false; h.piece = false; });

describe('activities/analysis: the linked run', () => {
  it('open to the club: a teammate gets it, as before', async () => {
    expect((await linked()).value).toEqual(SHOWN);
  });
  it('marked for its runner alone: nothing of it for a teammate', async () => {
    h.visibility = 'private';
    const { value, text } = await linked();
    expect(value).toBeNull();
    expect(text).not.toContain(COOL);
  });
  it('the mark was not read: left out', async () => {
    h.marksFail = true;
    expect((await linked()).value).toBeNull();
  });
  it('the runner and staff get it, marked or not read', async () => {
    for (const c of [{ ...MATE, athleteId: OWNER }, { ...MATE, athleteId: 'coach', isStaff: true }]) {
      h.caller = c;
      h.visibility = 'private'; h.marksFail = false;
      expect((await linked()).value).toEqual(SHOWN);
      h.marksFail = true;
      expect((await linked()).value).toEqual(SHOWN);
    }
  });
});

// The same pair from the warm-up's own page (`include=main_run`): the longer run beside it, by the same mark.
describe('activities/analysis: the workout beside a warm-up', () => {
  const ask = async (q = '&include=record_line,main_run') => {
    const res = await GET(new Request(`http://x/api/activities/analysis?activityId=${ACT}${q}`));
    expect(res.status).toBe(200);
    return JSON.parse(await res.text()) as Record<string, unknown>;
  };
  const MAIN = { id: COOL, start: '06:20', km: 12.1, after: true };
  beforeEach(() => { h.piece = true; });

  it('open to the club: a teammate gets it', async () => {
    const j = await ask();
    expect(j.mainRun).toEqual(MAIN);
    expect(j.linked).toBeNull();
  });
  it('marked for its runner alone, or the mark not read: nothing for a teammate, all of it for the runner', async () => {
    h.visibility = 'private';
    expect((await ask()).mainRun).toBeNull();
    h.visibility = 'club'; h.marksFail = true;
    expect((await ask()).mainRun).toBeNull();
    h.caller = { ...MATE, athleteId: OWNER };
    expect((await ask()).mainRun).toEqual(MAIN);
  });
  it('not asked for: the answer has no such field', async () => {
    expect(await ask('')).not.toHaveProperty('mainRun');
  });
  it('a workout is not a piece of another run', async () => {
    h.piece = false;
    const j = await ask();
    expect(j.mainRun).toBeNull();
    expect(j.linked).toEqual(SHOWN);
  });
});
