import { describe, expect, it, vi } from 'vitest';
import { mayViewHrTrace, readHrTracePublic } from '@/lib/athletes/hr-trace-privacy';

describe('mayViewHrTrace', () => {
  it('always shows the runner and staff their own trace', () => {
    expect(mayViewHrTrace({ isSelfOrStaff: true, runnerAllows: false, hiddenOnThisRun: true })).toBe(true);
  });
  it('shows teammates the line only while the runner allows it and this run does not hide it', () => {
    expect(mayViewHrTrace({ isSelfOrStaff: false, runnerAllows: true, hiddenOnThisRun: false })).toBe(true);
    expect(mayViewHrTrace({ isSelfOrStaff: false, runnerAllows: false, hiddenOnThisRun: false })).toBe(false);
    expect(mayViewHrTrace({ isSelfOrStaff: false, runnerAllows: true, hiddenOnThisRun: true })).toBe(false);
    expect(mayViewHrTrace({ isSelfOrStaff: false, runnerAllows: 'unread', hiddenOnThisRun: false })).toBe(false);
  });
});

describe('readHrTracePublic', () => {
  const read = (answer: () => unknown) => {
    const q = { select: () => q, eq: () => q, maybeSingle: async () => answer() };
    return readHrTracePublic({ from: () => q } as never, 'a1');
  };
  it.each([
    ['on', { data: { hr_trace_public: true }, error: null }, true],
    ['off', { data: { hr_trace_public: false }, error: null }, false],
    ['never set', { data: { hr_trace_public: null }, error: null }, true],
    ['no column yet (147)', { data: null, error: { code: '42703' } }, true],
    ['no column yet, as PostgREST says it', { data: null, error: { code: 'PGRST204' } }, true],
  ])('%s', async (_n, answer, shown) => { expect(await read(() => answer)).toBe(shown); });
  it.each([
    ['an error', () => ({ data: null, error: { code: '57014', message: 'timeout' } })],
    ['no answer', () => { throw new TypeError('offline'); }],
  ])('%s: not read, and never "on"', async (_n, answer) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await read(answer)).toBe('unread');
  });
});
