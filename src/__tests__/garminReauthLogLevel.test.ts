// native#322: a refused Garmin token refresh (ClientAuthorizationException, Q-192) is handled by the
// cron passes (needs-reauth flag), but garmin-connect printed it with console.error first, which
// paged Sentry. That one line is now a warning; every other console.error is unchanged.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { HttpClient } = require('garmin-connect/dist/common/HttpClient') as {
  HttpClient: new (url: unknown) => { handleHttpError(res: { status: number; statusText: string; data: unknown }): never };
};
import { installGarminLibraryLogLevel, refusedRefreshStatus } from '@/lib/garmin/library-log';

const refusedLine = 'ERROR: (500), Internal Server Error, {"message":"ClientAuthorizationException: OAuth consumer not authorized"}';

describe('refusedRefreshStatus', () => {
  it('matches only garmin-connect\'s HTTP error line carrying ClientAuthorization', () => {
    expect(refusedRefreshStatus([refusedLine])).toBe('500');
    expect(refusedRefreshStatus(['ERROR: (503), Service Unavailable, "upstream"'])).toBeNull();
    expect(refusedRefreshStatus(['Activity sync error:', new Error('ClientAuthorizationException')])).toBeNull();
    expect(refusedRefreshStatus(['ClientAuthorizationException'])).toBeNull();
    expect(refusedRefreshStatus([new Error(refusedLine)])).toBeNull();
    expect(refusedRefreshStatus([])).toBeNull();
  });
});

describe('installGarminLibraryLogLevel', () => {
  let error: ReturnType<typeof vi.fn>;
  let warn: ReturnType<typeof vi.spyOn>;
  let undo: () => void;
  const realError = console.error;

  beforeEach(() => {
    error = vi.fn();
    console.error = error as unknown as typeof console.error;
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    undo = installGarminLibraryLogLevel();
  });
  afterEach(() => {
    undo();
    console.error = realError;
    warn.mockRestore();
  });

  it('the real library line for a refused refresh logs as a warning, status only, and still throws', () => {
    const client = new HttpClient({});
    expect(() => client.handleHttpError({
      status: 500, statusText: 'Internal Server Error',
      data: { message: 'ClientAuthorizationException: OAuth consumer not authorized' },
    })).toThrow(/ClientAuthorizationException/);
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0].join(' ')).toContain('HTTP 500');
    expect(warn.mock.calls[0].join(' ')).not.toContain('OAuth consumer');
  });

  it('any other library HTTP error, and our own error lines, stay at error level', () => {
    const client = new HttpClient({});
    expect(() => client.handleHttpError({ status: 503, statusText: 'Service Unavailable', data: 'slow' })).toThrow();
    console.error('Activity sync error:', new Error('boom'));
    expect(error).toHaveBeenCalledTimes(2);
    expect(warn).not.toHaveBeenCalled();
  });

  it('installs once; the undo restores console.error', () => {
    const wrapped = console.error;
    expect(installGarminLibraryLogLevel()).toBeTypeOf('function');
    expect(console.error).toBe(wrapped);
    undo();
    expect(console.error).toBe(error);
    undo = installGarminLibraryLogLevel();
  });

  it('server start installs it after the 5xx capture, so it is the outermost wrapper', () => {
    const src = readFileSync(join(__dirname, '..', 'instrumentation.ts'), 'utf8');
    const capture = src.indexOf('installCapture5xx()');
    const garmin = src.indexOf('installGarminLibraryLogLevel()');
    expect(capture).toBeGreaterThan(0);
    expect(garmin).toBeGreaterThan(capture);
  });
});
