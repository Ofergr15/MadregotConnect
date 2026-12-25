// The pack home's "days since last run" read the pack's last 60 days of runs newest
// first with .limit(1000) — PostgREST's ceiling, which returns a short answer without a
// word. A member whose latest run sat past the thousandth row read as "no run on record".
import { describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { daysSinceRun } from '@/lib/packs/server';

const CAP = 1000;
// Twelve members run every day of the last 50, each run stored twice (Garmin + Strava):
// 1,200 rows. m2's last run was 55 days ago, so newest-first it is row 1,201.
const rows: Array<{ id: string; athlete_id: string; start_time: string }> = [];
for (let d = 0; d < 50; d++) {
  const day = new Date(Date.UTC(2026, 10, 30 - d, 6)).toISOString().slice(0, 10);
  for (let m = 0; m < 12; m++) {
    for (const src of ['g', 's']) rows.push({ id: `p${m}-${d}-${src}`, athlete_id: m === 0 ? 'm1' : `p${m}`, start_time: `${day}T06:0${m % 10}:00+00:00` });
  }
}
rows.push({ id: 'm2-x', athlete_id: 'm2', start_time: '2026-10-06T06:00:00+00:00' });

function db() {
  return {
    from: () => {
      let range: [number, number] = [0, Infinity];
      let limit = Infinity;
      const b: Record<string, unknown> = {};
      for (const k of ['select', 'in', 'gte', 'order', 'eq', 'lt']) b[k] = () => b;
      b.maybeSingle = async () => ({ data: null, error: null }); // nothing older than the window
      b.limit = (n: number) => { limit = n; return b; };
      b.range = (f: number, t: number) => { range = [f, t]; return b; };
      b.then = (res: (v: unknown) => void) => {
        const sorted = [...rows].sort((a, z) => z.start_time.localeCompare(a.start_time) || a.id.localeCompare(z.id));
        const [f, t] = range;
        return res({ data: sorted.slice(f, Math.min(t + 1, f + CAP, f + limit)), error: null });
      };
      return b;
    },
  };
}

describe('daysSinceRun', () => {
  it("finds a member's last run however many runs the rest of the pack has", async () => {
    const out = await daysSinceRun(db() as never, ['m1', 'm2', 'm3'], '2026-11-30');
    expect(out.get('m1')).toBe(0);
    expect(out.get('m2')).toBe(55);
    expect(out.get('m3')).toBe('none');
  });
});

// The app lists whoever has a number of 2 or more. "No run in 60 days" came as null, so the longest away were not there.
describe('daysSinceRun with no run in the 60 days', () => {
  const TODAY = '2026-11-30';
  const make = (broken?: 'window' | 'older') => {
    const m = createMemoryDb({
      schema: { athlete_activities: ['id', 'athlete_id', 'start_time'] },
      fail: (q) => (broken && q.columns === (broken === 'window' ? 'athlete_id, start_time' : 'start_time') ? { message: 'down' } : null),
    });
    const run = (athlete_id: string, day: string) => m.tables.athlete_activities.push({ id: `${athlete_id}${day}`, athlete_id, start_time: `${day}T06:00:00+00:00` });
    run('away', '2026-05-14'); run('away', '2025-12-01'); run('edge', '2026-09-30'); run('ran', '2026-11-27'); run('ran', '2026-01-01');
    return m.client as never;
  };
  const ids = ['away', 'edge', 'never', 'ran'];
  const days = async (broken?: 'window' | 'older') => Object.fromEntries(await daysSinceRun(make(broken), ids, TODAY));

  it('is the true number, and no number for someone with no run on record', async () => {
    expect(await days()).toEqual({ away: 200, edge: 61, never: 'none', ran: 3 });
  });
  it('is not known, and never "none", when a read failed', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await days('window')).toEqual({ away: null, edge: null, never: null, ran: null });
    expect(await days('older')).toEqual({ away: null, edge: null, never: null, ran: 3 });
    quiet.mockRestore();
  });
});
