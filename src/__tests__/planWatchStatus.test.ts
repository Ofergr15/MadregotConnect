import { describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
import { EARLIER_ACCOUNT } from '@/lib/garmin/earlier-account';
import { runnerWeek } from '@/lib/plans/watch-status';

// The planner's tracking of a week's send, one runner's week (lib/plans/watch-status.ts).

const W = '2026-10-18';
const row = (date: string, status: string, at: string, extra: Record<string, unknown> = {}) =>
  ({ athlete_id: 'a', workout_date: date, status, garmin_workout_id: 'g', error_message: null, created_at: at, ...extra });
const DAYS = [0, 1, 2, 4, 5];

describe('a runner\'s week on the watch', () => {
  it('every session confirmed → ok, 5/5, a green square on each session day', () => {
    const w = runnerWeek(['2026-10-18', '2026-10-19', '2026-10-20', '2026-10-22', '2026-10-23'].map((d) => row(d, 'success', '2026-10-18T08:00:00Z')), W, DAYS);
    expect(w).toMatchObject({ state: 'ok', ok: 5, total: 5 });
    expect(w.days).toEqual(['ok', 'ok', 'ok', 'none', 'ok', 'ok', 'none']);
  });
  it('rows still pending → on the way', () => {
    const w = runnerWeek([row('2026-10-18', 'success', '2026-10-18T08:00:00Z'), row('2026-10-19', 'pending', '2026-10-18T08:00:05Z')], W, DAYS);
    expect(w.state).toBe('sending');
    expect(w.days.slice(0, 2)).toEqual(['ok', 'sending']);
  });
  it('a failure newer than the sessions is the outcome, with its reason, and the plan days go red', () => {
    const w = runnerWeek([row(W, 'failed', '2026-10-18T08:01:00Z', { error_message: '401 Unauthorized', garmin_workout_id: null })], W, DAYS);
    expect(w).toMatchObject({ state: 'failed', error: '401 Unauthorized' });
    expect(w.days).toEqual(['failed', 'failed', 'failed', 'none', 'failed', 'failed', 'none']);
  });
  it('a retry that succeeded after the failure wins', () => {
    const w = runnerWeek([row(W, 'failed', '2026-10-18T08:01:00Z'), row('2026-10-18', 'success', '2026-10-18T08:05:00Z')], W, DAYS);
    expect(w.state).toBe('ok');
  });
  it('Apple waits for the phone; superseded rows do not count', () => {
    expect(runnerWeek([row('2026-10-18', 'pending', '2026-10-18T08:00:00Z', { provider: 'apple' })], W, DAYS).state).toBe('waiting');
    expect(runnerWeek([row('2026-10-18', 'success', '2026-10-18T08:00:00Z', { superseded_at: '2026-10-18T09:00:00Z' })], W, DAYS).total).toBe(0);
  });
  it('an Apple day that passed with no confirmation is named; the state an installed app reads stays', () => {
    const apple = (date: string, extra: Record<string, unknown> = {}) => row(date, 'pending', '2026-10-18T08:00:00Z', { provider: 'apple', ...extra });
    const rows = [apple('2026-10-18', { device_confirmed_at: '2026-10-18T09:00:00Z' }), apple('2026-10-19'), apple('2026-10-20')];
    const on = (today?: string) => runnerWeek(rows, W, DAYS, undefined, today);
    // On the day itself it is still waited for.
    expect(on('2026-10-19')).toEqual(on());
    expect('unconfirmed' in on()).toBe(false);
    expect(on('2026-10-20').unconfirmed).toEqual([1]);
    expect(on('2026-10-25')).toEqual({ ...on(), unconfirmed: [1, 2] });
    expect(on('2026-10-25')).toMatchObject({ state: 'waiting', ok: 1, total: 3, days: ['ok', 'waiting', 'waiting', 'none', 'none', 'none', 'none'] });
    // It came late after all.
    const late = runnerWeek([apple('2026-10-19', { device_confirmed_at: '2026-10-21T09:00:00Z' })], W, DAYS, undefined, '2026-10-25');
    expect(late.state).toBe('ok');
    expect('unconfirmed' in late).toBe(false);
  });
  it('Garmin days that passed are never named: they have their own outcome', () => {
    expect('unconfirmed' in runnerWeek([row('2026-10-18', 'pending', '2026-10-18T08:00:00Z')], W, DAYS, undefined, '2026-10-25')).toBe(false);
  });

  it('a session only on an earlier Garmin account: its day and the week failed, until it is on this one', () => {
    const KEYS = new Set([0, 1, 2, 4, 5].map((d) => `day-${d}-part-1-single`));
    const on = (d: number, status: string, key = d, at = '2026-10-18T08:00:00Z') => row(`2026-10-${18 + d}`, status, at, { plan_id: 'p', workout_key: `day-${key}-part-1-single`, error_message: status === 'failed' ? EARLIER_ACCOUNT : null });
    const week = [on(0, 'success'), on(1, 'failed'), on(5, 'failed', 2)];
    expect(runnerWeek(week, W, DAYS, KEYS)).toMatchObject({ days: ['ok', 'failed', 'none', 'none', 'none', 'failed', 'none'], state: 'failed', error: EARLIER_ACCOUNT, ok: 1, total: 3 });
    const later = '2026-10-18T09:00:00Z';
    expect(runnerWeek([...week, on(1, 'success', 1, later), on(5, 'pending', 2, later)], W, DAYS, KEYS)).toMatchObject({ state: 'sending', error: null });
    expect(runnerWeek([...week, on(1, 'success', 1, later), on(5, 'success', 2, later)], W, DAYS, KEYS)).toMatchObject({ state: 'ok', ok: 3, total: 3 });
    // A session that is not in the plan any more is nothing to send again.
    expect(runnerWeek([on(0, 'success'), on(1, 'failed')], W, DAYS, new Set(['day-0-part-1-single'])).state).toBe('ok');
  });
});
