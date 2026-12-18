import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { withTimeout, TimeoutError } from '@/lib/with-timeout';

// Edge cases of lib/with-timeout.ts; withTimeout.test.ts holds the basic three.

/** A promise settled by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('TimeoutError', () => {
  it('is an Error that names the operation and the limit', () => {
    const err = new TimeoutError('getSession', 8_000);
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(TimeoutError);
    expect(err.name).toBe('TimeoutError');
    expect(err.message).toBe('getSession timed out after 8000ms');
  });
});

describe('withTimeout', () => {
  it('passes through a value that arrives just before the limit', async () => {
    const work = deferred<string>();
    const result = withTimeout(work.promise, 100);
    await vi.advanceTimersByTimeAsync(99);
    work.resolve('in time');
    await expect(result).resolves.toBe('in time');
  });

  it.each([undefined, null, 0, '', false])('treats the falsy value %s as a result', async (value) => {
    await expect(withTimeout(Promise.resolve(value), 100)).resolves.toBe(value);
  });

  it('rejects with the original reason, not a copy', async () => {
    const reason = { code: 'synthetic' };
    await expect(withTimeout(Promise.reject(reason), 100)).rejects.toBe(reason);
  });

  it('stays pending until exactly the limit, then rejects', async () => {
    const onReject = vi.fn();
    const result = withTimeout(new Promise<never>(() => {}), 100, 'auth').catch(onReject);
    await vi.advanceTimersByTimeAsync(99);
    expect(onReject).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(onReject.mock.calls[0][0]).toBeInstanceOf(TimeoutError);
    expect(onReject.mock.calls[0][0].message).toBe('auth timed out after 100ms');
  });

  it('labels the error "operation" when no label is given', async () => {
    const check = expect(withTimeout(new Promise<never>(() => {}), 10)).rejects.toThrow(
      'operation timed out after 10ms',
    );
    await vi.advanceTimersByTimeAsync(10);
    await check;
  });

  it('with a limit of 0, a settled promise still wins and a pending one times out', async () => {
    await expect(withTimeout(Promise.resolve('ready'), 0)).resolves.toBe('ready');
    const check = expect(withTimeout(new Promise<never>(() => {}), 0)).rejects.toBeInstanceOf(TimeoutError);
    await vi.advanceTimersByTimeAsync(0);
    await check;
  });

  it('leaves no timer behind after success or failure', async () => {
    const ok = deferred<number>();
    const bad = deferred<number>();
    const okResult = withTimeout(ok.promise, 60_000);
    const badCheck = expect(withTimeout(bad.promise, 60_000)).rejects.toThrow('boom');
    expect(vi.getTimerCount()).toBe(2);
    ok.resolve(1);
    bad.reject(new Error('boom'));
    await okResult;
    await badCheck;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores work that settles after the timeout', async () => {
    const lateValue = deferred<string>();
    const lateError = deferred<string>();
    const checks = [lateValue, lateError].map((work) =>
      expect(withTimeout(work.promise, 50)).rejects.toBeInstanceOf(TimeoutError));
    await vi.advanceTimersByTimeAsync(50);
    await Promise.all(checks);
    // A late rejection must not surface as unhandled: vitest fails the run if it does.
    lateValue.resolve('too late');
    lateError.reject(new Error('too late'));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('times concurrent calls independently', async () => {
    const slow = deferred<string>();
    const slowResult = withTimeout(slow.promise, 200, 'slow');
    const fastCheck = expect(withTimeout(new Promise<never>(() => {}), 50, 'fast')).rejects.toThrow(
      'fast timed out after 50ms',
    );
    await vi.advanceTimersByTimeAsync(50);
    await fastCheck;
    slow.resolve('done');
    await expect(slowResult).resolves.toBe('done');
  });
});
