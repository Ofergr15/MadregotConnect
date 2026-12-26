import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { welcomeCopy, openCoreRound, addPreview } from '@/lib/core-runner-add';

// Synthetic data only. A minimal chainable Supabase stand-in: every query records its table and
// the filters applied, and resolves through `answer(call)` whether awaited or `.maybeSingle()`d.

type Call = { table: string; select?: string; filters: Array<[string, ...unknown[]]>; single: boolean };
type Answer = { data?: unknown; error?: unknown; count?: number | null };

function fakeDb(answer: (c: Call) => Answer | Promise<Answer>) {
  const calls: Call[] = [];
  const db = {
    from(table: string) {
      const call: Call = { table, filters: [], single: false };
      calls.push(call);
      const resolve = () => Promise.resolve(answer(call)).then((a) => ({ data: null, error: null, count: null, ...a }));
      const q: Record<string, unknown> = {
        select(cols: string) { call.select = cols; return q; },
        eq(...a: unknown[]) { call.filters.push(['eq', ...a]); return q; },
        gte(...a: unknown[]) { call.filters.push(['gte', ...a]); return q; },
        order(...a: unknown[]) { call.filters.push(['order', ...a]); return q; },
        maybeSingle() { call.single = true; return resolve(); },
        then(ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) { return resolve().then(ok, bad); },
      };
      return q;
    },
  };
  return { db: db as never, calls };
}

const NOW = new Date('2026-06-15T09:00:00Z');

const roundRow = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  title: 'Spring order',
  audience: 'core',
  opens_at: '2026-06-10T00:00:00Z',
  locks_at: '2026-06-20T00:00:00Z',
  budget: 300,
  sent_at: null,
  notify_title: null,
  notify_body: null,
  ...over,
});

/** Answers podium_rounds: the list (ordered) and the single-row re-read by id. */
function roundsAnswer(rows: Array<Record<string, unknown>>, c: Call, opts: { rereadMissing?: boolean } = {}): Answer {
  if (c.single) {
    if (opts.rereadMissing) return { data: null };
    const id = c.filters.find((f) => f[0] === 'eq' && f[1] === 'id')?.[2];
    return { data: rows.find((r) => r.id === id) ?? null };
  }
  return { data: rows };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('welcomeCopy', () => {
  it('greets a woman by first name in Hebrew, and counts the perks', () => {
    const c = welcomeCopy('  Dana   Cohen ', 'female', 4);
    expect(c.title).toBe('🌟 ברוכה הבאה לגרעין, Dana!');
    expect(c.body.startsWith('4 ')).toBe(true);
  });

  it('uses the masculine/neutral form for male and unknown gender', () => {
    expect(welcomeCopy('Avi Levi', 'male', 1).title).toBe('🌟 כיף שהצטרפת לגרעין, Avi!');
    expect(welcomeCopy('Avi', null, 1).title).toBe('🌟 כיף שהצטרפת לגרעין, Avi!');
    expect(welcomeCopy('Avi', undefined, 1).title).toBe('🌟 כיף שהצטרפת לגרעין, Avi!');
    expect(welcomeCopy('Avi', 'other', 1).title).toBe('🌟 כיף שהצטרפת לגרעין, Avi!');
  });

  it('drops the name clause when there is no usable name', () => {
    expect(welcomeCopy(null, 'female', 2).title).toBe('🌟 ברוכה הבאה לגרעין!');
    expect(welcomeCopy('   ', 'male', 2).title).toBe('🌟 כיף שהצטרפת לגרעין!');
    expect(welcomeCopy(undefined, undefined, 2).title).toBe('🌟 כיף שהצטרפת לגרעין!');
  });

  it('defaults to Hebrew, and follows an explicit locale', () => {
    expect(welcomeCopy('Dana', 'female', 3)).toEqual(welcomeCopy('Dana', 'female', 3, 'he'));
    const en = welcomeCopy('Dana Cohen', 'female', 3, 'en');
    expect(en.title).toBe('🌟 Welcome to the core runners, Dana!');
    expect(en.body).toBe('3 perks are waiting for you: shoes, physio, LIFT and more');
  });

  it('keeps zero perks as 0, not blank', () => {
    expect(welcomeCopy('Dana', 'female', 0, 'en').body.startsWith('0 ')).toBe(true);
  });
});

describe('openCoreRound', () => {
  it('returns the open core round with its raw row', async () => {
    const rows = [roundRow()];
    const { db, calls } = fakeDb((c) => roundsAnswer(rows, c));
    const got = await openCoreRound(db);
    expect(got?.round).toMatchObject({ id: 'r1', title: 'Spring order', audience: 'core', budget: 300 });
    expect(got?.raw).toEqual(rows[0]);
    const reread = calls.find((c) => c.single);
    expect(reread?.table).toBe('podium_rounds');
    expect(reread?.filters).toContainEqual(['eq', 'id', 'r1']);
  });

  it('accepts a round open to everyone', async () => {
    const rows = [roundRow({ id: 'all1', audience: 'all' })];
    const { db } = fakeDb((c) => roundsAnswer(rows, c));
    expect((await openCoreRound(db))?.round.id).toBe('all1');
  });

  it('skips rounds that are not open or not for the core, and picks the first eligible one', async () => {
    const rows = [
      roundRow({ id: 'upcoming', opens_at: '2026-06-16T00:00:00Z' }),
      roundRow({ id: 'locked', locks_at: '2026-06-14T00:00:00Z' }),
      roundRow({ id: 'sent', sent_at: '2026-06-14T00:00:00Z' }),
      roundRow({ id: 'admins', audience: 'admins' }),
      roundRow({ id: 'me', audience: 'me' }),
      roundRow({ id: 'people', audience: 'people' }),
      roundRow({ id: 'good' }),
      roundRow({ id: 'good2' }),
    ];
    const { db } = fakeDb((c) => roundsAnswer(rows, c));
    expect((await openCoreRound(db))?.round.id).toBe('good');
  });

  it('treats the lock time as closed (open is opens_at <= now < locks_at)', async () => {
    const rows = [roundRow({ opens_at: NOW.toISOString(), locks_at: '2026-06-15T09:00:01Z' })];
    const { db } = fakeDb((c) => roundsAnswer(rows, c));
    expect((await openCoreRound(db))?.round.id).toBe('r1');

    const atLock = [roundRow({ locks_at: NOW.toISOString() })];
    const { db: db2 } = fakeDb((c) => roundsAnswer(atLock, c));
    expect(await openCoreRound(db2)).toBeNull();
  });

  it('returns null when nothing is open, without the re-read', async () => {
    const { db, calls } = fakeDb((c) => roundsAnswer([], c));
    expect(await openCoreRound(db)).toBeNull();
    expect(calls.some((c) => c.single)).toBe(false);
  });

  it('returns null when the rounds read fails (error, not a throw to the caller)', async () => {
    const { db } = fakeDb(() => ({ data: null, error: { message: 'boom' } }));
    expect(await openCoreRound(db)).toBeNull();
  });

  it('returns null when the round vanished between the list and the re-read', async () => {
    const rows = [roundRow()];
    const { db } = fakeDb((c) => roundsAnswer(rows, c, { rereadMissing: true }));
    expect(await openCoreRound(db)).toBeNull();
  });
});

describe('addPreview', () => {
  function previewDb(over: {
    athlete?: unknown;
    perks?: number | null;
    runs?: unknown;
    rounds?: Array<Record<string, unknown>>;
  } = {}) {
    return fakeDb((c) => {
      if (c.table === 'athletes') return { data: over.athlete === undefined ? null : over.athlete };
      if (c.table === 'club_perks') return { count: over.perks === undefined ? null : over.perks };
      if (c.table === 'athlete_activities') return { data: over.runs === undefined ? null : over.runs };
      if (c.table === 'podium_rounds') return roundsAnswer(over.rounds ?? [], c);
      return { data: null };
    });
  }

  it('summarises the last 8 weeks of runs and previews the welcome push', async () => {
    const { db, calls } = previewDb({
      athlete: { id: 'a1', name: 'Noa Bar', gender: 'female', created_at: '2025-01-01T00:00:00Z', groups: { name: 'Group 2' } },
      perks: 5,
      runs: [
        { distance: 10_400, workout_title: 'Intervals', activity_type: 'running' },
        { distance: 5_000, workout_title: null, activity_type: null },
        { distance: 8_000, workout_title: null, activity_type: 'trail_running' },
        { distance: 4_000, workout_title: null, activity_type: 'VIRTUAL_RUN' },
        { distance: null, workout_title: 'Tempo', activity_type: 'running' },
        { distance: 30_000, workout_title: 'Ride', activity_type: 'cycling' },
        { distance: 2_000, workout_title: null, activity_type: 'walking' },
      ],
    });
    const p = await addPreview(db, 'a1');

    expect(p.person).toEqual({
      name: 'Noa Bar',
      group: 'Group 2',
      since: '2025-01-01T00:00:00Z',
      runs8: 5,
      km8: 27, // 10.4 + 5 + 8 + 4 + 0 = 27.4 → 27
      quality8: 2,
    });
    expect(p.welcome).toEqual(welcomeCopy('Noa Bar', 'female', 5));
    expect(p.podium).toBeNull();

    // Scoped to this athlete, and to the 56 days before now.
    const acts = calls.find((c) => c.table === 'athlete_activities')!;
    expect(acts.filters).toContainEqual(['eq', 'athlete_id', 'a1']);
    expect(acts.filters).toContainEqual(['gte', 'start_time', new Date(NOW.getTime() - 56 * 86_400_000).toISOString()]);
    expect(calls.find((c) => c.table === 'athletes')!.filters).toContainEqual(['eq', 'id', 'a1']);
    const perks = calls.find((c) => c.table === 'club_perks')!;
    expect(perks.filters).toEqual(expect.arrayContaining([['eq', 'active', true], ['eq', 'tier', 'core_runner']]));
  });

  it('rounds km to the nearest whole kilometre', async () => {
    const { db } = previewDb({
      athlete: { name: 'X', gender: null, created_at: null, groups: null },
      runs: [{ distance: 1_499, workout_title: null, activity_type: 'running' }, { distance: 1_000, workout_title: null, activity_type: 'running' }],
    });
    expect((await addPreview(db, 'a1')).person.km8).toBe(2); // 2.499 → 2
  });

  it('copes with an unknown athlete, no runs and no perk count', async () => {
    const { db } = previewDb();
    const p = await addPreview(db, 'ghost');
    expect(p.person).toEqual({ name: null, group: null, since: null, runs8: 0, km8: 0, quality8: 0 });
    expect(p.welcome).toEqual(welcomeCopy(null, null, 0));
    expect(p.podium).toBeNull();
  });

  it('reads a missing group as null', async () => {
    const { db } = previewDb({ athlete: { name: 'Noa', gender: 'female', created_at: null, groups: null } });
    expect((await addPreview(db, 'a1')).person.group).toBeNull();
    const { db: db2 } = previewDb({ athlete: { name: 'Noa', gender: 'female', created_at: null, groups: {} } });
    expect((await addPreview(db2, 'a1')).person.group).toBeNull();
  });

  it('includes the open core order with its default push copy', async () => {
    const { db } = previewDb({ athlete: { name: 'Noa', gender: 'female', created_at: null }, rounds: [roundRow()] });
    const p = await addPreview(db, 'a1');
    expect(p.podium).toMatchObject({ roundId: 'r1', title: 'Spring order', locksAt: '2026-06-20T00:00:00Z' });
    expect(p.podium!.copy.title).toBeTruthy();
    expect(p.podium!.copy.body).toBeTruthy();
  });

  it("uses the round's own push text when the admin wrote one", async () => {
    const { db } = previewDb({
      athlete: { name: 'Noa', gender: 'female', created_at: null },
      rounds: [roundRow({ notify_title: '  Order now  ', notify_body: 'Pick your gear' })],
    });
    const p = await addPreview(db, 'a1');
    expect(p.podium!.copy).toEqual({ title: 'Order now', body: 'Pick your gear' });
  });

  it('has no podium when the only open round is not for the core', async () => {
    const { db } = previewDb({ athlete: { name: 'Noa', gender: 'female', created_at: null }, rounds: [roundRow({ audience: 'people' })] });
    expect((await addPreview(db, 'a1')).podium).toBeNull();
  });
});
