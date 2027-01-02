// ניהול › אקדמיה in the app shows TEAMS and ONLINE apart: `counts=1` adds `tracks`, and a track that was not read is left out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let trackColumn = true;
const people = [
  { id: 'a', is_academy: true, approved: true, academy_joined_on: null, academy_track: null },
  { id: 'b', is_academy: true, approved: true, academy_joined_on: '2026-11-23', academy_track: 'online' },
];
const runs = [
  { athlete_id: 'a', distance: 10000, activity_type: 'running', start_time: '2026-11-24T06:00:00+00:00' },
  { athlete_id: 'b', distance: 4000, activity_type: 'running', start_time: '2026-11-24T06:00:00+00:00' },
];
function q(table: string) {
  let cols = '';
  const b: Record<string, unknown> = {};
  for (const k of ['eq', 'in', 'gte', 'order', 'range']) b[k] = () => b;
  b.select = (c: string) => { cols = c; return b; };
  b.then = (res: (v: unknown) => void) => {
    if (table !== 'athletes') return res({ data: runs, error: null });
    if (cols.includes('academy_track') && !trackColumn) return res({ data: null, error: { code: '42703', message: 'column athletes.academy_track does not exist' } });
    return res({ data: people, error: null });
  };
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => q(t) }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'staff' } }) }));
vi.mock('@/lib/academy/pairing-server', () => ({ visibleTraineeIds: async () => null }));
vi.mock('@/lib/academy/report', async (orig) => ({
  ...(await orig<object>()),
  computeAcademyWeekAdherence: async () => ({
    athletes: [{ athleteId: 'a', week: { plannedCount: 4, completedCount: 3 } }, { athleteId: 'b', week: { plannedCount: 2, completedCount: 1 } }],
  }),
}));

beforeEach(() => {
  trackColumn = true;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-26T10:00:00Z'));
});
afterEach(() => { vi.useRealTimers(); });

const ask = async (more: string) => {
  const { GET } = await import('@/app/api/academy/trends/route');
  return (await GET(new Request(`http://x/api/academy/trends?weeks=2&week=plan${more}`))).json();
};

describe('GET /api/academy/trends, the two tracks', () => {
  it('each track has its own people, km and workouts, and together they are the academy', async () => {
    const body = await ask('&counts=1');
    expect(body.tracks.onlineIds).toEqual(['b']);
    expect(body.tracks.frontal.weeks[1]).toMatchObject({ trainees: 1, km: 10, planned: 4, completed: 3 });
    expect(body.tracks.online.weeks[1]).toMatchObject({ trainees: 1, km: 4, planned: 2, completed: 1 });
    expect(body.tracks.online.weeks[0].trainees).toBe(0);
    expect(body.weeks[1]).toMatchObject({ trainees: 2, km: 14, planned: 6, completed: 4 });
    expect(body.tracks.online.months.at(-1)).toEqual({ month: '2026-11', trainees: 1 });
  });

  it('without counts, or without the column, there are no tracks and the rest stands', async () => {
    expect((await ask('')).tracks).toBeUndefined();
    trackColumn = false;
    const body = await ask('&counts=1');
    expect(body.tracks).toBeUndefined();
    expect(body.weeks[1].trainees).toBe(2);
  });
});
