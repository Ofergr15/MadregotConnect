import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { noCoachCountOf } from '@/lib/academy/members';

// BACKLOG F-03: screen 7's "בלי מאמן" KPI reads `noCoachCount` from GET /api/academy/members.
// Manager only, derived from members the manager already gets; null when pairing can't be known.

const m = (approved: boolean, academyCoachIds: string[] | null, academyCoachId: string | null = null) =>
  ({ approved, academyCoachIds, academyCoachId });

describe('noCoachCountOf (F-03)', () => {
  it('counts approved trainees with no coach', () => {
    expect(noCoachCountOf([m(true, []), m(true, ['c1']), m(true, [])], true)).toBe(2);
  });

  it('a pending registration is not counted (not a pairing gap yet)', () => {
    expect(noCoachCountOf([m(false, []), m(true, [])], true)).toBe(1);
  });

  it('a shared trainee (two coaches) is paired, and counts once as paired', () => {
    expect(noCoachCountOf([m(true, ['c1', 'c2'])], true)).toBe(0);
  });

  it('falls back to the legacy single coach when academyCoachIds is absent', () => {
    expect(noCoachCountOf([m(true, null, 'c1'), m(true, null, null)], true)).toBe(1);
  });

  it('is null, not "everyone", when the academy has no coach to pair with', () => {
    expect(noCoachCountOf([m(true, []), m(true, [])], false)).toBeNull();
  });

  it('is 0 for an empty academy', () => {
    expect(noCoachCountOf([], true)).toBe(0);
  });
});

describe('GET /api/academy/members sends noCoachCount to the manager only', () => {
  const src = readFileSync(join(process.cwd(), 'src/app/api/academy/members/route.ts'), 'utf8');

  it('both returns gate the field on isManager (a coach\'s scoped payload has none)', () => {
    const sends = src.match(/noCoachCount:/g) || [];
    expect(sends).toHaveLength(2);
    expect(src).toContain('...(isManager ? { noCoachCount: noCoachCountOf(result, academyHasCoaches) } : {})');
    expect(src).toContain('...(isManager ? { noCoachCount: hasPairing ? 0 : null } : {})');
  });
});
