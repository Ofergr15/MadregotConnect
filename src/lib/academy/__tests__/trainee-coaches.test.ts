import { describe, expect, it } from 'vitest';
import { coachesOf, coachesTrainee, mergeCoachLinks, orderCoachIds } from '../trainee-coaches';

describe('orderCoachIds', () => {
  it('puts the legacy coach first, drops repeats and blanks', () => {
    expect(orderCoachIds('c1', ['c2', 'c1', '', 'c3', 'c2'])).toEqual(['c1', 'c2', 'c3']);
  });

  it('works with no legacy coach', () => {
    expect(orderCoachIds(null, ['c2', 'c3'])).toEqual(['c2', 'c3']);
    expect(orderCoachIds(undefined, [])).toEqual([]);
  });
});

describe('coachesOf / coachesTrainee', () => {
  const map = new Map([['t1', ['c1', 'c2']]]);

  it('returns [] for an unknown trainee, never undefined', () => {
    expect(coachesOf(map, 'nobody')).toEqual([]);
    expect(coachesOf(map, 't1')).toEqual(['c1', 'c2']);
  });

  it('only a listed coach coaches the trainee; a blank caller never does', () => {
    expect(coachesTrainee(map, 't1', 'c2')).toBe(true);
    expect(coachesTrainee(map, 't1', 'c9')).toBe(false);
    expect(coachesTrainee(map, 't1', null)).toBe(false);
    expect(coachesTrainee(map, 't1', '')).toBe(false);
    expect(coachesTrainee(map, 'nobody', 'c1')).toBe(false);
  });
});

describe('mergeCoachLinks', () => {
  it('falls back to the legacy column when the link table is missing (null)', () => {
    const map = mergeCoachLinks([{ id: 't1', academy_coach_id: 'c1' }, { id: 't2', academy_coach_id: null }], null);
    expect(map.get('t1')).toEqual(['c1']);
    expect(map.get('t2')).toEqual([]);
  });

  it('keeps the legacy coach first and orders the others by when they were added', () => {
    const map = mergeCoachLinks(
      [{ id: 't1', academy_coach_id: 'c1' }],
      [
        { athlete_id: 't1', coach_id: 'c3', since: '2026-03-01' },
        { athlete_id: 't1', coach_id: 'c2', since: '2026-02-01' },
        { athlete_id: 't1', coach_id: 'c1', since: '2026-01-01' },
      ],
    );
    expect(map.get('t1')).toEqual(['c1', 'c2', 'c3']);
  });

  it('breaks ties on created_at, then coach id', () => {
    const map = mergeCoachLinks([], [
      { athlete_id: 't1', coach_id: 'b', since: '2026-01-01', created_at: '2026-01-02' },
      { athlete_id: 't1', coach_id: 'a', since: '2026-01-01', created_at: '2026-01-02' },
      { athlete_id: 't1', coach_id: 'z', since: '2026-01-01', created_at: '2026-01-01' },
    ]);
    expect(map.get('t1')).toEqual(['z', 'a', 'b']);
  });

  it('includes trainees that only have link rows, and skips malformed rows', () => {
    const map = mergeCoachLinks([], [
      { athlete_id: 't9', coach_id: 'c1' },
      { athlete_id: '', coach_id: 'c2' },
      { athlete_id: 't8', coach_id: '' },
    ]);
    expect(map.get('t9')).toEqual(['c1']);
    expect(map.has('t8')).toBe(false);
    expect([...map.keys()]).toEqual(['t9']);
  });

  it('a trainee is never their own coach', () => {
    const map = mergeCoachLinks([{ id: 't1', academy_coach_id: 't1' }], [{ athlete_id: 't1', coach_id: 't1' }, { athlete_id: 't1', coach_id: 'c2' }]);
    expect(map.get('t1')).toEqual(['c2']);
  });
});
