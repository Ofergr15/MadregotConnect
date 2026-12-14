// Attendance history read the pack's rows with .limit(2000), but PostgREST stops every
// response at 1000 rows without a word: a 25-member pack's last 52 sessions are 1,300
// rows, so the oldest twelve sessions came back missing.
import { describe, expect, it } from 'vitest';
import { attendanceHistory } from '@/lib/packs/server';

const CAP = 1000;
const MEMBERS = 25, SESSIONS = 52;
const rows: Array<{ id: string; session_date: string; status: string }> = [];
for (let s = 0; s < SESSIONS; s++) {
  const day = new Date(Date.UTC(2026, 10, 30 - 2 * s, 12)).toISOString().slice(0, 10);
  for (let m = 0; m < MEMBERS; m++) rows.push({ id: `${day}-${m}`, session_date: day, status: m < 20 ? 'present' : 'absent' });
}

function db() {
  return {
    from: () => {
      let range: [number, number] = [0, Infinity];
      let limit = Infinity;
      const b: Record<string, unknown> = {};
      for (const k of ['select', 'eq', 'order']) b[k] = () => b;
      b.limit = (n: number) => { limit = n; return b; };
      b.range = (f: number, t: number) => { range = [f, t]; return b; };
      b.then = (res: (v: unknown) => void) => {
        const sorted = [...rows].sort((a, z) => z.session_date.localeCompare(a.session_date) || a.id.localeCompare(z.id));
        const [f, t] = range;
        return res({ data: sorted.slice(f, Math.min(t + 1, f + CAP, f + limit)), error: null });
      };
      return b;
    },
  };
}

describe('attendanceHistory', () => {
  it('returns every one of the last 52 sessions with its full count', async () => {
    const out = await attendanceHistory(db() as never, 'p1', SESSIONS, MEMBERS);
    expect(out).toHaveLength(SESSIONS);
    expect(out.every((s) => s.present === 20 && s.total === MEMBERS)).toBe(true);
    expect(out.at(-1)?.date).toBe('2026-08-20');
  });
});
