import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { seesPending, withoutPendingAuthors } from '@/lib/auth/pending-athletes';

const src = (p: string) => readFileSync(p, 'utf8');

describe('withoutPendingAuthors (#77)', () => {
  const rows = [
    { id: '1', author_athlete_id: 'a' },
    { id: '2', author_athlete_id: 'pending' },
    { id: '3', author_athlete_id: null },
  ];

  it('drops a pending runner and keeps announcements with no author', () => {
    expect(withoutPendingAuthors(rows, new Set(['pending'])).map(r => r.id)).toEqual(['1', '3']);
  });

  it('with nobody pending the page is untouched', () => {
    expect(withoutPendingAuthors(rows, new Set())).toBe(rows);
  });
});

describe('seesPending', () => {
  it('the runner and staff see them, a teammate does not', () => {
    expect(seesPending({ athleteId: 'p' }, 'p')).toBe(true);
    expect(seesPending({ isStaff: true, athleteId: 'x' }, 'p')).toBe(true);
    expect(seesPending({ athleteId: 'x' }, 'p')).toBe(false);
    expect(seesPending({ athleteId: null }, 'p')).toBe(false);
  });
});

describe('every surface that showed a pending runner checks for one', () => {
  it('feed: filters after the slice, cursor from the raw page', () => {
    const s = src('src/app/api/feed/route.ts');
    expect(s).toMatch(/withoutPendingAuthors\(raw/);
    expect(s).toMatch(/const last = raw\[raw\.length - 1\]/);
  });

  it('single feed item, athlete stats and activity details 404 for a teammate', () => {
    for (const p of ['src/app/api/feed/items/[id]/route.ts', 'src/app/api/athletes/[id]/stats/route.ts', 'src/app/api/activities/details/route.ts']) {
      // Either asked in line, in one Promise.all with the test-account check (details,
      // 2026-11-22), or (stats, 2026-10-17) in the same round as the reads
      // and decided before anything is returned.
      expect(src(p), p).toMatch(/await hiddenFromCaller\(|hiddenFromCaller\(supabase, caller, id\),[\s\S]*if \(pending\) return NextResponse\.json\(\{ error: 'Athlete not found'(?:, code: '\w+')? \}, \{ status: 404 \}\)|!seesPending\([^)]*\) && \(await isPendingAthlete|!seesPending\([^)]*\) \? isPendingAthlete\([\s\S]*if \(pendingHidden\) \{\s*return NextResponse\.json\(\{ error: 'Activity not found'(?:, code: '\w+')? \}, \{ status: 404 \}\)|seesPending\(caller, id\) \? Promise\.resolve\(false\) : isPendingAthlete\([\s\S]*if \(pending\) return NextResponse\.json\(\{ error: 'Athlete not found'(?:, code: '\w+')? \}, \{ status: 404 \}\)/);
    }
  });

  it('no "X ran" push, no group challenge credit, and awards stay quiet', () => {
    expect(src('src/lib/push.ts')).toMatch(/approved === false\) return 0/);
    expect(src('src/lib/challenges/engine.ts')).toMatch(/\.or\('approved\.is\.null,approved\.eq\.true'\)/);
    expect(src('src/lib/badges/award-engine.ts')).toMatch(/row\?\.approved === false \|\| joinedRecently/);
  });
});

describe('callerVisibility hides pending runners (02.12: everywhere, not only the feed)', async () => {
  const { withPendingHidden } = await import('@/lib/athletes/test-caller-scope');
  const base = () => {
    const hidden = new Set(['test']);
    return { scope: null, hidden, sees: (id: string | null | undefined) => !id || !hidden.has(id) };
  };
  const pending = new Set(['p']);

  it('a teammate does not see a pending runner', () => {
    const v = withPendingHidden(base(), pending, { athleteId: 'x' });
    expect(v.hidden.has('p')).toBe(true);
    expect(v.sees('p')).toBe(false);
    expect(v.hidden.has('test')).toBe(true);
    expect(v.sees('x')).toBe(true);
  });

  it('the pending runner sees themselves; staff see everyone', () => {
    expect(withPendingHidden(base(), pending, { athleteId: 'p' }).sees('p')).toBe(true);
    expect(withPendingHidden(base(), pending, { athleteId: 's', isStaff: true }).sees('p')).toBe(true);
  });

  it('nobody pending leaves the visibility untouched', () => {
    const v = base();
    expect(withPendingHidden(v, new Set(), { athleteId: 'x' })).toBe(v);
  });
});

describe('pendingAthleteIds fails open on a thrown read', async () => {
  const { pendingAthleteIds } = await import('@/lib/auth/pending-athletes');
  it('returns an empty set', async () => {
    const db = { from: () => { throw new Error('boom'); } };
    expect((await pendingAthleteIds(db as never)).size).toBe(0);
  });
});

describe('route-level pending filters (02.12)', () => {
  const table: Array<[string, RegExp]> = [
    ['src/lib/athletes/test-caller-scope.ts', /pendingAthleteIds\(db\)/],
    ['src/app/api/groups/leaderboard/route.ts', /!pending\.has\(a\.id\)/],
    ['src/app/api/groups/standings/route.ts', /!pending\.has\(a\.id\)/],
    ['src/app/api/public/stats/route.ts', /filter\(\(id: string\) => !pending\.has\(id\)\)/],
    ['src/lib/records/server.ts', /seesPending\(opts\.viewer/],
    ['src/lib/quality-session/server.ts', /!pending\.has\(r\.athlete_id\)/],
  ];
  it.each(table)('%s filters pending runners', (p, re) => {
    expect(src(p)).toMatch(re);
  });

  it('member lists and likes/comments go through callerVisibility', () => {
    for (const p of [
      'src/app/api/club/today/route.ts', 'src/app/api/runs/meetups/route.ts', 'src/app/api/runs/meetups/group-runs/route.ts',
      'src/app/api/attendance/lineup/route.ts', 'src/app/api/athletes/route.ts', 'src/lib/feed/test-account-filter.ts',
    ]) {
      expect(src(p), p).toMatch(/callerVisibility\(/);
    }
  });
});
