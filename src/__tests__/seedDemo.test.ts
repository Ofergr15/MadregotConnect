import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { buildSeedClub } from '@/lib/dev-seed/club';
import { buildSeedExtras } from '@/lib/dev-seed/extras';
import { buildSeedDemo, seedPlanWeekStart } from '@/lib/dev-seed/demo';
import { buildDemoSeed, DEMO_LIVE_EVENT_ID } from '@/lib/dev-seed/full-demo';

/** Round 8, task 234: one command (`npm run seed:demo`) for a full demo club. */
const ANCHOR = '2026-11-28'; // a Saturday
const club = buildSeedClub({ anchor: ANCHOR });
club.athletes = buildSeedExtras(club, { anchor: ANCHOR }).athletes;
const writes = buildDemoSeed(club, { anchor: ANCHOR });
const demo = buildSeedDemo(club, { anchor: ANCHOR });

describe('seed:demo', () => {
  it('is deterministic and does not mutate the club', () => {
    const before = JSON.stringify(club);
    expect(buildDemoSeed(club, { anchor: ANCHOR })).toEqual(writes);
    expect(JSON.stringify(club)).toBe(before);
  });

  it('writes parents before children and every conflict key is unique and present', () => {
    const order = writes.map((w) => w.table);
    expect(order.indexOf('events')).toBeLessThan(order.indexOf('race_entries'));
    expect(order.indexOf('surveys')).toBeLessThan(order.indexOf('survey_responses'));
    for (const w of writes) {
      const cols = w.onConflict.split(',');
      const keys = w.rows.map((r) => cols.map((c) => String(r[c])).join('|'));
      expect(keys.every((k) => !k.includes('undefined')), w.table).toBe(true);
      expect(new Set(keys).size, w.table).toBe(keys.length);
    }
  });

  it('every row points at a seeded athlete', () => {
    const ids = new Set(club.athletes.map((a) => String(a.id)));
    for (const w of writes) {
      for (const r of w.rows) if ('athlete_id' in r && r.athlete_id !== null) expect(ids.has(String(r.athlete_id)), w.table).toBe(true);
    }
  });

  it('a marathon is in progress, with its own event id', () => {
    const events = writes.find((w) => w.table === 'events')!.rows;
    expect(events.map((e) => e.id)).toEqual([DEMO_LIVE_EVENT_ID]);
    expect(writes.find((w) => w.table === 'race_positions')!.rows.length).toBeGreaterThan(0);
    const viewers = writes.find((w) => w.table === 'race_map_viewers')!.rows;
    expect(viewers.length).toBe(6);
  });

  it('plans sit on Sunday plan weeks: last + this week pushed, next week a draft', () => {
    expect(seedPlanWeekStart(ANCHOR)).toBe('2026-11-22');
    expect(seedPlanWeekStart('2026-11-22')).toBe('2026-11-22');
    expect(demo.weekly_plans.map((p) => [p.week_start_date, p.status])).toEqual([
      ['2026-11-15', 'pushed'], ['2026-11-22', 'pushed'], ['2026-11-29', 'draft'],
    ]);
    for (const p of demo.weekly_plans) {
      expect(p.athlete_id).toBeNull();
      const days = (p.parsed_workouts as { workouts: Array<{ dayOfWeek: number; steps: unknown[] }> }).workouts;
      expect(days.every((d) => d.dayOfWeek >= 0 && d.dayOfWeek <= 6 && Array.isArray(d.steps))).toBe(true);
    }
  });

  it('RSVPs, the poll and the shoes have something to show', () => {
    const coming = demo.workout_attendance.filter((r) => r.attending).length;
    expect(coming).toBeGreaterThan(demo.workout_attendance.length / 2);
    expect(demo.workout_attendance.some((r) => !r.attending)).toBe(true);
    const options = (demo.surveys[0].options_he as string[]).length;
    expect(demo.survey_responses.every((r) => Number(r.option_index) < options)).toBe(true);
    expect(demo.shoes.some((s) => s.retired)).toBe(true);
  });

  it('seeds nothing that can send: no scheduled notifications, no push subscriptions, no real push on race-live', () => {
    const tables = writes.map((w) => w.table);
    expect(tables).not.toContain('scheduled_notifications');
    expect(tables).not.toContain('push_subscriptions');
    const cfg = writes.find((w) => w.table === 'race_live_config')!.rows[0];
    expect(cfg.push_enabled).toBe(false);
    expect(cfg.source).toBe('replay');
  });

  it('the npm script is a dry run unless --apply is passed', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['seed:demo']).toContain('--demo');
    expect(pkg.scripts['seed:demo']).not.toContain('--apply');
  });
});
