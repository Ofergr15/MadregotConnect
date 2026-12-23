import { beforeEach, describe, expect, it, vi } from 'vitest';
import { israelToday } from '@/lib/utils';
import { createMemoryDb } from './helpers/memory-db';

/** A challenge finished only by runs older than 3 days is recorded, not posted (the badges' rule). */
const pushes: unknown[] = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: unknown) => { pushes.push(o); } }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { checkAndAwardChallenges } = await import('@/lib/challenges/engine');

const daysAgo = (n: number) => {
  const d = new Date(`${israelToday()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};
const run = (id: string, athlete: string, ago: number, km: number) => db.tables.athlete_activities.push({
  id, athlete_id: athlete, activity_type: 'running', start_time: `${daysAgo(ago)}T06:00:00+00:00`, distance: km * 1000, duration: km * 300, elevation_gain: 0,
});
const setup = (scope: 'individual' | 'group') => {
  db.tables.challenges.push({ id: 'c', badge_id: 'b', name_he: 'c', name_en: 'c', metric: 'distance_km', target_value: 50, scope, start_date: daysAgo(20), end_date: daysAgo(-5), active: true });
};

beforeEach(() => {
  pushes.length = 0;
  db = createMemoryDb({
    schema: {
      challenges: ['id', 'badge_id', 'name_he', 'name_en', 'metric', 'target_value', 'scope', 'start_date', 'end_date', 'active'],
      badges: ['id', 'code', 'name_he', 'name_en', 'icon', 'icon_url', 'rule_type', 'rule_params'],
      athlete_badges: ['athlete_id', 'badge_id', 'context'],
      athletes: ['id', 'group_id', 'created_at', 'approved'],
      athlete_activities: ['id', 'athlete_id', 'activity_type', 'start_time', 'distance', 'duration', 'elevation_gain'],
      feed_items: ['type', 'author_athlete_id', 'occurred_at', 'payload'],
    },
    unique: { athlete_badges: [['athlete_id', 'badge_id']] },
  });
  db.tables.badges.push({ id: 'b', code: 'ch', name_he: 'ch', name_en: 'ch', icon: 'x', icon_url: null, rule_type: 'challenge_completed', rule_params: {} });
  for (const id of ['a1', 'a2']) db.tables.athletes.push({ id, group_id: 'g', created_at: '2025-01-01T00:00:00Z', approved: true });
});

describe('challenge awards', () => {
  it('finished by a first sync full of old runs: the row only', async () => {
    setup('individual');
    run('r1', 'a1', 10, 60);
    run('r2', 'a1', 0, 5);
    await checkAndAwardChallenges('a1');
    expect(db.tables.athlete_badges).toHaveLength(1);
    expect(db.tables.feed_items).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it("finished by today's run: posted, as before", async () => {
    setup('individual');
    run('r1', 'a1', 10, 45);
    run('r2', 'a1', 0, 6);
    await checkAndAwardChallenges('a1');
    expect(db.tables.feed_items).toHaveLength(1);
    expect(pushes).toHaveLength(1);
  });

  it('finished by a late run a routine sync marked as new: posted', async () => {
    setup('individual');
    run('r1', 'a1', 10, 45);
    run('late', 'a1', 6, 6);
    await checkAndAwardChallenges('a1', { newRunIds: new Set(['late']) });
    expect(pushes).toHaveLength(1);
  });

  it('a pack challenge finished today is posted to everyone in the pack', async () => {
    setup('group');
    run('r1', 'a1', 10, 45);
    run('r2', 'a2', 1, 6);
    await checkAndAwardChallenges('a2');
    expect(db.tables.athlete_badges).toHaveLength(2);
    expect(pushes).toHaveLength(2);
  });
});
