import { describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
import { EARLIER_ACCOUNT } from '@/lib/garmin/earlier-account';
import { INTERRUPTED, STALE_MS } from '@/lib/day-session/watch-status';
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

  it('a Garmin session still pending past the limit was cut off: its day and the week failed, with the reason', () => {
    const at = '2026-10-18T08:00:00Z', t0 = Date.parse(at);
    const rows = [row('2026-10-18', 'success', at), row('2026-10-19', 'pending', at), row('2026-10-20', 'pending', at, { provider: 'apple' })];
    const on = (now?: number, list = rows) => runnerWeek(list, W, DAYS, undefined, undefined, now);
    // Up to the limit, and for a caller that gives no time, as before.
    expect(on(t0 + STALE_MS)).toEqual(on());
    expect(on()).toMatchObject({ state: 'sending', error: null });
    expect(on(t0 + STALE_MS + 1)).toMatchObject({ state: 'failed', error: INTERRUPTED, ok: 1, total: 3, days: ['ok', 'failed', 'waiting', 'none', 'none', 'none', 'none'], at });
    // A new send is on its way: the week is not called failed while it runs.
    const later = new Date(t0 + STALE_MS).toISOString();
    expect(on(t0 + STALE_MS + 1, [...rows, row('2026-10-22', 'pending', later)]).state).toBe('sending');
    expect(on(t0 + STALE_MS + 1, [...rows, row('2026-10-19', 'pending', later)]).days[1]).toBe('sending');
    // Garmin's own answer stays the reason.
    expect(on(t0 + STALE_MS + 1, [...rows, row('2026-10-19', 'failed', later, { error_message: '401' })])).toMatchObject({ state: 'failed', error: '401' });
  });
  it('an iPhone that has not collected its week is never cut off', () => {
    expect(runnerWeek([row('2026-10-19', 'pending', '2026-10-18T08:00:00Z', { provider: 'apple' })], W, DAYS, undefined, undefined, Date.parse('2026-10-25T00:00:00Z')).state).toBe('waiting');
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

  describe('two workouts on one day', () => {
    const at = '2026-10-18T08:00:00Z', later = '2026-10-18T09:00:00Z', late = Date.parse(later) + STALE_MS + 1;
    const [AM, PM] = ['day-1-part-1-morning', 'day-1-part-2-evening'];
    const due = [{ day: 1, key: AM }, { day: 1, key: PM }, { day: 2, key: 'day-2-part-1-single' }];
    const on = (key: string, status: string, when = at, extra: Record<string, unknown> = {}) => row(key.startsWith('day-1') ? '2026-10-19' : '2026-10-20', status, when, { workout_key: key, ...extra });
    const rest = on('day-2-part-1-single', 'success', later);
    const read = (rows: ReturnType<typeof row>[], open = '2026-10-18', now = late) => runnerWeek(rows, W, [1, 2], undefined, open, now, { open, due });

    it('the day is as the worse of them: cut off, refused, or on its way', () => {
      expect(read([on(AM, 'success'), on(PM, 'success'), rest])).toMatchObject({ state: 'ok', ok: 2, total: 2 });
      expect(read([on(AM, 'success'), on(PM, 'pending'), rest])).toMatchObject({ state: 'failed', error: INTERRUPTED, ok: 1, total: 2, days: ['none', 'failed', 'ok', 'none', 'none', 'none', 'none'] });
      expect(read([on(AM, 'success'), on(PM, 'failed', at, { error_message: '429' }), rest])).toMatchObject({ state: 'failed', error: '429', ok: 1, total: 2 });
      expect(read([on(AM, 'success'), on(PM, 'pending', later), rest], '2026-10-18', Date.parse(later))).toMatchObject({ state: 'sending', error: null });
      // Garmin refused to create it: only the note of the day says so.
      const note = row('2026-10-19', 'failed', at, { garmin_workout_id: null, error_message: '503' });
      expect(read([on(AM, 'success'), note, rest])).toMatchObject({ state: 'failed', error: '503', ok: 1 });
      // While that failure is the last thing that happened, the day says so too.
      expect(read([on(AM, 'success'), { ...note, created_at: later }])).toMatchObject({ state: 'failed', error: '503', ok: 0 });
      // The order of the rows says nothing.
      expect(read([on(PM, 'pending'), on(AM, 'success'), rest]).days[1]).toBe('failed');
    });
    it('not for a copy of one that arrived, nor for what is not in their week, and not when the rows do not say which', () => {
      for (const rows of [
        [on(AM, 'success'), on(AM, 'pending', later), on(PM, 'success')],
        [on(AM, 'success'), on(PM, 'failed'), on(PM, 'success', later)],
        [on(AM, 'success'), on(PM, 'success'), on('day-1-part-3-main', 'pending')],
        [on(AM, 'success'), on(PM, 'success'), on('day-1-part-3-main', 'failed')],
        [row('2026-10-19', 'success', at), row('2026-10-19', 'pending', at)],
      ]) expect(read([...rows, rest])).toMatchObject({ state: 'ok', ok: 2, total: 2, error: null });
    });
    it('old rows that do not say which workout they are: a note of the day says nothing beside them', () => {
      const note = row('2026-10-19', 'failed', at, { garmin_workout_id: null, error_message: '503' });
      const w = read([row('2026-10-19', 'success', at), note, rest], '2026-10-20');
      expect(w).toMatchObject({ state: 'ok', ok: 2, total: 2, error: null });
      expect('passedFailed' in w).toBe(false);
    });
    it('a workout that was moved and arrived: what is left of it on its old day is no failure', () => {
      const moved = row('2026-10-23', 'success', later, { workout_key: PM, plan_id: 'p' });
      expect(read([on(AM, 'success'), on(PM, 'pending'), moved, rest])).toMatchObject({ state: 'ok', ok: 3, total: 3, days: ['none', 'ok', 'ok', 'none', 'none', 'ok', 'none'] });
      expect(read([on(PM, 'pending'), moved, rest]).days[1]).toBe('none');
      // Cut off on the new day, while the old copy stands: the move did not arrive.
      expect(read([on(AM, 'success'), on(PM, 'success'), { ...moved, status: 'pending' }, rest], '2026-10-18', late)).toMatchObject({ state: 'failed', error: INTERRUPTED });
    });
    it('one that was never sent is named, and the day keeps its workout', () => {
      const w = read([on(AM, 'success'), rest]);
      expect(w).toMatchObject({ state: 'ok', ok: 2, total: 2, missing: [1] });
      expect(w.days[1]).toBe('ok');
    });
  });

  describe('a day that is over', () => {
    const at = '2026-10-18T08:00:00Z', later = '2026-10-19T09:00:00Z', now = Date.parse(later) + STALE_MS + 1;
    const key = (d: number) => `day-${d}-part-1-single`;
    const on = (d: number, status: string, when = at, extra: Record<string, unknown> = {}) => row(`2026-10-${18 + d}`, status, when, { workout_key: key(d), ...extra });
    const read = (rows: ReturnType<typeof row>[], open: string, days = [0, 1, 2]) => runnerWeek(rows, W, days, undefined, open, now, { open, due: days.map((day) => ({ day, key: key(day) })) });

    it('cut off: decides the week until it is over, then it is named and the other days decide', () => {
      const rows = [on(0, 'pending'), on(1, 'success', later), on(2, 'success', later)];
      expect(read(rows, '2026-10-18')).toMatchObject({ state: 'failed', error: INTERRUPTED, ok: 2, total: 3 });
      expect('passedFailed' in read(rows, '2026-10-18')).toBe(false);
      expect(read(rows, '2026-10-19')).toMatchObject({ state: 'ok', error: null, ok: 2, total: 2, passedFailed: [0], days: ['failed', 'ok', 'ok', 'none', 'none', 'none', 'none'] });
      expect(read([on(0, 'pending'), on(1, 'pending', later), on(2, 'success', later)], '2026-10-19')).toMatchObject({ state: 'failed', passedFailed: [0], ok: 1, total: 2 });
      expect(read([on(0, 'pending'), on(1, 'pending', at, { provider: 'apple' }), on(2, 'success', later)], '2026-10-19')).toMatchObject({ state: 'waiting', passedFailed: [0] });
    });
    it('the send was cut there and never came to the days ahead: still a failure, until they are sent', () => {
      expect(read([on(0, 'pending')], '2026-10-19')).toMatchObject({ state: 'failed', error: INTERRUPTED, passedFailed: [0], missing: [1, 2], ok: 0, total: 0 });
      expect(read([on(0, 'pending'), on(1, 'success', later), on(2, 'success', later)], '2026-10-19').state).toBe('ok');
    });
    it('nothing arrived and nothing is left to send: nothing is counted, so an installed app says "not sent"', () => {
      expect(read([on(0, 'pending')], '2026-10-25')).toMatchObject({ state: 'ok', error: null, ok: 0, total: 0, passedFailed: [0] });
    });
    it("Garmin's refusal of the whole send is not of a day, and stays", () => {
      const w = read([on(0, 'pending'), row(W, 'failed', later, { garmin_workout_id: null, error_message: '401' })], '2026-10-25');
      expect(w).toMatchObject({ state: 'failed', error: '401' });
      expect('passedFailed' in w).toBe(false);
    });
  });

  it('days of their week with no row: named while they can be sent, not when over, moved, or while the send runs', () => {
    const at = '2026-10-18T08:00:00Z', t0 = Date.parse(at);
    const due = [0, 1, 2].map((day) => ({ day, key: `day-${day}-part-1-single` }));
    const on = (d: number, key = d, status = 'success') => row(`2026-10-${18 + d}`, status, at, { plan_id: 'p', workout_key: `day-${key}-part-1-single` });
    const read = (rows: ReturnType<typeof row>[], open = '2026-10-18') => runnerWeek(rows, W, [0, 1, 2], undefined, open, t0, { open, due });
    expect(read([on(0)])).toMatchObject({ state: 'ok', ok: 1, total: 1, missing: [1, 2], error: null });
    expect(read([on(0)], '2026-10-20').missing).toEqual([2]);
    for (const w of [read([on(0)], '2026-10-21'), read([on(0), on(1), on(5, 2)]), read([on(0, 0, 'pending')])]) expect('missing' in w).toBe(false);
    // The day has a workout under a key their week does not know (the day was written anew): it may be this one.
    expect(read([on(0), on(1), row('2026-10-20', 'success', at, { workout_key: 'day-2-part-1-main' })]).missing).toBeUndefined();
  });
});
