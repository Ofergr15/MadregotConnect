/**
 * App Review demo accounts (round 17) — one runner and one coach with enough synthetic data to
 * reach every screen a reviewer is asked to look at (docs/REVIEW-NOTES.md). DEV project only.
 *
 * `scripts/seed-review-demo.mts` is a thin wrapper around `runReviewDemo` below, so the whole
 * flow — guard, dry run, upserts, reset — is testable with a mocked Supabase client.
 *
 * Rules (same as the dev seed, lib/dev-seed/club.ts):
 *   - dry run unless `--apply`; nothing is created (not even a client) before the guard passes;
 *   - the target is named explicitly (SEED_SUPABASE_URL) and must be the dev project or a local
 *     Supabase — NOT the SEED_DEV_ALLOW_REF escape seed-dev has; the two production refs are
 *     refused always;
 *   - every row has a fixed id (seedId('review-demo:…')) or a fixed natural key, so a re-run
 *     updates the same rows; `--reset --apply` deletes exactly those rows and nothing else;
 *   - synthetic only: invented Latin names (athletes.name is Latin-only, CLAUDE.md), addresses
 *     on DEMO_EMAIL_DOMAIN (default example.test, RFC 2606: undeliverable);
 *   - never causes a send: the notification row is written already 'sent' (the cron only picks
 *     'scheduled'), the meetup is stamped soon_notified_at, the club update notified_at, and the
 *     race-live config has push_enabled: false. push_subscriptions are never written.
 */
import { COACH_ID } from '@/lib/constants';
import { DEV_SUPABASE_REF } from '@/lib/dev-api-allowlist';
import { isFeatureKey } from '@/lib/features/flags';
import { assertSeedTarget, PRODUCTION_REFS, seedId } from '@/lib/dev-seed/club';
import { seedPlanWeekStart } from '@/lib/dev-seed/demo';

type Row = Record<string, unknown>;

export interface DemoWrite {
  table: string;
  rows: Row[];
  onConflict: string;
  /** Insert-only (never overwrite an existing row) — the shared dev coach row. */
  ignoreDuplicates?: boolean;
}

export interface DemoDelete {
  table: string;
  /** Equality filters applied before the IN filter (e.g. scope_type = 'athlete'). */
  eq?: Record<string, string>;
  column: string;
  values: string[];
}

export const REVIEW_DEMO_IDS = {
  runner: seedId('review-demo:athlete:runner'),
  coach: seedId('review-demo:athlete:coach'),
  group: seedId('review-demo:group'),
  event: seedId('review-demo:event:valencia'),
  topic: seedId('review-demo:club-update-topic'),
  update: seedId('review-demo:club-update'),
  pinnedPost: seedId('review-demo:feed:pinned'),
  meetup: seedId('review-demo:meetup'),
  notificationRunner: seedId('review-demo:notification:runner'),
  notificationCoach: seedId('review-demo:notification:coach'),
} as const;

/** Local parts of the two sign-in addresses; the domain comes from DEMO_EMAIL_DOMAIN. */
export const REVIEW_DEMO_LOCAL_PARTS = { runner: 'review-runner', coach: 'review-coach' } as const;

/**
 * Per-athlete feature_enablements for the two demo accounts: what the review path needs on.
 * Anything else the production club has switched on club-wide should be added with --flags
 * (docs/REVIEW-NOTES.md, "Flags").
 */
export const REVIEW_DEMO_FLAGS = [
  'race_live', 'race_live_phone', 'valencia_v3', 'events', 'run_together',
  'native_club_updates', 'native_surveys', 'notif_prefs',
] as const;
/** Coach only. */
export const REVIEW_DEMO_COACH_FLAGS = ['native_staff_pin'] as const;

/** The real race: 6 Dec 2026, gun 08:15 Valencia (07:15Z). */
export const VALENCIA = { date: '2026-12-06', startTime: '08:15', startsAt: '2026-12-06T07:15:00.000Z' } as const;

const DEFAULT_DOMAIN = 'example.test';
const SET_BY = 'review-demo-seed';
// The demo accounts "joined" before the required-setup gate (lib/setup/flag.ts SETUP_GATE_SINCE),
// so the reviewer lands on the app and not on the first-run checklist.
const JOINED_AT = '2026-09-01T08:00:00Z';

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Throws unless `domain` looks like a bare hostname (no @, no scheme, at least one dot). */
export function demoEmailDomain(raw: string | undefined): string {
  const d = (raw || DEFAULT_DOMAIN).trim().toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) throw new Error(`review-demo: DEMO_EMAIL_DOMAIN "${raw}" is not a hostname`);
  return d;
}

export function demoEmails(domain: string) {
  return { runner: `${REVIEW_DEMO_LOCAL_PARTS.runner}@${domain}`, coach: `${REVIEW_DEMO_LOCAL_PARTS.coach}@${domain}` };
}

/**
 * The dev guard, stricter than seed-dev's: dev project or localhost ONLY. SEED_DEV_ALLOW_REF is
 * deliberately not passed through, and the production refs are checked a second time here so a
 * change to the shared guard can never open them.
 */
export function assertReviewDemoTarget(url: string | undefined, env: Record<string, string | undefined> = {}): string {
  let host = '';
  try { host = new URL(url ?? '').hostname; } catch { /* assertSeedTarget names the error */ }
  const ref = host.split('.')[0];
  if ((PRODUCTION_REFS as readonly string[]).includes(ref)) throw new Error(`review-demo: ${ref} is PRODUCTION — refusing`);
  const target = assertSeedTarget(url, { VERCEL_ENV: env.VERCEL_ENV });
  if (target !== DEV_SUPABASE_REF && target !== 'localhost' && target !== '127.0.0.1') {
    throw new Error(`review-demo: ${target} is not the dev project (${DEV_SUPABASE_REF}) — refusing`);
  }
  return target;
}

export interface ReviewDemoOptions {
  /** "Today" of the demo (YYYY-MM-DD): runs end the day before, the plan is this week + next. */
  anchor: string;
  emailDomain?: string;
  /**
   * An existing Valencia event on the dev project to enter the runner in. Unset: the seed writes
   * its own event (REVIEW_DEMO_IDS.event) dated the real race day.
   */
  valenciaEventId?: string;
  /** Open race window [from, to] (ISO instants): the board goes live and phone sharing is allowed. */
  raceWindow?: { from: string; to: string };
  /** Extra feature keys for both accounts (validated against FEATURES). */
  extraFlags?: string[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validate(opts: ReviewDemoOptions) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.anchor) || Number.isNaN(Date.parse(`${opts.anchor}T12:00:00Z`))) {
    throw new Error(`review-demo: --anchor must be YYYY-MM-DD (got "${opts.anchor}")`);
  }
  if (opts.valenciaEventId && !UUID_RE.test(opts.valenciaEventId)) throw new Error('review-demo: --valencia-event must be a uuid');
  if (opts.raceWindow) {
    const from = Date.parse(opts.raceWindow.from);
    const to = Date.parse(opts.raceWindow.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new Error('review-demo: --race-window must be FROM,TO ISO instants with TO after FROM');
    if (to - from > 3 * 86_400_000) throw new Error('review-demo: --race-window is longer than 3 days — positions are purged 24 h after it closes, keep it short');
  }
  for (const k of opts.extraFlags ?? []) if (!isFeatureKey(k)) throw new Error(`review-demo: --flags: unknown feature key "${k}"`);
}

/** A tempo with warm-up laps the way Garmin stores them (lib/garmin/laps.ts StoredLap). */
function tempoLaps() {
  const lap = (lapIndex: number, wktStepIndex: number, intensityType: string, distance: number, pace: number, hr: number) =>
    ({ lapIndex, wktStepIndex, intensityType, distance, duration: Math.round((distance / 1000) * pace), averagePace: pace, averageHR: hr, maxHR: hr + 8 });
  return [
    lap(1, 0, 'WARMUP', 2000, 335, 132),
    lap(2, 2, 'INTERVAL', 2000, 258, 162), lap(3, 3, 'RECOVERY', 300, 400, 145),
    lap(4, 2, 'INTERVAL', 2000, 256, 165), lap(5, 3, 'RECOVERY', 300, 410, 147),
    lap(6, 2, 'INTERVAL', 2000, 254, 168),
    lap(7, 4, 'COOLDOWN', 1600, 345, 140),
  ];
}

const step = (order: number, type: string, durationType: string, durationValue: number, targetZone?: string) =>
  ({ order, type, durationType, durationValue, targetType: targetZone ? 'pace' : 'no_target', ...(targetZone ? { targetZone } : {}) });

/** The runner's week (Sunday plan week): one quality session, easy days, a long run with the meetup. */
function demoWeek(long: number) {
  return [
    { dayOfWeek: 0, name: 'איכות', workoutName: 'Tempo 3 × 2 km', distanceMinKm: 11, distanceMaxKm: 12,
      steps: [step(1, 'warmup', 'distance', 2000), { order: 2, type: 'interval', durationType: 'distance', repeatCount: 3, targetType: 'no_target',
        repeatSteps: [step(1, 'interval', 'distance', 2000, 'tempo'), step(2, 'recovery', 'time', 120)] }, step(3, 'cooldown', 'distance', 1500)] },
    { dayOfWeek: 1, name: 'קל', workoutName: 'Easy 8 km', distanceMinKm: 8, distanceMaxKm: 8, steps: [step(1, 'active', 'distance', 8000, 'easy')] },
    { dayOfWeek: 3, name: 'קל', workoutName: 'Easy 6 km + strides', distanceMinKm: 6, distanceMaxKm: 7, steps: [step(1, 'active', 'distance', 6000, 'easy')] },
    { dayOfWeek: 5, name: 'ארוכה', workoutName: `Long run ${long} km`, distanceMinKm: long, distanceMaxKm: long, steps: [step(1, 'active', 'distance', long * 1000, 'easy')] },
    { dayOfWeek: 6, name: 'קל', workoutName: 'Recovery 5 km', distanceMinKm: 5, distanceMaxKm: 5, steps: [step(1, 'active', 'distance', 5000, 'easy')] },
  ];
}

/** Parents before children. Pure: no network, no clock. */
export function buildReviewDemo(opts: ReviewDemoOptions): DemoWrite[] {
  validate(opts);
  const ids = REVIEW_DEMO_IDS;
  const emails = demoEmails(demoEmailDomain(opts.emailDomain));
  const ownEvent = !opts.valenciaEventId;
  const eventId = opts.valenciaEventId ?? ids.event;
  const thisWeek = seedPlanWeekStart(opts.anchor);
  const stamp = `${opts.anchor}T08:00:00Z`;

  const base = { coach_id: COACH_ID, status: 'active', approved: true, approved_at: JOINED_AT, approved_by: SET_BY, is_test_account: true,
    created_at: JOINED_AT, birth_date: '1990-05-15', height_cm: 175, weight_kg: 68, shoe_size: '43',
    notification_prefs: { setup: { noWatch: true, detailsConfirmedAt: JOINED_AT, browserAt: JOINED_AT } } };
  const athletes: Row[] = [
    { ...base, id: ids.runner, name: 'Demo Runner', email: emails.runner, role: 'runner', group_id: ids.group },
    { ...base, id: ids.coach, name: 'Demo Coach', email: emails.coach, role: 'coach', group_id: null },
  ];

  // Plan: the runner's own week (manual: true → it counts whether or not they are in the academy,
  // lib/plans/scope-server.ts), this week and next — the week view rolls forward Saturday 20:00.
  const weekly_plans: Row[] = [0, 7].map((offset) => {
    const week = addDays(thisWeek, offset);
    return {
      id: seedId(`review-demo:plan:${offset}`), coach_id: COACH_ID, athlete_id: ids.runner, week_start_date: week,
      original_input: `Review demo week of ${week}`, parsed_workouts: { manual: true, workouts: demoWeek(16 + offset / 7 * 2) },
      status: 'pushed', created_at: `${addDays(week, -2)}T18:00:00Z`,
    };
  });

  // Runs: the week before the anchor, wall-clock UTC-shaped start_time (CLAUDE.md).
  const run = (n: number, daysBack: number, name: string, km: number, pace: number, hr: number, extra: Row = {}) => {
    const meters = Math.round(km * 1000);
    return {
      id: seedId(`review-demo:run:${n}`), athlete_id: ids.runner, garmin_activity_id: 7_700_000_000 + n, source: 'garmin',
      activity_name: name, activity_type: 'running', start_time: `${addDays(opts.anchor, -daysBack)}T06:1${n}:00+00:00`,
      distance: meters, duration: Math.round((meters / 1000) * pace), average_pace: pace, average_hr: hr, max_hr: hr + 18,
      elevation_gain: 20 + n * 5, ...extra,
    };
  };
  const laps = tempoLaps();
  const tempoM = laps.reduce((s, l) => s + l.distance, 0);
  const tempoS = laps.reduce((s, l) => s + l.duration, 0);
  const athlete_activities: Row[] = [
    run(1, 1, 'Easy run', 8, 330, 138),
    { ...run(2, 2, 'Tempo 3 × 2 km', tempoM / 1000, 290, 155), distance: tempoM, duration: tempoS, average_pace: Math.round(tempoS / (tempoM / 1000)), laps, lap_count: laps.length },
    run(3, 4, 'Easy run', 6, 335, 136),
    run(4, 6, 'Long run', 16, 325, 142),
    run(5, 8, 'Recovery run', 5, 345, 130),
  ];

  // Friday's long run as a meetup the coach hosts and the runner is invited to.
  const friday = addDays(thisWeek, 5);
  const run_meetups: Row[] = [{
    id: ids.meetup, host_athlete_id: ids.coach, date: friday, start_time: '06:30', location: 'Demo Park — north gate',
    planned_pace: '5:30', distance_km: 16, notes: 'Synthetic meetup for App Review.', status: 'open',
    visibility: 'private', audience: 'club', plan_id: weekly_plans[0].id, plan_day: 5,
    // Stamped so the T−60 push (lib/runs/together-cron.ts) never fires for it.
    soon_notified_at: stamp, created_at: stamp,
  }];
  const run_meetup_invites: Row[] = [{ meetup_id: ids.meetup, athlete_id: ids.runner, created_at: stamp }];

  const events: Row[] = ownEvent ? [{
    id: ids.event, kind: 'race', name: 'Valencia Marathon (review demo)', date: VALENCIA.date, start_time: VALENCIA.startTime,
    location: 'Valencia — Ciudad de las Artes', lat: 39.4561, lng: -0.3545, distances: ['42.2'], status: 'published',
  }] : [];

  const club_update_topics: Row[] = [{
    id: ids.topic, name: 'Valencia (demo)', event_id: eventId, pinned_text: 'Bib pickup Friday 10:00–20:00 at the expo.',
    opens_at: `${addDays(opts.anchor, -14)}T00:00:00Z`, closes_at: `${addDays(VALENCIA.date, 3)}T00:00:00Z`, created_by: ids.coach, created_at: stamp,
  }];
  const club_updates: Row[] = [{
    id: ids.update, author_athlete_id: ids.coach, topic_id: ids.topic, body: 'עדכון לדוגמה: האוטובוס לאקספו יוצא מהמלון ב-10:00.',
    breaking: false, pinned: true, notify_at: null, notified_at: stamp, created_at: stamp,
  }];
  // A club post pinned to the top of the feed (author null = from the club, GET /api/feed/pinned).
  const feed_items: Row[] = [{
    id: ids.pinnedPost, type: 'announcement', author_athlete_id: null, body: 'הודעה נעוצה לדוגמה: אימון הקבוצה ביום שישי יוצא ב-06:30.',
    occurred_at: stamp, pinned_until: `${addDays(opts.anchor, 60)}T00:00:00Z`, visibility: 'club', created_at: stamp,
  }];

  // Inbox rows. Already 'sent' with no next_run_at: the notifications cron only claims 'scheduled'.
  const note = (id: string, athleteId: string, title: string, body: string, url: string) => ({
    id, kind: 'custom', title_he: title, body_he: body, url, audience_type: 'athlete', audience_id: athleteId,
    schedule_type: 'now', next_run_at: null, status: 'sent', last_sent_at: stamp, sent_count: 0, created_by: SET_BY, created_at: stamp, updated_at: stamp,
  });
  const scheduled_notifications: Row[] = [
    note(ids.notificationRunner, ids.runner, 'האימון של השבוע עלה', 'התוכנית לשבוע הזה מחכה לך בלשונית השבוע.', '/dashboard'),
    note(ids.notificationCoach, ids.coach, 'עדכון לצוות', 'הודעת דוגמה לחשבון המאמן.', '/dashboard'),
  ];

  const race_entries: Row[] = [{ event_id: eventId, athlete_id: ids.runner, bib: '4242', goal_sec: 3 * 3600 + 30 * 60, live_opt_out: false }];
  // Own event: always a config (closed unless a window is given). Someone else's event: only when
  // a window is given, because that row is shared with everyone entered in it.
  const race_live_config: Row[] = opts.raceWindow
    ? [{ event_id: eventId, source: 'manual', active: true, push_enabled: false, poll_from: new Date(opts.raceWindow.from).toISOString(), poll_to: new Date(opts.raceWindow.to).toISOString() }]
    : ownEvent
      ? [{ event_id: eventId, source: 'manual', active: false, push_enabled: false, poll_from: '2026-12-06T06:45:00.000Z', poll_to: '2026-12-06T13:45:00.000Z' }]
      : [];

  const flags = [...new Set([...REVIEW_DEMO_FLAGS, ...(opts.extraFlags ?? [])])];
  const enable = (athleteId: string, feature: string) => ({ feature, scope_type: 'athlete', scope_id: athleteId, enabled: true, set_by: SET_BY, set_at: stamp });
  const feature_enablements: Row[] = [
    ...flags.flatMap((f) => [enable(ids.runner, f), enable(ids.coach, f)]),
    ...REVIEW_DEMO_COACH_FLAGS.filter((f) => !flags.includes(f)).map((f) => enable(ids.coach, f)),
  ];

  return [
    // athletes.coach_id → coaches: the dev coach row normally exists; insert-only like seed-dev.
    { table: 'coaches', rows: [{ id: COACH_ID, email: 'coach@example.test', name: 'Dev Coach' }], onConflict: 'id', ignoreDuplicates: true },
    { table: 'groups', rows: [{ id: ids.group, coach_id: COACH_ID, name: 'Demo Group' }], onConflict: 'id' },
    { table: 'athletes', rows: athletes, onConflict: 'id' },
    { table: 'weekly_plans', rows: weekly_plans, onConflict: 'id' },
    { table: 'athlete_activities', rows: athlete_activities, onConflict: 'id' },
    { table: 'run_meetups', rows: run_meetups, onConflict: 'id' },
    { table: 'run_meetup_invites', rows: run_meetup_invites, onConflict: 'meetup_id,athlete_id' },
    { table: 'events', rows: events, onConflict: 'id' },
    { table: 'club_update_topics', rows: club_update_topics, onConflict: 'id' },
    { table: 'club_updates', rows: club_updates, onConflict: 'id' },
    { table: 'feed_items', rows: feed_items, onConflict: 'id' },
    { table: 'scheduled_notifications', rows: scheduled_notifications, onConflict: 'id' },
    { table: 'race_entries', rows: race_entries, onConflict: 'event_id,athlete_id' },
    { table: 'race_live_config', rows: race_live_config, onConflict: 'event_id' },
    { table: 'feature_enablements', rows: feature_enablements, onConflict: 'feature,scope_type,scope_id' },
  ].filter((w) => w.rows.length > 0);
}

/**
 * Children first. Only the fixed ids above, plus rows keyed to the two demo athletes. Never the
 * shared dev coach row, never someone else's event or its race-live config.
 */
export function buildReviewDemoReset(opts: Pick<ReviewDemoOptions, 'anchor' | 'valenciaEventId' | 'emailDomain'>): DemoDelete[] {
  const ids = REVIEW_DEMO_IDS;
  const people = [ids.runner, ids.coach];
  const emails = demoEmails(demoEmailDomain(opts.emailDomain));
  const ownEvent = !opts.valenciaEventId;
  return [
    { table: 'feature_enablements', eq: { scope_type: 'athlete' }, column: 'scope_id', values: people },
    { table: 'race_entries', column: 'athlete_id', values: people },
    ...(ownEvent ? [{ table: 'race_live_config', column: 'event_id', values: [ids.event] }] : []),
    { table: 'scheduled_notifications', column: 'id', values: [ids.notificationRunner, ids.notificationCoach] },
    { table: 'feed_items', column: 'id', values: [ids.pinnedPost] },
    { table: 'club_updates', column: 'id', values: [ids.update] },
    { table: 'club_update_topics', column: 'id', values: [ids.topic] },
    { table: 'run_meetup_invites', column: 'meetup_id', values: [ids.meetup] },
    { table: 'run_meetups', column: 'id', values: [ids.meetup] },
    // The runs' feed items go with them (feed_items.activity_id ON DELETE CASCADE).
    { table: 'athlete_activities', column: 'athlete_id', values: [ids.runner] },
    { table: 'weekly_plans', column: 'athlete_id', values: [ids.runner] },
    ...(ownEvent ? [{ table: 'events', column: 'id', values: [ids.event] }] : []),
    { table: 'login_codes', column: 'email', values: [emails.runner, emails.coach] },
    { table: 'athletes', column: 'id', values: people },
    { table: 'groups', column: 'id', values: [ids.group] },
  ];
}

// ── Runner (the script's whole body, injectable for tests) ──

/** The subset of the supabase-js client this uses. */
export interface DemoDb {
  from(table: string): {
    upsert(rows: Row[], opts: { onConflict: string; ignoreDuplicates?: boolean }): PromiseLike<{ error: { message: string } | null }>;
    delete(): DemoDeleteQuery;
  };
}
export interface DemoDeleteQuery extends PromiseLike<{ error: { message: string } | null }> {
  eq(column: string, value: string): DemoDeleteQuery;
  in(column: string, values: string[]): DemoDeleteQuery;
}

export interface RunDeps {
  createClient: (url: string, key: string, opts: { auth: { persistSession: boolean } }) => DemoDb;
  log?: (line: string) => void;
  /** Today, for the default anchor. */
  today?: () => string;
}

export function parseReviewDemoArgs(args: string[], today: string) {
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const window = flag('--race-window');
  let raceWindow: ReviewDemoOptions['raceWindow'];
  if (window) {
    const [from, to] = window.split(',');
    raceWindow = { from: from ?? '', to: to ?? '' };
  }
  return {
    apply: args.includes('--apply'),
    reset: args.includes('--reset'),
    anchor: flag('--anchor') ?? today,
    valenciaEventId: flag('--valencia-event'),
    raceWindow,
    extraFlags: (flag('--flags') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

/**
 * Guard → build → print → (only with --apply) write. Returns what it did, for tests.
 * Reads only SEED_SUPABASE_URL, SEED_SUPABASE_SERVICE_KEY, DEMO_EMAIL_DOMAIN and VERCEL_ENV.
 */
export async function runReviewDemo(args: string[], env: Record<string, string | undefined>, deps: RunDeps) {
  const log = deps.log ?? console.log;
  const opts = parseReviewDemoArgs(args, deps.today?.() ?? new Date().toISOString().slice(0, 10));
  const url = env.SEED_SUPABASE_URL;
  const target = assertReviewDemoTarget(url, env);
  const base = { anchor: opts.anchor, emailDomain: env.DEMO_EMAIL_DOMAIN, valenciaEventId: opts.valenciaEventId };
  const emails = demoEmails(demoEmailDomain(env.DEMO_EMAIL_DOMAIN));
  const mode = opts.apply ? '' : ' (dry run — pass --apply to write)';

  if (opts.reset) {
    const deletes = buildReviewDemoReset(base);
    log(`review-demo RESET → ${target}${mode}`);
    for (const d of deletes) log(`  delete ${d.table} where ${Object.entries(d.eq ?? {}).map(([k, v]) => `${k}=${v} and `).join('')}${d.column} in (${d.values.length})`);
    if (!opts.apply) return { target, applied: false, writes: [] as DemoWrite[], deletes };
    const sb = deps.createClient(url!, requireKey(env), { auth: { persistSession: false } });
    for (const d of deletes) {
      let q = sb.from(d.table).delete();
      for (const [k, v] of Object.entries(d.eq ?? {})) q = q.eq(k, v);
      const { error } = await q.in(d.column, d.values);
      if (error) throw new Error(`review-demo: delete ${d.table} failed: ${error.message}`);
      log(`  ✓ ${d.table}`);
    }
    log('  The Supabase auth user a sign-in created for each address is not removed (Authentication → Users).');
    return { target, applied: true, writes: [] as DemoWrite[], deletes };
  }

  const writes = buildReviewDemo({ ...base, raceWindow: opts.raceWindow, extraFlags: opts.extraFlags });
  log(`review-demo → ${target}${mode}`);
  log(`  runner: ${emails.runner} (${REVIEW_DEMO_IDS.runner})`);
  log(`  coach:  ${emails.coach} (${REVIEW_DEMO_IDS.coach})`);
  for (const w of writes) log(`  ${w.table}: ${w.rows.length}`);
  log(opts.raceWindow ? `  race window OPEN ${opts.raceWindow.from} → ${opts.raceWindow.to}` : '  race window closed (pass --race-window FROM,TO to open it)');
  if (!opts.apply) return { target, applied: false, writes, deletes: [] as DemoDelete[] };

  const sb = deps.createClient(url!, requireKey(env), { auth: { persistSession: false } });
  for (const w of writes) {
    const { error } = await sb.from(w.table).upsert(w.rows, { onConflict: w.onConflict, ...(w.ignoreDuplicates ? { ignoreDuplicates: true } : {}) });
    if (error) throw new Error(`review-demo: ${w.table} upsert failed: ${error.message}`);
    log(`  ✓ ${w.table}`);
  }
  log(`  Sign in: add ${emails.runner},${emails.coach} to DEV_FIXED_LOGIN_EMAILS on the dev deployment (docs/REVIEW-NOTES.md).`);
  return { target, applied: true, writes, deletes: [] as DemoDelete[] };
}

function requireKey(env: Record<string, string | undefined>): string {
  const key = env.SEED_SUPABASE_SERVICE_KEY;
  if (!key) throw new Error('review-demo: SEED_SUPABASE_SERVICE_KEY is required with --apply');
  return key;
}
