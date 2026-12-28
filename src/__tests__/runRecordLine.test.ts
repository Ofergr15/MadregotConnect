import { describe, expect, it, vi } from 'vitest';
import type { PrOverride } from '@/lib/prs/overrides';

vi.mock('server-only', () => ({}));
const { mayHoldRecord, readRecordLine, recordBefore, recordLineOf } = await import('@/lib/prs/run-record-line');

// Question 29: the one line about a record on the run page. Made-up runs only.
const RUN = { id: 'run', activity_type: 'running', start_time: '2026-12-16T18:30:00', distance: 5020, duration: 1273 };
const at = (activityId: string, date: string, seconds: number) => ({ activityId, date, seconds, activityName: null });
const OLD = at('old', '2026-06-01T07:00:00', 1300);
const MINE = at('run', RUN.start_time, 1268);
const NEXT = at('next', '2026-12-20T07:00:00', 1240);
const stated = (p: Partial<PrOverride>): PrOverride => ({ bucketKey: '5k', seconds: null, achievedOn: null, note: null, hidden: false, ...p });
type P = Parameters<typeof recordLineOf>[0];
const line = (p: Partial<P>) => recordLineOf({ run: RUN, breaks: { '5k': [OLD, MINE] }, excluded: new Map(), stated: [], newer: false, tellStated: true, ...p });
const IS = [{ bucket: '5k', seconds: 1268, current: true }];
const WAS = [{ bucket: '5k', seconds: 1268, current: false }];

describe('the record line of a run', () => {
  it('the last break is the record, an earlier one was the record, an ordinary run has nothing', () => {
    expect(line({})).toEqual(IS);
    expect(line({ breaks: { '5k': [OLD, MINE, NEXT] } })).toEqual(WAS);
    expect(line({ breaks: { '5k': [OLD, NEXT] } })).toEqual([]);
  });
  it('two distances in one run, in the order of the table', () => {
    const run = { ...RUN, distance: 10050, duration: 2690 };
    const got = line({ run, breaks: { '10k': [at('run', RUN.start_time, 2684)], '5k': [MINE, NEXT] } });
    expect(got).toEqual([...WAS, { bucket: '10k', seconds: 2684, current: true }]);
  });
  it('a run the watch did not measure, a ride and a short run: never, whatever the table says', () => {
    for (const activity_type of ['treadmill_running', 'virtual_run', 'indoor_running', 'cycling']) {
      expect(line({ run: { ...RUN, activity_type } })).toEqual([]);
    }
    expect(mayHoldRecord({ ...RUN, distance: 4900 })).toBe(false);
    expect(mayHoldRecord({ ...RUN, duration: 0 })).toBe(false);
  });
  it('taken out of this record, or of all: nothing. The better run taken out: this one is the record again', () => {
    expect(line({ excluded: new Map([['run', new Set(['5k'])]]) })).toEqual([]);
    expect(line({ excluded: new Map([['run', new Set(['*'])]]) })).toEqual([]);
    expect(line({ breaks: { '5k': [OLD, MINE, NEXT] }, excluded: new Map([['next', new Set(['5k'])]]) })).toEqual(IS);
  });

  describe('a time the runner stated', () => {
    it('hid the distance: nothing', () => { expect(line({ stated: [stated({ hidden: true })] })).toEqual([]); });
    it('the same day: this run, with the corrected time', () => {
      expect(line({ stated: [stated({ seconds: 1275, achievedOn: '2026-12-16' })] })).toEqual([{ bucket: '5k', seconds: 1275, current: true }]);
    });
    it('faster, later or with no day: it was the record', () => {
      expect(line({ stated: [stated({ seconds: 1200, achievedOn: '2026-12-22' })] })).toEqual(WAS);
      expect(line({ stated: [stated({ seconds: 1200 })] })).toEqual(WAS);
    });
    it('faster and from before this run: it broke nothing', () => {
      expect(line({ stated: [stated({ seconds: 1200, achievedOn: '2025-03-01' })] })).toEqual([]);
    });
    it('slower than this run: they say its time is wrong', () => {
      expect(line({ stated: [stated({ seconds: 1290, achievedOn: '2025-03-01' })] })).toEqual([]);
    });
    it('one nobody could run is not counted, and another distance says nothing here', () => {
      expect(line({ stated: [stated({ seconds: 300 })] })).toEqual(IS);
      expect(line({ stated: [stated({ bucketKey: '10k', hidden: true })] })).toEqual(IS);
    });
    it('while it may wait for approval, a teammate is told nothing at that distance', () => {
      expect(line({ tellStated: false, stated: [stated({ seconds: 1200 })] })).toEqual([]);
      expect(line({ tellStated: false })).toEqual(IS);
    });
  });

  describe('a run newer than the table', () => {
    const newer = (p: Partial<P>) => line({ newer: true, breaks: { '5k': [OLD] }, ...p });
    it('faster than the record: it is the record', () => { expect(newer({})).toEqual(IS); });
    it('not faster, or equal: nothing', () => {
      expect(newer({ breaks: { '5k': [at('old', OLD.date, 1268)] } })).toEqual([]);
      expect(newer({ breaks: { '5k': [at('old', OLD.date, 1200)] } })).toEqual([]);
    });
    it('faster than a person runs: nothing', () => { expect(newer({ run: { ...RUN, duration: 600 } })).toEqual([]); });
    it('the first time at a distance is a record, but not of a runner the table does not have', () => {
      expect(newer({ breaks: { '5k': [], '10k': [at('ten', OLD.date, 2800)] } })).toEqual(IS);
      expect(newer({ breaks: {} })).toEqual([]);
    });
    it('the table knows it, or cannot be asked: nothing is worked out', () => { expect(newer({ newer: false })).toEqual([]); });
  });
});

describe('the record before this run', () => {
  const FIRST = at('first', '2026-01-01T07:00:00', 1400);
  const before = (p: Partial<Parameters<typeof recordBefore>[0]>) => recordBefore({ runId: 'run', bucket: '5k', list: [FIRST, OLD, MINE], excluded: new Map(), stated: [], ...p })?.seconds ?? null;
  it('the one right before it, whatever came after', () => {
    expect(before({})).toBe(1300);
    expect(before({ list: [OLD, MINE, NEXT] })).toBe(1300);
    expect(before({ list: [MINE, NEXT] })).toBeNull();
    expect(before({ list: [] })).toBeNull();
  });
  it('a run newer than the table is held against the last one', () => { expect(before({ list: [FIRST, OLD] })).toBe(1300); });
  it('taken out since: none, and not the one before it', () => {
    expect(before({ excluded: new Map([['old', new Set(['5k'])]]) })).toBeNull();
    expect(before({ excluded: new Map([['old', new Set(['10k'])]]) })).toBe(1300);
  });
  it('a stated time at this distance: none; at another: as it is', () => {
    expect(before({ stated: [stated({ seconds: 1250 })] })).toBeNull();
    expect(before({ stated: [stated({ bucketKey: '10k', seconds: 2600 })] })).toBe(1300);
  });
});

describe('readRecordLine', () => {
  const HAD = [{ ...IS[0], previous: { seconds: 1300 } }];
  type Answer = { data: unknown; error: unknown };
  const db = (tables: Record<string, Answer>, asked: string[] = []) => ({
    from: (t: string) => {
      asked.push(t);
      const b: Record<string, unknown> = { then: (ok: (v: Answer) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(tables[t] ?? { data: [], error: null }).then(ok, bad) };
      for (const m of ['select', 'eq', 'neq', 'gte', 'limit']) b[m] = () => b;
      return b;
    },
  }) as never;
  const snapshot = (computedAt: string, list = [OLD]) => ({ computedAt, buckets: [], athleteCount: 1, breaks: { '5k': { me: list } } });
  const ask = (d: never, s: ReturnType<typeof snapshot> | null, publicOnly = false) => readRecordLine(d, { run: RUN, athleteId: 'me', snapshot: s, publicOnly });
  const BEFORE = '2026-12-16T12:00:00.000Z';

  it('no table, or a read that failed: null, so nothing is said', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await ask(db({}), null)).toBeNull();
    const failed = { data: null, error: { code: '57014', message: 'timeout' } };
    expect(await ask(db({ athlete_pr_exclusions: failed }), snapshot(BEFORE))).toBeNull();
    expect(await ask(db({ athlete_pr_overrides: failed }), snapshot(BEFORE))).toBeNull();
  });
  it('a run after the table: told at once, unless another run came too, that was not read, or only public results are told', async () => {
    expect(await ask(db({}), snapshot(BEFORE))).toEqual(HAD);
    expect(await ask(db({ athlete_activities: { data: [{ id: 'x' }], error: null } }), snapshot(BEFORE))).toEqual([]);
    expect(await ask(db({ athlete_activities: { data: null, error: { message: 'x' } } }), snapshot(BEFORE))).toEqual([]);
    expect(await ask(db({}), snapshot(BEFORE), true)).toEqual([]);
  });
  it('an old run never reads the runner\'s runs', async () => {
    const asked: string[] = [];
    expect(await ask(db({}, asked), snapshot('2026-12-27T12:00:00.000Z', [OLD, MINE]))).toEqual(HAD);
    expect(asked.sort()).toEqual(['athlete_pr_exclusions', 'athlete_pr_overrides']);
  });
  it('a teammate whose table lacks the earlier run: the line without it', async () => {
    const s = (list: typeof OLD[]) => snapshot('2026-12-27T12:00:00.000Z', list);
    const told = async (ids: string[]) => new Set(ids);
    const mate = (list: typeof OLD[]) => readRecordLine(db({}), { run: RUN, athleteId: 'me', snapshot: s(list), publicOnly: false, teammate: { whole: s([OLD, MINE]), told } });
    expect(await mate([OLD, MINE])).toEqual(HAD);
    expect(await mate([at('first', '2026-01-01T07:00:00', 1400), MINE])).toEqual(IS);
  });
  it('a runner who is not in the table (under 21, a test account): nothing', async () => {
    expect(await readRecordLine(db({}), { run: RUN, athleteId: 'other', snapshot: snapshot(BEFORE), publicOnly: false })).toEqual([]);
  });
});
