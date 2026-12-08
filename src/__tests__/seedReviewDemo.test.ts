import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import {
  assertReviewDemoTarget, buildReviewDemo, buildReviewDemoReset, demoEmailDomain, REVIEW_DEMO_FLAGS, REVIEW_DEMO_IDS,
  runReviewDemo, type DemoDb, type DemoDeleteQuery,
} from '@/lib/dev-seed/review-demo';
import { PRODUCTION_REFS } from '@/lib/dev-seed/club';
import { DEV_SUPABASE_REF } from '@/lib/dev-api-allowlist';
import { isFeatureKey } from '@/lib/features/flags';
import { filterQualifyingRuns } from '@/lib/prs/pr-buckets';

const DEV_URL = `https://${DEV_SUPABASE_REF}.supabase.co`;
const ANCHOR = '2026-12-02';

/** A recording fake of the supabase-js surface the runner uses. */
function fakeDb() {
  const calls: Array<{ table: string; op: string; args: unknown[] }> = [];
  const db: DemoDb = {
    from(table) {
      return {
        upsert: (rows, opts) => { calls.push({ table, op: 'upsert', args: [rows, opts] }); return Promise.resolve({ error: null }); },
        delete: () => {
          const filters: unknown[] = [];
          const q = {
            eq: (c: string, v: string) => { filters.push(['eq', c, v]); return q; },
            in: (c: string, v: string[]) => { filters.push(['in', c, v]); return q; },
            then: (res?: ((v: { error: null }) => unknown) | null, rej?: ((e: unknown) => unknown) | null) => {
              calls.push({ table, op: 'delete', args: filters });
              return Promise.resolve({ error: null }).then(res, rej);
            },
          };
          return q as unknown as DemoDeleteQuery;
        },
      };
    },
  };
  const createClient = vi.fn(() => db);
  return { calls, createClient };
}

const quiet = () => {};

describe('assertReviewDemoTarget — dev or local only, never production', () => {
  it.each(PRODUCTION_REFS)('refuses production ref %s, even with SEED_DEV_ALLOW_REF naming it', (ref) => {
    expect(() => assertReviewDemoTarget(`https://${ref}.supabase.co`)).toThrow(/PRODUCTION/);
    expect(() => assertReviewDemoTarget(`https://${ref}.supabase.co`, { SEED_DEV_ALLOW_REF: ref })).toThrow(/PRODUCTION/);
  });
  it('refuses a sandbox that seed-dev would allow via SEED_DEV_ALLOW_REF (stricter on purpose)', () => {
    expect(() => assertReviewDemoTarget('https://sandboxref.supabase.co', { SEED_DEV_ALLOW_REF: 'sandboxref' })).toThrow(/not the dev project/);
  });
  it('refuses an unknown project, a missing URL and VERCEL_ENV=production', () => {
    expect(() => assertReviewDemoTarget('https://abcdefghijklmnopqrst.supabase.co')).toThrow(/not the dev project/);
    expect(() => assertReviewDemoTarget(undefined)).toThrow(/missing/);
    expect(() => assertReviewDemoTarget(DEV_URL, { VERCEL_ENV: 'production' })).toThrow(/production/);
  });
  it('accepts the dev project and localhost', () => {
    expect(assertReviewDemoTarget(DEV_URL)).toBe(DEV_SUPABASE_REF);
    expect(assertReviewDemoTarget('http://127.0.0.1:54321')).toBe('127.0.0.1');
    expect(assertReviewDemoTarget('http://localhost:54321')).toBe('localhost');
  });
});

describe('runReviewDemo — no --apply, no writes', () => {
  it('dry run: builds and prints, never creates a client', async () => {
    const { calls, createClient } = fakeDb();
    const lines: string[] = [];
    const out = await runReviewDemo([], { SEED_SUPABASE_URL: DEV_URL, SEED_SUPABASE_SERVICE_KEY: 'k' }, { createClient, log: (l) => lines.push(l), today: () => ANCHOR });
    expect(out.applied).toBe(false);
    expect(createClient).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(lines.join('\n')).toMatch(/dry run/);
    expect(lines.join('\n')).toMatch(/review-runner@example\.test/);
  });
  it('reset dry run: lists deletes, never creates a client', async () => {
    const { calls, createClient } = fakeDb();
    const out = await runReviewDemo(['--reset'], { SEED_SUPABASE_URL: DEV_URL }, { createClient, log: quiet, today: () => ANCHOR });
    expect(out.applied).toBe(false);
    expect(out.deletes.length).toBeGreaterThan(5);
    expect(createClient).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });
  it.each(PRODUCTION_REFS)('production ref %s with --apply: throws before any client exists', async (ref) => {
    const { calls, createClient } = fakeDb();
    for (const args of [['--apply'], ['--reset', '--apply']]) {
      await expect(runReviewDemo(args, { SEED_SUPABASE_URL: `https://${ref}.supabase.co`, SEED_SUPABASE_SERVICE_KEY: 'k' }, { createClient, log: quiet, today: () => ANCHOR })).rejects.toThrow(/PRODUCTION/);
    }
    expect(createClient).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });
  it('--apply without a service key: throws, writes nothing', async () => {
    const { calls, createClient } = fakeDb();
    await expect(runReviewDemo(['--apply'], { SEED_SUPABASE_URL: DEV_URL }, { createClient, log: quiet, today: () => ANCHOR })).rejects.toThrow(/SEED_SUPABASE_SERVICE_KEY/);
    expect(calls).toHaveLength(0);
  });
  it('--apply on dev: upserts every table in order with its conflict key; coaches insert-only', async () => {
    const { calls, createClient } = fakeDb();
    const out = await runReviewDemo(['--apply'], { SEED_SUPABASE_URL: DEV_URL, SEED_SUPABASE_SERVICE_KEY: 'k' }, { createClient, log: quiet, today: () => ANCHOR });
    expect(out.applied).toBe(true);
    expect(createClient).toHaveBeenCalledWith(DEV_URL, 'k', { auth: { persistSession: false } });
    expect(calls.every((c) => c.op === 'upsert')).toBe(true);
    expect(calls.map((c) => c.table)).toEqual(out.writes.map((w) => w.table));
    const order = calls.map((c) => c.table);
    expect(order.indexOf('groups')).toBeLessThan(order.indexOf('athletes'));
    expect(order.indexOf('athletes')).toBeLessThan(order.indexOf('athlete_activities'));
    expect(order.indexOf('run_meetups')).toBeLessThan(order.indexOf('run_meetup_invites'));
    expect(order.indexOf('events')).toBeLessThan(order.indexOf('race_entries'));
    expect(calls.find((c) => c.table === 'coaches')!.args[1]).toEqual({ onConflict: 'id', ignoreDuplicates: true });
    expect(calls.find((c) => c.table === 'athletes')!.args[1]).toEqual({ onConflict: 'id' });
  });
  it('--reset --apply: deletes only by the fixed ids / the two demo athletes, never the dev coach', async () => {
    const { calls, createClient } = fakeDb();
    await runReviewDemo(['--reset', '--apply'], { SEED_SUPABASE_URL: DEV_URL, SEED_SUPABASE_SERVICE_KEY: 'k' }, { createClient, log: quiet, today: () => ANCHOR });
    expect(calls.length).toBeGreaterThan(5);
    expect(calls.every((c) => c.op === 'delete')).toBe(true);
    const allowed = new Set<string>([...Object.values(REVIEW_DEMO_IDS), 'review-runner@example.test', 'review-coach@example.test', 'athlete']);
    for (const c of calls) {
      const ins = (c.args as unknown[][]).filter((f) => f[0] === 'in');
      expect(ins).toHaveLength(1); // every delete is bounded by an IN list
      for (const f of c.args as unknown[][]) {
        const vals = f[0] === 'in' ? (f[2] as string[]) : [f[2] as string];
        for (const v of vals) expect(allowed.has(v)).toBe(true);
      }
    }
    expect(calls.map((c) => c.table)).not.toContain('coaches');
    // children before parents
    const order = calls.map((c) => c.table);
    expect(order.indexOf('athletes')).toBeGreaterThan(order.indexOf('athlete_activities'));
    expect(order.indexOf('groups')).toBeGreaterThan(order.indexOf('athletes'));
  });
  it('--valencia-event: reset leaves that event and its race-live config alone', () => {
    const ext = '11111111-2222-4333-8444-555555555555';
    const tables = buildReviewDemoReset({ anchor: ANCHOR, valenciaEventId: ext }).map((d) => d.table);
    expect(tables).not.toContain('events');
    expect(tables).not.toContain('race_live_config');
    const writes = buildReviewDemo({ anchor: ANCHOR, valenciaEventId: ext });
    expect(writes.map((w) => w.table)).not.toContain('events');
    expect(writes.map((w) => w.table)).not.toContain('race_live_config'); // no window → don't touch a shared row
    expect(writes.find((w) => w.table === 'race_entries')!.rows[0].event_id).toBe(ext);
  });
});

describe('buildReviewDemo — synthetic, idempotent, never sends', () => {
  const writes = buildReviewDemo({ anchor: ANCHOR });
  const rows = (t: string) => writes.find((w) => w.table === t)?.rows ?? [];

  it('is deterministic (fixed ids → re-run safe)', () => {
    expect(buildReviewDemo({ anchor: ANCHOR })).toEqual(writes);
  });
  it('one runner + one coach, Latin names, approved test accounts on the demo domain', () => {
    const people = rows('athletes');
    expect(people.map((a) => a.role)).toEqual(['runner', 'coach']);
    for (const a of people) {
      expect(a.name).toMatch(/^[A-Za-z ]+$/);
      expect(a.email).toMatch(/^review-(runner|coach)@example\.test$/);
      expect(a.approved).toBe(true);
      expect(a.is_test_account).toBe(true);
    }
    const custom = buildReviewDemo({ anchor: ANCHOR, emailDomain: 'review.madregot.example' });
    expect(custom.find((w) => w.table === 'athletes')!.rows[0].email).toBe('review-runner@review.madregot.example');
    expect(() => demoEmailDomain('evil@x.com')).toThrow(/hostname/);
  });
  it('week plan: own pushed weeks with a quality session, easy days and a meetup on the long run', () => {
    const plans = rows('weekly_plans');
    expect(plans).toHaveLength(2);
    expect(plans[0].week_start_date).toBe('2026-11-29'); // Sunday plan week of 2026-12-02
    for (const p of plans) {
      expect(p.athlete_id).toBe(REVIEW_DEMO_IDS.runner);
      expect(p.status).toBe('pushed');
      const w = (p.parsed_workouts as { workouts: Array<{ name: string; dayOfWeek: number }> }).workouts;
      expect(w.filter((x) => x.name === 'איכות')).toHaveLength(1);
      expect(w.filter((x) => x.name === 'קל').length).toBeGreaterThanOrEqual(2);
    }
    const [m] = rows('run_meetups');
    expect(m.plan_id).toBe(plans[0].id);
    expect(m.date).toBe('2026-12-04'); // Friday of that week
    expect(rows('run_meetup_invites')[0].athlete_id).toBe(REVIEW_DEMO_IDS.runner);
  });
  it('runs: qualifying, before the anchor, one tempo with a warm-up lap', () => {
    const acts = rows('athlete_activities') as Array<{ id: string; start_time: string; distance: number; duration: number; activity_type: string; athlete_id: string; laps?: Array<{ intensityType: string; distance: number }> }>;
    expect(filterQualifyingRuns(acts as unknown as Parameters<typeof filterQualifyingRuns>[0])).toHaveLength(acts.length);
    for (const a of acts) expect(a.start_time.slice(0, 10) < ANCHOR).toBe(true);
    const tempo = acts.filter((a) => a.laps);
    expect(tempo).toHaveLength(1);
    expect(tempo[0].laps![0].intensityType).toBe('WARMUP');
    expect(tempo[0].distance).toBe(tempo[0].laps!.reduce((s, l) => s + l.distance, 0));
  });
  it('club update, pinned post, notifications, race entry are all present', () => {
    expect(rows('club_updates')[0].pinned).toBe(true);
    expect(rows('club_update_topics')[0].event_id).toBe(REVIEW_DEMO_IDS.event);
    expect(rows('feed_items')[0].author_athlete_id).toBeNull();
    expect(String(rows('feed_items')[0].pinned_until) > ANCHOR).toBe(true);
    expect(rows('scheduled_notifications')).toHaveLength(2);
    expect(rows('race_entries')[0]).toMatchObject({ athlete_id: REVIEW_DEMO_IDS.runner, live_opt_out: false });
    expect(rows('events')[0].date).toBe('2026-12-06');
  });
  it('never causes a send', () => {
    for (const n of rows('scheduled_notifications')) {
      expect(n.status).toBe('sent'); // the cron claims only 'scheduled'
      expect(n.next_run_at).toBeNull();
    }
    expect(rows('run_meetups')[0].soon_notified_at).toBeTruthy();
    expect(rows('club_updates')[0]).toMatchObject({ notify_at: null });
    expect(rows('club_updates')[0].notified_at).toBeTruthy();
    for (const c of rows('race_live_config')) expect(c.push_enabled).toBe(false);
    expect(writes.map((w) => w.table)).not.toContain('push_subscriptions');
  });
  it('race window: closed by default, open only when asked, bounded', () => {
    expect(rows('race_live_config')[0].active).toBe(false);
    const open = buildReviewDemo({ anchor: ANCHOR, raceWindow: { from: '2026-12-02T08:00:00Z', to: '2026-12-02T20:00:00Z' } });
    expect(open.find((w) => w.table === 'race_live_config')!.rows[0]).toMatchObject({ active: true, push_enabled: false, poll_from: '2026-12-02T08:00:00.000Z' });
    expect(() => buildReviewDemo({ anchor: ANCHOR, raceWindow: { from: '2026-12-02T08:00:00Z', to: '2026-12-09T08:00:00Z' } })).toThrow(/3 days/);
    expect(() => buildReviewDemo({ anchor: ANCHOR, raceWindow: { from: 'x', to: 'y' } })).toThrow(/race-window/);
  });
  it('flags: real keys only, per-athlete scope, race_live_phone on', () => {
    for (const k of REVIEW_DEMO_FLAGS) expect(isFeatureKey(k)).toBe(true);
    const flags = rows('feature_enablements');
    expect(flags.every((f) => f.scope_type === 'athlete' && f.enabled === true)).toBe(true);
    expect(flags.some((f) => f.feature === 'race_live_phone' && f.scope_id === REVIEW_DEMO_IDS.runner)).toBe(true);
    expect(() => buildReviewDemo({ anchor: ANCHOR, extraFlags: ['not_a_flag'] })).toThrow(/unknown feature key/);
  });
});

describe('scripts/seed-review-demo.mts', () => {
  const src = readFileSync('scripts/seed-review-demo.mts', 'utf8').replace(/\/\/.*$/gm, '');
  it('never reads .env.local or the app\'s own Supabase env, and goes through runReviewDemo', () => {
    expect(src).not.toMatch(/loadEnvFile|NEXT_PUBLIC_SUPABASE_URL|SUPABASE_SERVICE_ROLE_KEY|dotenv/);
    expect(src).toMatch(/runReviewDemo\(/);
  });
});
