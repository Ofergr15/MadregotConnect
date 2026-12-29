import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readHiddenPaceRuns } from '@/lib/prs/hidden-pace-board';

/** The record boards' read of hidden runs: a page goes over the whole feed table, so few at a time and one read for everybody asking. Made-up data only. */
type Answer = { data: Array<{ activity_id: string }> | null; error: { code: string } | null };
interface Query { select: () => Query; not: () => Query; contains: () => Query; order: () => Query; range: (from: number) => Promise<Answer> }
const PAGE = 1000;
let waiting: Array<{ from: number; give: (a: Answer) => void }>;
let most: number;

const db = {
  from: () => {
    const q: Query = {
      select: () => q, not: () => q, contains: () => q, order: () => q,
      range: (from: number) => new Promise<Answer>((give) => {
        waiting.push({ from, give });
        most = Math.max(most, waiting.length);
      }),
    };
    return q;
  },
};
const read = (viewer: Parameters<typeof readHiddenPaceRuns>[1] = { athleteId: 'me' }) => readHiddenPaceRuns(db as never, viewer);
const tick = () => new Promise((r) => { setTimeout(r, 0); });
const rows = (from: number, n: number): Answer => ({ data: Array.from({ length: n }, (_, i) => ({ activity_id: `run-${from + i}` })), error: null });
const answerNext = (a: (from: number) => Answer) => { const w = waiting.shift()!; w.give(a(w.from)); };

beforeEach(() => { waiting = []; most = 0; vi.restoreAllMocks(); });

describe('hidden runs for the record boards', () => {
  it('two pages at a time', async () => {
    const got = read();
    for (let i = 0; i < 40; i++) {
      await tick();
      if (!waiting.length) break;
      answerNext((from) => rows(from, from < 5 * PAGE ? PAGE : 0));
    }
    expect((await got)?.size).toBe(5 * PAGE);
    expect(most).toBe(2);
  });

  it('whoever asks meanwhile gets the same read, and the next one reads again', async () => {
    const both = [read(), read({ athleteId: 'other' })];
    await tick();
    expect(waiting).toHaveLength(1);
    answerNext(() => rows(0, 1));
    expect(await Promise.all(both)).toEqual([new Set(['run-0']), new Set(['run-0'])]);
    const later = read();
    await tick();
    expect(waiting).toHaveLength(1);
    answerNext(() => rows(0, 0));
    expect(await later).toEqual(new Set());
  });

  it('a failure is null for those who waited and is not kept', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const both = [read(), read()];
    await tick();
    answerNext(() => ({ data: null, error: { code: '57014' } }));
    expect(await Promise.all(both)).toEqual([null, null]);
    const later = read();
    await tick();
    answerNext(() => rows(0, 2));
    expect((await later)?.size).toBe(2);
  });

  it('a read that never ends is not waited for by those who come ten seconds later', async () => {
    const at = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    void read();
    await tick();
    waiting = [];
    at.mockReturnValue(1_010_000);
    const later = read();
    await tick();
    expect(waiting).toHaveLength(1);
    answerNext(() => rows(0, 1));
    expect((await later)?.size).toBe(1);
  });

  it('staff: nothing is read', async () => {
    expect(await read({ isStaff: true })).toEqual(new Set());
    expect(waiting).toHaveLength(0);
  });
});
