// `lastParts` of the week: the highest part number each day ever had, so an editor opened later gives a new workout another one.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WEEK, dateOf, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
const { lastPartsOf } = await import('@/lib/plan-builder/last-parts');

const body = (...parts: Array<[number, number]>) => ({ workouts: parts.map(([dayOfWeek, partIndex]) => ({ ...w.workout(dayOfWeek, `${partIndex}`), workoutKey: undefined, partIndex })) });
const version = (state: string, b: object, o: object = {}) => ({ id: `${state}-${Math.random()}`, week_start: WEEK, plan_id: 'club', state, body: b, published_at: state === 'draft' || state === 'scheduled' ? null : '2026-12-20T06:00:00Z', ...o }) as never;
const sent = (athlete_id: string, workout_key: string, plan_id = 'club') => w.tables.workout_deliveries.push({ id: `${athlete_id}${workout_key}${plan_id}`, athlete_id, plan_id, workout_key, workout_date: dateOf(3) } as never);
const read = (versions: never[], who: string | null = null, row: string | null = null) => lastPartsOf(w.client as never, WEEK, versions, who, row);

beforeEach(() => { w = watchWorld(); });

describe('the highest part each day ever had', () => {
  it('a part that was run and taken out counts after the week was published without it', async () => {
    sent('a', 'day-3-part-1-main'); sent('b', 'day-3-part-2-main');
    expect(await read([version('published', body([3, 1], [4, 1]))])).toEqual({ [dateOf(3)]: 2, [dateOf(4)]: 1 });
  });

  it('one that was never on a watch counts by the version it went out in; a draft does not', async () => {
    expect(await read([version('draft', body([3, 5])), version('published', body([3, 1])), version('superseded', body([3, 1], [3, 3]))])).toEqual({ [dateOf(3)]: 3 });
    expect(await read([version('scheduled', body([3, 1]))])).toBeNull();
  });

  it('what was run with no watch counts', async () => {
    w.tables.activity_plan_matches.push({ id: 'm', weekly_plan_id: 'club', athlete_id: 'c', workout_key: 'day-5-part-4-evening' } as never);
    expect(await read([version('published', body([3, 1]))])).toEqual({ [dateOf(3)]: 1, [dateOf(5)]: 4 });
  });

  it("a trainee's week is theirs alone, by its row too", async () => {
    sent('a', 'day-3-part-2-main', 'own'); sent('b', 'day-3-part-7-main', 'own'); sent('a', 'day-3-part-9-main', 'other');
    expect(await read([], 'a', 'own')).toEqual({ [dateOf(3)]: 2 });
  });

  it('more rows than one page', async () => {
    for (let i = 0; i < 1500; i++) sent(`r${i}`, i === 1400 ? 'day-3-part-6-main' : 'day-3-part-1-main');
    expect(await read([version('published', body([3, 1]))])).toEqual({ [dateOf(3)]: 6 });
  });

  it('a row of rest used no number', async () => {
    const week = body([3, 1], [3, 4], [5, 1]);
    for (const i of [1, 2]) week.workouts[i].steps = [];
    expect(await read([version('published', week)])).toEqual({ [dateOf(3)]: 1 });
  });

  it('a read that does not come back is left out, and the week does not wait for it', async () => {
    const real = w.client.from;
    const never: object = new Proxy({}, { get: (_t, k) => (k === 'then' ? () => {} : () => never) });
    w.client.from = ((t: string) => (t === 'workout_deliveries' ? never : real(t))) as never;
    expect(await lastPartsOf(w.client as never, WEEK, [version('published', body([3, 1]))], null, null, 20)).toBeNull();
  });

  it('not read: left out, and nothing is thrown', async () => {
    const real = w.client.from;
    w.client.from = ((t: string) => { if (t === 'workout_deliveries') throw new Error('down'); return real(t); }) as never;
    expect(await read([version('published', body([3, 1]))])).toBeNull();
  });
});

describe('the week read', () => {
  it('has it for the club, dates and numbers only', async () => {
    const { weekState } = await import('@/lib/plan-builder/server');
    (w.tables as Record<string, unknown[]>).plan_edit_locks = [];
    w.tables.weekly_plan_versions.push(version('published', body([3, 1]), { athlete_id: null, version: 1 }));
    sent('a', 'day-3-part-2-main');
    expect((await weekState(w.client as never, WEEK, 'coach') as { lastParts?: unknown }).lastParts).toEqual({ [dateOf(3)]: 2 });
  });
});
