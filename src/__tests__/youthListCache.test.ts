import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearYouthCache, youthAthleteIds } from '@/lib/youth/world';

/**
 * X1: the youth list (`athletes.is_youth`) is cached for 60 s per process. A failed read reuses
 * the last good list; only with no list ever read does it fail closed.
 */

type Answer = { data: unknown; error: { code?: string; message: string } | null };

function db(answers: Answer[]) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    from: () => ({
      select: () => ({
        eq: async () => {
          const a = answers[Math.min(calls, answers.length - 1)];
          calls++;
          return a;
        },
      }),
    }),
  };
}

const ok = (...ids: string[]): Answer => ({ data: ids.map((id) => ({ id, is_youth: true })), error: null });
const fail: Answer = { data: null, error: { code: '57014', message: 'timeout' } };

beforeEach(() => {
  clearYouthCache();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-13T10:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  clearYouthCache();
});

describe('youthAthleteIds cache', () => {
  it('a second read inside 60 s is served from the cache (one DB read)', async () => {
    const d = db([ok('y1'), ok('y1', 'y2')]);
    const a = await youthAthleteIds(d as never);
    vi.advanceTimersByTime(59_000);
    const b = await youthAthleteIds(d as never);
    expect(d.calls).toBe(1);
    expect([...a.ids]).toEqual(['y1']);
    expect([...b.ids]).toEqual(['y1']);
    expect(b.failed).toBe(false);
  });

  it('after 60 s the list is read again', async () => {
    const d = db([ok('y1'), ok('y1', 'y2')]);
    await youthAthleteIds(d as never);
    vi.advanceTimersByTime(60_001);
    const b = await youthAthleteIds(d as never);
    expect(d.calls).toBe(2);
    expect([...b.ids].sort()).toEqual(['y1', 'y2']);
  });

  it('a failed read with a cached list reuses the last good list (not fail closed)', async () => {
    const d = db([ok('y1'), fail]);
    await youthAthleteIds(d as never);
    vi.advanceTimersByTime(5 * 60_000);
    const b = await youthAthleteIds(d as never);
    expect(d.calls).toBe(2);
    expect(b.failed).toBe(false);
    expect([...b.ids]).toEqual(['y1']);
  });

  it('a failed read with no list ever read fails closed', async () => {
    const d = db([fail]);
    const r = await youthAthleteIds(d as never);
    expect(r.failed).toBe(true);
    expect(r.ids.size).toBe(0);
  });

  it('a failed read is not cached: the next call reads again', async () => {
    const d = db([fail, ok('y3')]);
    expect((await youthAthleteIds(d as never)).failed).toBe(true);
    const b = await youthAthleteIds(d as never);
    expect(d.calls).toBe(2);
    expect([...b.ids]).toEqual(['y3']);
  });

  it('a caller mutating the returned set does not change the cached list', async () => {
    const d = db([ok('y1')]);
    (await youthAthleteIds(d as never)).ids.add('intruder');
    expect([...(await youthAthleteIds(d as never)).ids]).toEqual(['y1']);
  });
});
