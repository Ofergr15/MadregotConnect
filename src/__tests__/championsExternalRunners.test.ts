import { describe, expect, it } from 'vitest';
import { externalRunnerId, isExternalRunnerId, readResults } from '@/lib/champions/server';
import { board } from '@/lib/champions/table';

// 408: a club runner who isn't in the app holds an official result by name.
function db(rows: unknown[]) {
  const chain: any = { select: () => chain, is: () => chain, limit: () => Promise.resolve({ data: rows, error: null }), in: () => Promise.resolve({ data: [], error: null }) };
  return { from: (t: string) => (t === 'groups' ? { select: () => Promise.resolve({ data: [], error: null }) } : chain) } as any;
}

describe('champions: runners outside the app (408)', () => {
  it('reads a named row as an external runner with no profile', async () => {
    const { rows } = await readResults(db([
      { id: 'r1', athlete_id: null, runner_name: ' Yaniv  Fatal ', runner_gender: 'male', distance: 'marathon', seconds: 9110, race_name: 'מרתון ולנסיה 2026', race_date: '2026-12-06' },
      { id: 'r2', athlete_id: null, runner_name: '', distance: 'marathon', seconds: 9000, race_name: null, race_date: '2026-12-06' },
    ]));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Yaniv  Fatal', external: true, avatarUrl: null, pack: null, gender: 'male' });
    expect(isExternalRunnerId(rows[0].athleteId)).toBe(true);
  });
  it('one identity per name, so a board keeps their best only', () => {
    expect(externalRunnerId('Yaniv Fatal')).toBe(externalRunnerId(' yaniv  fatal'));
    const base = { avatarUrl: null, gender: 'male', pack: null, external: true, distance: 'marathon' as const, raceName: null };
    const b = board([
      { ...base, id: 'a', athleteId: externalRunnerId('X Y'), name: 'X Y', seconds: 9500, raceDate: '2025-12-07' },
      { ...base, id: 'b', athleteId: externalRunnerId('x y'), name: 'x y', seconds: 9100, raceDate: '2026-12-06' },
    ], { distance: 'marathon', sex: 'men', scope: 'all', today: '2026-12-12', viewerId: null });
    expect(b.top.filter((r) => r.athleteId === externalRunnerId('X Y'))).toHaveLength(1);
    expect(b.top[0].seconds).toBe(9100);
  });
});
