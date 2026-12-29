import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, state } from './helpers/approval-db';

/** A pack challenge that ended Thursday 31.12.2026, looked at again on 1.1 and 2.1: it is of the pack as it was on 31.12. */
const push = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/supabase/server', async () => { const h = await import('./helpers/approval-db'); return { createServerClient: () => h.db }; });
vi.mock('@/lib/push', () => ({ notifyAthlete: push, localesForAthletes: async () => new Map() }));

const { checkAndAwardChallenges, computeChallengeProgress } = await import('@/lib/challenges/engine');

const il = (s: string) => new Date(`${s}:00+02:00`);
const person = (id: string, group_id: string | null, created_at = '2024-01-01T00:00:00Z') => ({ id, group_id, created_at, approved: true });
const run = (athlete_id: string, km: number, day = '2026-12-30') => ({ id: `r-${athlete_id}-${day}`, athlete_id, activity_type: 'running', start_time: `${day}T06:00:00`, distance: km * 1000, duration: km * 300 });
const row = (athlete_id: string, group_id: string | null, from_date: string) => ({ athlete_id, group_id, from_date, created_at: `${from_date}T08:00:00Z` });
const since = '2000-01-01';
const CHALLENGE = { id: 'c', badge_id: 'b', name_he: 'c', name_en: 'c', metric: 'distance_km' as const, target_value: 30, scope: 'group' as const, start_date: '2026-12-01', end_date: '2026-12-31', active: true };

/** Two of pack g1 with 10 km each; the target is 30. */
const world = (people: object[], runs: object[], history: object[] = []) => {
  state.t = {
    challenges: [CHALLENGE], badges: [{ id: 'b', code: 'c', name_he: 'c', name_en: 'c', icon: 'x', icon_url: null, rule_type: 'challenge_completed', rule_params: {} }],
    athletes: [person('a', 'g1'), person('b', 'g1'), ...people] as never[], athlete_activities: [run('a', 10), run('b', 10), ...runs] as never[],
    athlete_pack_history: history as never[], athlete_badges: [], feed_items: [],
  };
};
const holders = () => state.t.athlete_badges.map((r) => r.athlete_id).sort();

beforeEach(() => {
  push.mockClear(); state.broken.clear(); state.missing.clear();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(il('2027-01-01T08:00'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('after a pack challenge ended', () => {
  const MOVED_IN = [row('in', 'g2', since), row('in', 'g1', '2027-01-01')];
  const LEFT = [row('left', 'g1', since), row('left', 'g2', '2027-01-01')];

  it('the runs of one who moved in after it do not take the pack over the target', async () => {
    world([person('in', 'g1')], [run('in', 15)], MOVED_IN);
    expect((await checkAndAwardChallenges('a')).awarded).toEqual([]);
    expect(holders()).toEqual([]);
    expect(push).not.toHaveBeenCalled();
    expect(await computeChallengeProgress(db, 'a', CHALLENGE)).toBe(20);
  });
  it('one who moved in after it gets no badge when the pack reached it', async () => {
    world([person('in', 'g1')], [run('a', 12, '2026-12-31')], MOVED_IN);
    expect((await checkAndAwardChallenges('a')).awarded).toEqual(['c']);
    expect(holders()).toEqual(['a', 'b']);
  });
  it('nor when the late run is their own: they are asked with the pack they had', async () => {
    world([person('in', 'g1')], [run('a', 12, '2026-12-31'), run('in', 5)], MOVED_IN);
    expect((await checkAndAwardChallenges('in')).awarded).toEqual([]);
    expect(holders()).toEqual([]);
  });
  it('one who left after it still counts and gets the badge, also when the late run is theirs', async () => {
    for (const who of ['a', 'left']) {
      world([person('left', 'g2')], [run('left', 12)], LEFT);
      expect((await checkAndAwardChallenges(who)).awarded).toEqual(['c']);
      expect(holders()).toEqual(['a', 'b', 'left']);
    }
  });
  it('a change that took effect on Saturday is the same', async () => {
    vi.setSystemTime(il('2027-01-02T09:00'));
    world([person('left', 'g2'), person('in', 'g1')], [run('left', 12), run('in', 15)], [row('left', 'g1', since), row('left', 'g2', '2027-01-02'), row('in', 'g2', since), row('in', 'g1', '2027-01-02')]);
    await checkAndAwardChallenges('a');
    expect(holders()).toEqual(['a', 'b', 'left']);
  });
  it('one placed in a first pack after it, or who joined the club after it, was not in the pack', async () => {
    world([person('first', 'g1'), person('new', 'g1', '2026-12-31T22:30:00Z')], [run('first', 15), run('new', 15)], [row('first', 'g1', '2027-01-01')]);
    expect((await checkAndAwardChallenges('a')).awarded).toEqual([]);
    expect((await checkAndAwardChallenges('new')).awarded).toEqual([]);
    expect(holders()).toEqual([]);
  });
  it('one without history counts with the pack of today; so does everybody before the table is there', async () => {
    world([person('plain', 'g1')], [run('plain', 12)]);
    await checkAndAwardChallenges('a');
    expect(holders()).toEqual(['a', 'b', 'plain']);
    world([person('plain', 'g1')], [run('plain', 12)]);
    state.missing.add('athlete_pack_history');
    await checkAndAwardChallenges('a');
    expect(holders()).toEqual(['a', 'b', 'plain']);
  });
  it('a history that was not read gives nothing now; the next run is asked again', async () => {
    world([person('left', 'g2')], [run('left', 12)], LEFT);
    state.broken.add('athlete_pack_history');
    expect((await checkAndAwardChallenges('a')).awarded).toEqual([]);
    state.broken.clear();
    expect((await checkAndAwardChallenges('b')).awarded).toEqual(['c']);
  });
  it('a badge that was given stays, and nobody is told twice', async () => {
    world([person('in', 'g1')], [run('a', 12, '2026-12-31')], MOVED_IN);
    state.t.athlete_badges.push({ id: 'old', athlete_id: 'in', badge_id: 'b' });
    await checkAndAwardChallenges('a');
    const told = push.mock.calls.length;
    await checkAndAwardChallenges('a');
    await checkAndAwardChallenges('in');
    expect(holders()).toEqual(['a', 'b', 'in']);
    expect(push.mock.calls.length).toBe(told);
  });
});

describe('during the challenge, its last day too', () => {
  it('the pack is the one of today, and the history is not read', async () => {
    vi.setSystemTime(il('2026-12-31T23:30'));
    world([person('in', 'g1')], [run('in', 15)], [row('in', 'g2', since), row('in', 'g1', '2026-12-30')]);
    state.read = [];
    expect((await checkAndAwardChallenges('a')).awarded).toEqual(['c']);
    expect(holders()).toEqual(['a', 'b', 'in']);
    expect(state.read).not.toContain('athlete_pack_history');
  });
});
