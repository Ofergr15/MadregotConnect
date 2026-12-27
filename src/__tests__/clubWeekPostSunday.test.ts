// Question 68: the club's weekly post is written on Saturday at noon; on Sunday morning the same post gets the whole week,
// once, behind club_week_post_sunday (off). Synthetic people only.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { FEATURES } from '@/lib/features/flags';
import { clubWeekBody } from '@/lib/week-story/model';

let mem: ReturnType<typeof createMemoryDb>;
let failing = '';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));

let n = 0;
/** A Saturday of its own per test: the club's week is kept ten minutes by its last day. */
const saturday = () => new Date(Date.UTC(2026, 10, 7 + 7 * n)).toISOString().slice(0, 10);
const day = (back: number) => new Date(Date.parse(saturday()) - back * 86_400_000).toISOString().slice(0, 10);
const { refreshClubPost } = await import('@/lib/week-story/club-post');
const go = () => refreshClubPost(mem.client as never, saturday());
const on = () => mem.tables.feature_enablements.push({ feature: 'club_week_post_sunday', scope_type: 'club', scope_id: '*', enabled: true });
const run = (who: string, date: string, km: number) => mem.tables.athlete_activities.push({
  id: `${who}-${date}-${km}`, athlete_id: who, activity_name: 'Run', activity_type: 'running', start_time: `${date}T07:00:00`, distance: km * 1000, duration: km * 300,
});
const NOON = { km: 20, runners: 2, records: 0, marathons: 0 };
const post = () => mem.tables.feed_items[0];

beforeEach(() => {
  n += 1; failing = '';
  mem = createMemoryDb({
    schema: {
      athletes: ['id', 'coach_id', 'status'],
      athlete_activities: ['id', 'athlete_id', 'activity_name', 'activity_type', 'start_time', 'distance', 'duration'],
      scheduled_notifications: ['id', 'kind', 'last_sent_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      feed_items: ['id', 'body', 'payload', 'occurred_at', 'deleted_at'],
    },
    fail: (q) => (failing && failing === `${q.table}.${q.op}` ? { code: '57014', message: 'timeout' } : null),
  });
  for (const id of ['a', 'b', 'c']) mem.tables.athletes.push({ id, coach_id: COACH_ID, status: 'active' });
  run('a', day(2), 10); run('b', day(1), 10); // in the noon post
  run('c', saturday(), 12); // Saturday afternoon
  mem.tables.feed_items.push({ id: 'p', body: clubWeekBody(NOON), occurred_at: 'noon', deleted_at: null, payload: { kind: 'club_week', weekStart: day(6), weekEnd: saturday(), ...NOON, pinned: 1 } });
});

it('ships off: the post stays as it was', async () => {
  expect(FEATURES.club_week_post_sunday.defaultEnabled).toBe(false);
  expect(await go()).toBe('off');
  expect(post().body).toBe(clubWeekBody(NOON));
});

describe('with the switch on', () => {
  beforeEach(() => on());

  it('the same post, with the whole week; its time and the rest of it stay', async () => {
    expect(await go()).toBe('updated');
    expect(mem.tables.feed_items).toHaveLength(1);
    expect(post()).toMatchObject({ id: 'p', occurred_at: 'noon', payload: { km: 32, runners: 3, weekEnd: saturday(), pinned: 1 } });
    expect(post().body).toBe(clubWeekBody({ km: 32, runners: 3, records: 0, marathons: 0 }));
    expect(await go()).toBe('same');
  });

  it('no post stands, or it was taken down: none is written', async () => {
    post().deleted_at = 'x';
    expect(await go()).toBe('none');
    mem.tables.feed_items.length = 0;
    expect(await go()).toBe('none');
    expect(mem.tables.feed_items).toEqual([]);
  });

  it('words that somebody changed by hand stay', async () => {
    post().body = 'x';
    expect(await go()).toBe('kept');
    expect(post()).toMatchObject({ body: 'x', payload: { km: 20 } });
  });

  it.each(['feed_items.select', 'athletes.select', 'scheduled_notifications.select', 'feed_items.update'])('%s failed: nothing changes, and the next run tries again', async (what) => {
    failing = what;
    await expect(go()).rejects.toBeTruthy();
    expect(post().body).toBe(clubWeekBody(NOON));
    failing = '';
    expect(await go()).toBe('updated');
  });
});

it('the clock asks for it on Sunday morning only, once a week, and sends no message', () => {
  const src = readFileSync('src/app/api/cron/tick/route.ts', 'utf8');
  const at = src.indexOf('refreshClubPost(supabase');
  const step = src.slice(src.lastIndexOf('if (weekday', at), src.indexOf('club week post, Sunday', at));
  expect(step).toMatch(/weekday === 0 && hour >= SUNDAY_POST_HOURS\[0\] && hour < SUNDAY_POST_HOURS\[1\]/);
  expect(step.indexOf('already(tag)')).toBeLessThan(step.indexOf('refreshClubPost('));
  expect(step).toContain('markFired(tag, 0)');
  expect(step).not.toMatch(/notify|[pP]ush\(\{/);
});
