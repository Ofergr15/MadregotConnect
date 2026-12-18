import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DRY_RUN_MARK, isDeadStatus, pushDryRunTransport, setPushDryRun,
  type DryRunDevice, type DryRunTransport,
} from '@/lib/push-dry-run';

// The module's own contract: which transport is picked, and which statuses mean "gone".
// The send pipeline around it (delivery rows, pruning) is covered by pushDryRun.test.ts.

const device = (over: Partial<DryRunDevice> = {}): DryRunDevice => ({
  subscriptionId: 'sub-1', athleteId: 'athlete-1', channel: 'webpush', body: '{"title":"T"}', ...over,
});

beforeEach(() => { vi.stubEnv('PUSH_DRY_RUN', undefined); });
afterEach(() => { setPushDryRun(null); vi.unstubAllEnvs(); });

describe('pushDryRunTransport', () => {
  it('is null (the real transport) with no simulator and no env', () => {
    expect(pushDryRunTransport()).toBeNull();
  });

  it.each(['', '0', 'true', 'yes', ' 1', '11'])('PUSH_DRY_RUN=%j does not turn it on: only "1" does', (value) => {
    vi.stubEnv('PUSH_DRY_RUN', value);
    expect(pushDryRunTransport()).toBeNull();
  });

  it('PUSH_DRY_RUN=1 accepts every device on both channels', async () => {
    vi.stubEnv('PUSH_DRY_RUN', '1');
    const transport = pushDryRunTransport();
    expect(transport).not.toBeNull();
    expect(await transport!(device())).toEqual({ ok: true });
    expect(await transport!(device({ subscriptionId: 'sub-2', channel: 'apns', body: '' }))).toEqual({ ok: true });
  });

  it('reads the env on every call, not once at import', () => {
    vi.stubEnv('PUSH_DRY_RUN', '1');
    expect(pushDryRunTransport()).not.toBeNull();
    vi.stubEnv('PUSH_DRY_RUN', '0');
    expect(pushDryRunTransport()).toBeNull();
  });
});

describe('setPushDryRun', () => {
  it('hands back the simulator itself, with no env needed', () => {
    const sim: DryRunTransport = () => ({ ok: false, status: 410 });
    setPushDryRun(sim);
    expect(pushDryRunTransport()).toBe(sim);
  });

  it('the simulator wins over PUSH_DRY_RUN=1, and null falls back to the env', async () => {
    vi.stubEnv('PUSH_DRY_RUN', '1');
    const sim: DryRunTransport = async () => ({ ok: false, status: 500 });
    setPushDryRun(sim);
    expect(await pushDryRunTransport()!(device())).toEqual({ ok: false, status: 500 });

    setPushDryRun(null);
    expect(await pushDryRunTransport()!(device())).toEqual({ ok: true });
  });

  it('the last simulator set is the one used', () => {
    const first: DryRunTransport = () => ({ ok: true });
    const second: DryRunTransport = () => ({ ok: true });
    setPushDryRun(first);
    setPushDryRun(second);
    expect(pushDryRunTransport()).toBe(second);
  });

  it('null restores the real transport, and is safe when nothing was set', () => {
    setPushDryRun(null);
    expect(pushDryRunTransport()).toBeNull();
    setPushDryRun(() => ({ ok: true }));
    setPushDryRun(null);
    expect(pushDryRunTransport()).toBeNull();
  });
});

describe('isDeadStatus', () => {
  it.each([404, 410])('%i means the device is gone', (status) => {
    expect(isDeadStatus(status)).toBe(true);
  });

  // A wrong "true" here deletes a live subscription, so the near misses matter.
  it.each([0, 200, 201, 400, 401, 403, 405, 409, 411, 413, 429, 500, 503, NaN])('%d keeps the device', (status) => {
    expect(isDeadStatus(status)).toBe(false);
  });
});

describe('DRY_RUN_MARK', () => {
  it('is the prefix stored in push_deliveries.error, so it must not change', () => {
    expect(DRY_RUN_MARK).toBe('dry-run');
  });
});
