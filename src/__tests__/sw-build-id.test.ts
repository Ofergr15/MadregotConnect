import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUILD_ID_MESSAGE,
  BUILD_ID_TIMEOUT_MS,
  askBuildId,
  isNewerBuild,
  isRunningBuild,
  pageBuildId,
  type BuildIdTarget,
} from '@/lib/sw-build-id';

/**
 * The protocol edges of lib/sw-build-id.ts: what is sent, what counts as an answer,
 * and which answer wins. The banner rule itself is covered in swBuildId.test.ts.
 */

type Port = { postMessage: (m: unknown) => void };

/** A worker that hands its reply port to the test. */
const workerWith = (onAsk: (port: Port, message: unknown) => void): BuildIdTarget => ({
  postMessage: (message, transfer) => onAsk(transfer[0] as Port, message),
});

const replying = (data: unknown) => workerWith((port) => port.postMessage(data));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('askBuildId', () => {
  it('sends the agreed message once, with one port to answer on', async () => {
    const postMessage = vi.fn((_message: unknown, transfer: unknown[]) => {
      (transfer[0] as Port).postMessage({ buildId: 'aaaa1111' });
    });
    await expect(askBuildId({ postMessage })).resolves.toBe('aaaa1111');
    expect(postMessage).toHaveBeenCalledTimes(1);
    const [message, transfer] = postMessage.mock.calls[0];
    // The literal, not the constant: workers already installed on phones know this string.
    expect(message).toEqual({ type: 'MC_BUILD_ID' });
    expect(transfer).toHaveLength(1);
    expect(transfer[0]).toBeInstanceOf(MessagePort);
  });

  it('keeps two simultaneous answers apart, even when they arrive in reverse', async () => {
    const ports: Port[] = [];
    const hold = workerWith((port) => { ports.push(port); });
    const controller = askBuildId(hold);
    const candidate = askBuildId(hold);
    ports[1].postMessage({ buildId: 'new22222' });
    ports[0].postMessage({ buildId: 'old11111' });
    await expect(Promise.all([controller, candidate])).resolves.toEqual(['old11111', 'new22222']);
  });

  it.each([
    ['null data', null],
    ['undefined data', undefined],
    ['a bare string', 'aaaa1111'],
    ['no buildId', { type: BUILD_ID_MESSAGE }],
    ['a numeric buildId', { buildId: 42 }],
    ['an empty buildId', { buildId: '' }],
  ])('resolves null at once for a malformed reply: %s', async (_name, data) => {
    // Timers are frozen, so only the reply itself can settle this, never the timeout.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await expect(askBuildId(replying(data))).resolves.toBeNull();
  });

  it('keeps the first answer when a worker replies twice', async () => {
    const twice = workerWith((port) => {
      port.postMessage({ buildId: 'first111' });
      port.postMessage({ buildId: 'second22' });
    });
    await expect(askBuildId(twice)).resolves.toBe('first111');
  });

  it('waits the full default timeout for a silent worker, and no longer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const settled = vi.fn();
    void askBuildId(workerWith(() => {})).then(settled);
    await vi.advanceTimersByTimeAsync(BUILD_ID_TIMEOUT_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('resolves null at once, not after the timeout, when postMessage throws', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const redundant = workerWith(() => { throw new Error('InvalidStateError'); });
    await expect(askBuildId(redundant)).resolves.toBeNull();
  });
});

describe('build comparisons', () => {
  it('treats an empty id as unknown, never as a match', () => {
    expect(isNewerBuild('', '')).toBe(true);
    expect(isRunningBuild('', '')).toBe(false);
  });

  it('matches exactly: a prefix or another case is a different build', () => {
    expect(isNewerBuild('aaaa1111', 'aaaa')).toBe(true);
    expect(isRunningBuild('aaaa', 'aaaa1111')).toBe(false);
    expect(isRunningBuild('AAAA1111', 'aaaa1111')).toBe(false);
  });
});

describe('pageBuildId', () => {
  it('prefers the deploy id over the version', () => {
    vi.stubEnv('NEXT_PUBLIC_BUILD_ID', 'aaaa1111');
    expect(pageBuildId('9.9.9')).toBe('aaaa1111');
  });

  it('falls back to the version when the deploy id is empty', () => {
    vi.stubEnv('NEXT_PUBLIC_BUILD_ID', '');
    expect(pageBuildId('9.9.9')).toBe('9.9.9');
  });
});
