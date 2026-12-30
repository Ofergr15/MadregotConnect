import { describe, expect, it } from 'vitest';
import { deliveryStates, retryHintOf, stateOf, PENDING_STALE_MS } from '@/lib/watch/delivery-state';

const NOW = Date.parse('2026-12-30T12:00:00Z');
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();
const row = (status: string, minAgo: number, extra: object = {}) => ({ workout_date: '2026-12-31', status, created_at: at(minAgo), ...extra });

describe('delivery state of a workout', () => {
  it('pending while a fresh send has not come back', () => {
    expect(stateOf([row('pending', 5)], NOW)).toEqual({ state: 'pending', at: at(5) });
  });
  it('a send pending over an hour is failed, resend', () => {
    expect(stateOf([row('pending', PENDING_STALE_MS / 60_000 + 1)], NOW)).toMatchObject({ state: 'failed', retry: 'resend' });
  });
  it('received on success; confirmed when a run was stamped', () => {
    expect(stateOf([row('success', 5)], NOW)).toEqual({ state: 'received', at: at(5) });
    expect(stateOf([row('success', 5, { device_confirmed_at: at(1) })], NOW)).toMatchObject({ state: 'received', confirmed: true });
  });
  it('the newest row decides; a failure after a success says the earlier one is still there', () => {
    expect(stateOf([row('success', 60), row('failed', 5, { error_message: 'Garmin 401 unauthorized' })], NOW))
      .toEqual({ state: 'failed', at: at(5), retry: 'reconnect_garmin', earlierReceived: true });
    expect(stateOf([row('failed', 60), row('success', 5)], NOW)?.state).toBe('received');
  });
  it('retry hints, and the raw error text never in the answer', () => {
    expect(retryHintOf('HTTP 429 too many requests')).toBe('try_later');
    expect(retryHintOf('something odd')).toBe('resend');
    expect(JSON.stringify(stateOf([row('failed', 5, { error_message: 'secret detail' })], NOW))).not.toContain('secret');
  });
  it('nothing for no rows; a day with two workouts is answered by key', () => {
    expect(stateOf([], NOW)).toBeNull();
    const rows = [row('success', 10, { workout_key: 'a' }), row('failed', 5, { workout_key: 'b' }), row('success', 20, { workout_key: 'main' })];
    const r = deliveryStates(rows, new Map([['2026-12-31', new Set(['a', 'b'])]]), NOW);
    expect(r.byKey.get('2026-12-31|a')?.state).toBe('received');
    expect(r.byKey.get('2026-12-31|b')?.state).toBe('failed');
    expect(r.byDate.get('2026-12-31')?.state).toBe('received');
  });
});
