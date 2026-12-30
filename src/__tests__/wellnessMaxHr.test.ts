import { describe, expect, it } from 'vitest';
import { readOwnMaxHr } from '@/lib/wellness/max-hr';

const db = (prof: unknown, acts: unknown, actsErr = false) => ({
  from: (t: string) => {
    const q: any = {};
    for (const m of ['select', 'eq', 'gte', 'not', 'order', 'limit']) q[m] = () => q;
    q.maybeSingle = () => Promise.resolve({ data: prof, error: null });
    q.then = (res: any) => res(t === 'athlete_activities' ? { data: acts, error: actsErr ? { message: 'x' } : null } : { data: prof, error: null });
    return q;
  },
}) as any;

describe('readOwnMaxHr', () => {
  it('profile and observed, implausible values dropped', async () => {
    expect(await readOwnMaxHr(db({ max_hr_bpm: 190 }, [{ max_hr: 300 }, { max_hr: 186 }]), 'a')).toEqual({ profileBpm: 190, observedBpm: 186 });
  });
  it('nothing stored is null, a failed read is null', async () => {
    expect(await readOwnMaxHr(db({ max_hr_bpm: null }, [], true), 'a')).toEqual({ profileBpm: null, observedBpm: null });
  });
});
