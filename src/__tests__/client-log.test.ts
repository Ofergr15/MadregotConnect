import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logClient } from '@/lib/client-log';

// logClient is a fire-and-forget breadcrumb: it must POST the event to
// /api/client-log and must never throw or reject, whatever fetch does.

describe('logClient', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-04T05:06:07.890Z'));
    fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('POSTs JSON to /api/client-log with the event, data and an ISO timestamp', () => {
    logClient('push_opt_in', { step: 2, granted: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/client-log');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual({
      event: 'push_opt_in',
      data: { step: 2, granted: true },
      ts: '2026-03-04T05:06:07.890Z',
    });
  });

  it('omits data from the body when none is given', () => {
    logClient('opened');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toEqual({ event: 'opened', ts: '2026-03-04T05:06:07.890Z' });
    expect('data' in body).toBe(false);
  });

  it('keeps an empty data object and an empty event name as given', () => {
    logClient('', {});
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      event: '',
      data: {},
      ts: '2026-03-04T05:06:07.890Z',
    });
  });

  it('passes nested and unicode data through unchanged', () => {
    const data = { label: 'הרשמה להתראות', nested: { list: [1, null, 'x'] } };
    logClient('step', data);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).data).toEqual(data);
  });

  it('returns undefined synchronously (does not hand back the fetch promise)', () => {
    expect(logClient('x')).toBeUndefined();
  });

  it('swallows a rejected fetch (no unhandled rejection)', async () => {
    const rejection = Promise.reject(new Error('offline'));
    const catchSpy = vi.spyOn(rejection, 'catch');
    fetchMock.mockReturnValue(rejection);

    expect(() => logClient('x')).not.toThrow();
    expect(catchSpy).toHaveBeenCalledTimes(1);
    // The handler attached by logClient resolves the chain rather than rethrowing.
    const handler = catchSpy.mock.calls[0][0] as (e: unknown) => unknown;
    expect(handler(new Error('offline'))).toBeUndefined();
  });

  it('swallows a synchronous throw from fetch itself', () => {
    fetchMock.mockImplementation(() => {
      throw new TypeError('fetch is not a function');
    });
    expect(() => logClient('x', { a: 1 })).not.toThrow();
  });

  it('swallows data that cannot be serialised (circular reference)', () => {
    const data: Record<string, unknown> = {};
    data.self = data;
    expect(() => logClient('x', data)).not.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('swallows data whose serialisation throws (BigInt)', () => {
    expect(() => logClient('x', { n: BigInt(1) })).not.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not throw when fetch is missing entirely', () => {
    vi.stubGlobal('fetch', undefined);
    expect(() => logClient('x')).not.toThrow();
  });
});
