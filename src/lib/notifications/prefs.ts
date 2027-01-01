// Per-user notification category preferences. Categories map to the push
// categories in src/lib/push.ts. A missing key = opted IN (receive everything),
// so defaults are all-on and nothing is silenced unless explicitly turned off —
// except for the staff exception below.
export const CATEGORIES = ['workouts', 'coach', 'achievements', 'program', 'teammates', 'news', 'events', 'management', 'plan_ready', 'sharing'] as const;
export type Category = (typeof CATEGORIES)[number];
export const DEFAULTS: Record<Category, boolean> = {
  workouts: true, coach: true, achievements: true, program: true, teammates: true, news: true, events: true, management: true,
  // Opt-in (Ofer, 2026-11-21): "notify me when the plan is published" — the button on השבוע's no-plan card.
  // Off until the member asks, so nobody gets a second ping beside the coach's own 'program' notice.
  plan_ready: false,
  // d0112: a teammate shared a workout with you / answered your share (lib/workout-shares). On by default, like
  // every member channel; no toggle renders it yet (NotificationPrefs.tsx lists its rows by hand) — the UI round
  // adds the row. Grouped under 'sharing' in lib/notifications/categories.ts.
  sharing: true,
};

/**
 * Categories a member turns on only by asking for them (DEFAULTS false for everyone): today `plan_ready`,
 * the "notify me when the plan is published" button. A group switch never turns one of these ON
 * (lib/notifications/categories.ts applyGroup) — "club on" is not "send me a second plan ping".
 */
export const OPT_IN_CATEGORIES: readonly Category[] = ['plan_ready'];

/**
 * Categories that default to OFF for staff (admin / coach / academy_coach).
 *
 * An admin's notifications should be about things that need them — a sign-up
 * waiting for approval, a bug report, a failed workout delivery. What they
 * actually got was the club's social firehose: kudos_activity alone is two
 * thirds of every row ever written, and an admin follows more people than
 * anyone. The signal was there; it was buried under other people's runs.
 *
 * This is a DEFAULT, not a rule: the toggle is still in Settings and a coach
 * who wants the social pings can turn `teammates` back on, which writes an
 * explicit `true` and wins over this list. That is why it lives here rather
 * than as a hard filter at the send sites — those can't be overridden.
 */
export const STAFF_QUIET_CATEGORIES: readonly Category[] = ['teammates'];

/**
 * The club's own account (role 'admin' — "Madregot Admin", the admin app's
 * login) is not a runner. Ofer, 2026-10-10: the admin must stop getting workout
 * notifications and get only the broad, running-the-club ones. So for it every
 * category except `management` is off, whatever its saved prefs say, and it is
 * left out of the club's runner audiences (lib/push.ts resolveAudience 'all',
 * allAthleteIds). Ofer's personal account is role 'runner' and is unaffected.
 */
export const CLUB_ACCOUNT_ROLE = 'admin';
export const isClubAccount = (role: string | null | undefined) => role === CLUB_ACCOUNT_ROLE;

/**
 * The all-categories baseline for this reader — everything on, minus the quiet
 * list for staff. Every "is this muted?" decision goes through here so the
 * send path, the badge counter and the Settings screen can't disagree about
 * what an untouched preference means.
 */
export function defaultsFor(isStaff?: boolean): Record<Category, boolean> {
  if (!isStaff) return { ...DEFAULTS };
  const out = { ...DEFAULTS };
  for (const c of STAFF_QUIET_CATEGORIES) out[c] = false;
  return out;
}

/**
 * S21: two switches that used to be part of a wider one. Each key names the category it came out of.
 *
 *  - `photos`: new photos (the session's photos, an imported day, photos found of you), out of `news`;
 *  - `week_summary`: the weekly recap and the weekly summary, out of `achievements`.
 *
 * While a member never set one, it FOLLOWS the category it came out of (their saved choice, else its baseline), so nobody
 * who muted news starts to get photos and nobody loses anything they get. Only an own `true` / `false` splits the two.
 * Stored in the same `notification_prefs` map: no migration. Not to be confused with `weekSummary` there, which is the
 * summary's own settings (days, hour, rows).
 *
 * Not in CATEGORIES, like GROUP_CHAT_CATEGORY: that list is what an untouched member has by default, and these have no
 * default of their own. No feature flag on purpose: with one, an unreadable flag would send photos to somebody who muted them.
 */
export const SPLIT_FROM = { photos: 'news', week_summary: 'achievements' } as const satisfies Record<string, Category>;
export type SplitCategory = keyof typeof SPLIT_FROM;
export const SPLIT_CATEGORIES = Object.keys(SPLIT_FROM) as SplitCategory[];
export const isSplitCategory = (v: unknown): v is SplitCategory => typeof v === 'string' && Object.hasOwn(SPLIT_FROM, v);

// Only a genuinely-unmigrated column should read as "everything on" — a
// blanket check here used to catch EVERY DB error (a transient hiccup
// included) and silently show all-defaults, which looked exactly like a
// saved "off" preference randomly flipping back to "on" on its own.
export function isMigrationMissing(error: { message?: string; code?: string } | null): boolean {
  return !!error && (/notification_prefs/.test(error.message || '') || error.code === '42703');
}

/**
 * What actually sits in `athletes.notification_prefs`: the category booleans,
 * plus the athlete's notification `language` (see notifications/locale.ts for
 * why the language is stored here rather than in a column or the UI's locale
 * cookie). Anything reading a category out of this object must tolerate the
 * extra key — `computeMutedAthleteIds` and `isKindMuted` both do, since they
 * only ever look up known category names.
 */
export type SavedPrefs = Partial<Record<Category | SplitCategory, boolean>> & {
  language?: string;
  /**
   * The academy's morning reminder (trainee-experience-v2 screen 9): on or off, and when
   * ("HH:MM", Israel, 5-minute grid). Absent = academy/morning-reminder.ts's default.
   */
  morningReminder?: { enabled: boolean; time: string };
  /** Quiet hours (notifications/quiet-hours.ts). Absent = on, 22:00–07:00. */
  quietHours?: { enabled: boolean; from: string; to: string };
  /** Whose finished runs buzz this member (TEAMMATE_RUNS_CATEGORY). Absent = readTeammateRuns' default. */
  teammateRuns?: { scope: 'all' | 'picked' | 'off'; picked: string[] };
};

// Merge a partial saved map over this reader's defaults so any category they
// have never touched still reads as its baseline (see defaultsFor — all-on for
// an athlete, social-quiet for staff). `language` passes straight through when
// set — it has no default here on purpose, so the client can tell "never chose
// one" apart from "chose Hebrew".
export function mergeWithDefaults(
  saved: SavedPrefs | null | undefined,
  isStaff?: boolean,
): Record<Category, boolean> & Omit<SavedPrefs, Category> {
  return { ...defaultsFor(isStaff), ...(saved || {}) };
}

/**
 * Which preference toggle governs each notification `kind`.
 *
 * scheduled_notifications records `kind`; a push carries `category`. The two
 * were never connected, so the app-icon badge — which counts rows in that
 * table — had no way to skip a notification the athlete had muted. Muting
 * "אימוני חברי הקבוצה" stopped the pushes but the badge still climbed for
 * every one of them, and kudos_activity alone is two thirds of all rows ever
 * written. This map is that missing connection; keep it in step with the
 * `category:` passed at each send site.
 */
export const KIND_CATEGORY: Record<string, Category | SplitCategory> = {
  // Other people's activity — the social pings.
  kudos_activity: 'teammates',
  kudos: 'teammates',
  like: 'teammates',
  comment: 'teammates',
  mention: 'teammates',
  member_message: 'teammates',
  follow: 'teammates',
  // Q-012: the same ❤️ / comment on a runner's own run, when a coach did it (lib/feed/notify.ts). The coach
  // talking to you, so the `coach` switch governs it, not "other people's activity".
  coach_kudos: 'coach',
  coach_comment: 'coach',
  // Your own training.
  training_before: 'workouts',
  activity_sync_editor: 'workouts',
  workout_detected: 'workouts',
  post_workout_prompt: 'workouts',
  shoe_limit: 'workouts',
  // 'workouts' and not 'program': this is not news about a plan being written, it is the
  // week that was written not being on the watch. It sits with `training_before` because it
  // answers the same question — is there training waiting for me tomorrow.
  watch_disconnected: 'workouts',
  // The one 20:00 reminder that replaced it (lib/watch/evening-reminder.ts).
  watch_evening: 'workouts',
  // The one reminder to a member whose runs reach us from nowhere (lib/data-sources/no-source-nudge.ts).
  connect_source: 'workouts',
  // A one-day send's "how it went", to the coach who sent it (lib/day-session/watch.ts).
  day_session_watch: 'management',
  // The academy's two test reminders (see academy/testReminders.ts). 'workouts' and not 'coach':
  // the coach asked for the test days ago and the trainee already said yes — these are messages
  // about the athlete's own training day, and they sit with `training_before` for the same reason.
  academy_test_before: 'workouts',
  academy_test_after: 'workouts',
  // The academy's morning reminder (academy/morning-reminder.ts): what you run today. Its
  // ledger rows (`academy_morning_ledger`) stay unmapped — isLedgerRow keeps them out of
  // every badge anyway.
  academy_morning: 'workouts',
  badge: 'achievements',
  // Race-day live milestones (lib/race-live): a club runner started / passed halfway / finished.
  race_live: 'events',
  // R6-07: an event they registered to is off (lib/events/cancelled.ts).
  event_cancelled: 'events',
  // To the staff only: a runner's official chip time came in from the organizer (lib/race-live/official-results-server.ts).
  race_official_result: 'management',
  // SC-4: the runner's OWN official result, to that runner only. 'events' — where race_live sits (no 'races' category).
  race_official_result_self: 'events',
  program_week_missing: 'program',   // push-only, to the routed staff (cron/tick): same switch as before, now by kind
  plan_pushed: 'program',
  plan_ready: 'plan_ready',
  // "אימון ליום אחד" published (lib/day-session): a session the coach wrote without a week.
  day_session: 'program',
  // b23 "coach is late": to the RSVPs of that day only — about the athlete's own session today.
  day_session_late: 'workouts',
  feedback_reply: 'coach',
  // "לבקש מכולם" (academy/test-request.ts): the coach asking for the trainee's last test.
  academy_test_request: 'coach',
  // The academy's test loop and plan sends (academy/loop-notify.ts, launch BL8).
  academy_test_invite: 'coach',
  academy_test_approved: 'coach',
  academy_test_rejected: 'coach',
  academy_goal_changed: 'coach',
  academy_goal_result: 'coach',
  academy_test_analysis: 'coach',
  academy_band_set: 'coach',
  academy_pace_update: 'coach',
  academy_removed: 'coach',
  academy_trainee_joined: 'coach',
  // The joined push when the trainee has no band yet (loop-notify notifyTraineeJoined).
  academy_band_missing: 'coach',
  academy_plan_saved: 'program',
  academy_missed_week: 'program',
  // To the coach: the trainee confirmed a test slot / submitted a result.
  academy_test_confirmed: 'coach',
  academy_test_other_time: 'coach',
  academy_test_submitted: 'coach',
  // Club-wide announcements and surveys.
  custom: 'news',
  survey: 'news',
  // Running the club. Staff-only by construction — nothing sends these to an
  // athlete — so the toggle exists to let a coach turn them DOWN, not up.
  signup_request: 'management',
  account_delete_request: 'management',
  content_report: 'management',
  group_change_request: 'management',
  academy_applicant: 'management',
  // To a trainee's own academy coach: planned runs missed in a row (academy/missed-streak-server.ts).
  academy_missed_streak: 'management',
  // To the leader of a pack, a runner: the same of their own pack, a count (academy/missed-streak-leaders-server.ts).
  missed_streak_leader: 'coach',
  // To a trainee's own academy coach: the trainee's Garmin link broke (academy/link-broken-server.ts).
  academy_link_broken: 'management',
  // A trainee signed in with neither a coach nor a band (loop-notify notifyTraineeJoined).
  academy_band_missing_no_coach: 'management',
  problem_report: 'management',
  workout_delivery_failed: 'management',
  sync_stalled: 'management',
  session_folder_failed: 'management',
  video_budget: 'management',
  // These two predate the channel and used to be sent with no category at all,
  // which made them the only staff alerts no toggle could reach. They go through
  // the same notifyStaff fan-out now, so they belong to the same channel.
  store_order: 'management',
  // הזמנת פודיום (lib/podium/notify): the round opening and its reminder are club news;
  // "over the budget — approve?" is the staff's; the runner's answer and an admin's edit are theirs.
  podium_round: 'news',
  podium_reminder: 'news',
  podium_approval: 'management',
  podium_locked: 'management',
  podium_update: 'news',
  feedback_alert: 'management',
  // A runner answered in their feedback thread, to the coach who wrote there last (lib/feedback/answer-notify.ts).
  feedback_answer: 'management',
  // A runner marked themself injured / paused (PUT /api/athletes/[id]/availability).
  availability_change: 'management',
  // A pain report (POST /api/pain-reports) to the runner's own coaches, and the 14-day
  // "no check-in" escalation (cron/tick). Named health data — see lib/feedback/pain.ts.
  pain_report: 'management',
  pain_no_checkin: 'management',
  // To the runner: "how is it today?" (cron/tick follow-up) and a coach's answer to a report.
  pain_followup: 'workouts',
  pain_reply: 'coach',
  // A coach's direct note to one runner, from the coach roster (POST /api/coach/message).
  coach_message: 'coach',
  // Tomorrow's pre-workout pushes waiting for an admin's OK (lib/notifications/approval.ts).
  push_approval: 'management',
  // The Sunday 19:00 weekly summary push (lib/weekly-summary/summary-push.ts, dry run for now) — like the weekly recap.
  week_summary: 'week_summary',
  // d0112 (lib/notifications/send.ts): broadcasts that used to call the push transport directly. Each keeps the
  // category it was already sent with, so muting behaves exactly as before; they are push-only (no inbox row).
  cheer: 'teammates',
  club_story: 'news',
  perk_new: 'news',
  photos_import: 'photos',
  photos_tagged: 'photos',
  // The session's photos are up (lib/quality-session/photos-server.ts). Until S21 it was sent with no category, so no switch
  // stopped it: whoever has news off gets no more of these either, which is what the settings screen says.
  session_photos: 'photos',
  // d0112 workout sharing (lib/workout-shares, flag notif_workout_share): a share to you, and the answer to yours.
  workout_share: 'sharing',
  workout_share_response: 'sharing',
  // Q-010 (gaps-notifications #2): kinds whose send site already passes a category but had no row
  // here, so muting stopped the push while the badge and inbox kept counting it. Each row is the
  // category its send site passes; notificationKindContract.test.ts keeps the two in step.
  // Run together (lib/runs, app/api/runs/meetups): every meetup push goes out under `teammates`.
  meetup_posted: 'teammates',
  meetup_accepted: 'teammates',
  meetup_promoted: 'teammates',
  meetup_message: 'teammates',
  meetup_time_changed: 'teammates',
  meetup_cancelled: 'teammates',
  meetup_reminder: 'teammates',
  meetup_soon: 'teammates',
  // A coach's feedback on a trainee's run (app/api/academy/feedback).
  academy_feedback: 'coach',
  // Joining the core team (app/api/admin/core-runners).
  core_welcome: 'achievements',
  // The pack leader's welcome to a new runner (lib/packs/welcome-server.ts). `pack_join`, to the leader, has its own switch
  // (notification_prefs.packJoins, off until asked for) and is sent to nobody without it: no row here.
  pack_welcome: 'teammates',
  // The one-day session's watch sync result, to the runner (lib/day-session/watch.ts).
  watch_sync: 'workouts',
  // Staff-only: champions waiting for approval (cron/tick), the plan builder's lock request and
  // parse result (lib/plan-builder/server.ts), and the week set-up being done (lib/week-setup).
  champions_pending: 'management',
  // A result that would enter a top 10 waits for an admin (lib/result-approval/notify.ts): role admin only.
  result_approval: 'management',
  plan_lock_release: 'management',
  plan_parse_done: 'management',
  plan_parse_failed: 'management',
  // To the coach who timed a trainee's week that did not go out (lib/plan-builder/timed-stopped.ts).
  plan_timed_stopped: 'management',
  // Friday 12:00, to a coach who still owes the coming week (lib/plan-builder/deadline-server.ts).
  plan_deadline: 'management',
  week_setup_done: 'management',
  quality_summary: 'management',
  // A first publish to the members (plan-builder publishVersion; a change is `plan_changed`, which
  // staff also get under `management`, so that one stays unmapped).
  plan_published: 'program',
  // B27: kinds that were sent with no category, so no switch stopped them. notifyAthlete (lib/push.ts) reads the category
  // from here when its caller names none. Nobody who never touched the switch gets anything different.
  // To the trainee, from or about their own coach:
  academy_week_moment: 'coach',
  academy_read_nudge: 'coach',
  academy_move_in_nudge: 'coach',
  academy_coach_assigned: 'coach',
  academy_coach_added: 'coach',
  // To whoever coaches or manages. Under `management`, not `coach`: the club's own account gets `management` only, and it
  // can be on these lists (a manager, a super user), so `coach` would silence it without being asked.
  academy_trainee_assigned: 'management',
  academy_trainee_removed: 'management',
  academy_coach_role_removed: 'management',
  academy_questions_answered: 'management',
  academy_goal_set: 'management',
  // To those who share the quality session or publish content; not all are staff, so the app has a row of its own for them.
  quality_session: 'management',
  session_folder: 'management',
  content_draft: 'management',
};

/**
 * B27: the kinds no switch governs, each with its reason. Everything else a person can be sent has a row in KIND_CATEGORY,
 * a category at its send site, or a switch of its own (OWN_SWITCH_KINDS); notificationEveryKindHasASwitch.test.ts checks it.
 */
export const ALWAYS_SENT_KINDS: Readonly<Record<string, 'approval' | 'account' | 'answer' | 'safety' | 'tool'>> = {
  approval: 'approval',            // "you're in": what a new member waits for
  academy_joined: 'approval',      // the same, for the academy
  'account-linked': 'account',     // a sign-in was joined to their account
  email_added: 'account',          // an address that can sign in was added to their account
  sign_in_changed: 'account',      // a password or another way in was set on their account
  role_granted: 'account',         // what they may do in the app changed
  story_editor: 'account',         // the same, for sharing the quality session
  pack_moved: 'account',           // their pack changed, or the answer to their own request to change it
  entry_nudge: 'account',          // approved and could not get in, or the account is not set up; sent by hand, to one person
  setup_snapshot: 'account',       // what is missing in a new account; once in its life
  payment_reminder: 'account',     // their own payment; by hand, once a month at most
  review_resolved: 'answer',       // the answer to a report they sent
  push_health: 'safety',           // to the owner: notifications do not arrive
  patrick: 'tool',                 // to the owner, from the owner's own tool
  push_test: 'tool',               // the "send me a test" button: a muted test would answer the wrong question
  send_approval: 'tool',           // to the owner: a group send waits for a yes; unheard, it is not sent
  move_check: 'tool',              // the owner's server check
};

/** Kinds with a switch outside the categories, and where it is saved. */
export const OWN_SWITCH_KINDS: Readonly<Record<string, string>> = {
  pack_join: 'notification_prefs.packJoins',
  birthday_year: 'story_prefs',
  annual_story: 'story_prefs',
};

/**
 * True when this kind belongs to a category the athlete explicitly muted.
 *
 * Deliberately absent from KIND_CATEGORY, and so never muted: ALWAYS_SENT_KINDS.
 * They send their push without a category too, so badge and push agree. An unrecognised kind also counts — a
 * kind added later should show up in the badge as an off-by-one, not disappear
 * from it silently.
 *
 * `isStaff` selects the baseline for a category the reader never touched, so a
 * coach's untouched `teammates` reads as muted (see STAFF_QUIET_CATEGORIES).
 * Note there is no early return on a missing `prefs` any more: "no saved
 * preferences at all" is exactly the state every existing coach is in, and it
 * has to resolve to the staff baseline rather than to receive-everything.
 */
export function isKindMuted(
  kind: string,
  prefs: Partial<Record<Category | SplitCategory, boolean>> | null | undefined,
  isStaff?: boolean,
  role?: string | null,
  opts?: KindCategoryOptions,
): boolean {
  const category = kindCategory(kind, opts);
  if (!category) return false;
  return isPushCategoryMuted(category, prefs, isStaff, role);
}

// ── S2: group chat as its own notification channel (flag group_chat_notif_kind, default off) ──
//
// A group-chat message ('group_chat_message') and an @mention in it ('group_chat_mention') have
// always had their own `kind`, but their pushes go out under `teammates` — the same switch as a
// like, a comment and a teammate's finished run — and KIND_CATEGORY has no row for them, so the
// inbox never treated them as muted. With the flag on they get their own channel, `group_chat`.
//
// `group_chat` is NOT in CATEGORIES on purpose: CATEGORIES is what the prefs API returns, what the
// Control Room grid lists and what the prefs PUT accepts, and with the flag off all three must stay
// exactly as they are. The flag-aware list is categoriesFor() below.
//
// Nobody's setting changes at the flip: a member who never touched `group_chat` inherits their
// EFFECTIVE `teammates` (saved, else the staff-quiet baseline), which is precisely what governed
// the chat pushes before. Only an explicit `group_chat` value splits the two.
export const GROUP_CHAT_CATEGORY = 'group_chat' as const;
export type PushCategory = Category | SplitCategory | typeof GROUP_CHAT_CATEGORY | typeof TEAMMATE_RUNS_CATEGORY;

// ── Runs of runners I picked (Ofer 12.12: "mark a runner, get a push every time they finish") ──
//
// "X finished a run" (`kudos_activity`) used to answer only to `teammates` — the same switch as a
// like on your own run — and since every member follows every other (follows/club-sync.ts) it was
// the whole club or nobody. It now has its own push category, `teammate_runs`, driven by
// `notification_prefs.teammateRuns = { scope: 'all' | 'picked' | 'off', picked: athleteId[] }`.
//
// Stored inside the existing jsonb: no migration. Only the new native screen writes the key.
//
// The default is calm (Q-014): a member who never chose gets DEFAULT_TEAMMATE_RUNS — only the runners
// they pick, nobody until they do — instead of a push for every run in the club. It is a default at
// READ time, nothing is written, so every explicit choice still wins (readTeammateRuns): a saved
// `teammateRuns`, then a saved `teammates` true (= all) / false (= off), then the staff-quiet baseline.
export const TEAMMATE_RUNS_CATEGORY = 'teammate_runs' as const;
export const TEAMMATE_RUN_SCOPES = ['all', 'picked', 'off'] as const;
export type TeammateRunsScope = (typeof TEAMMATE_RUN_SCOPES)[number];
export interface TeammateRuns { scope: TeammateRunsScope; picked: string[] }
/** What a member who never chose gets: runs of picked runners only, and nobody picked yet. */
export const DEFAULT_TEAMMATE_RUNS: Readonly<TeammateRuns> = { scope: 'picked', picked: [] };
/** Cap on picked runners: the club is ~25 people; this only bounds a hostile body. */
export const MAX_PICKED_RUNNERS = 100;

/** The saved choice, or null while the member never set one (readTeammateRuns has the default). */
export function readSavedTeammateRuns(prefs: unknown): TeammateRuns | null {
  const t = (prefs as { teammateRuns?: unknown } | null | undefined)?.teammateRuns as Partial<TeammateRuns> | undefined;
  if (!t || typeof t !== 'object' || !TEAMMATE_RUN_SCOPES.includes(t.scope as TeammateRunsScope)) return null;
  const picked = Array.isArray(t.picked) ? t.picked.filter((x): x is string => typeof x === 'string') : [];
  return { scope: t.scope as TeammateRunsScope, picked };
}

/**
 * The effective choice, shared by the screen and the send path: saved, else `off` when `teammates` is
 * muted (explicitly, staff baseline or club account), else `all` when the member explicitly turned
 * `teammates` on, else the calm default.
 */
export function readTeammateRuns(prefs: unknown, isStaff?: boolean, role?: string | null): TeammateRuns {
  const saved = readSavedTeammateRuns(prefs);
  if (saved) return saved;
  const p = prefs as Record<string, unknown> | null | undefined;
  if (isPushCategoryMuted('teammates', p, isStaff, role)) return { scope: 'off', picked: [] };
  if (p?.teammates === true) return { scope: 'all', picked: [] };
  return { scope: DEFAULT_TEAMMATE_RUNS.scope, picked: [...DEFAULT_TEAMMATE_RUNS.picked] };
}

/** Validates a PATCH body's `teammateRuns`; null = 400. Dedupes, drops non-strings. */
export function readTeammateRunsPatch(v: unknown): TeammateRuns | null {
  if (!v || typeof v !== 'object') return null;
  const t = v as Record<string, unknown>;
  if (!TEAMMATE_RUN_SCOPES.includes(t.scope as TeammateRunsScope)) return null;
  if (!Array.isArray(t.picked) || t.picked.length > MAX_PICKED_RUNNERS) return null;
  if (!t.picked.every((x) => typeof x === 'string' && /^[0-9a-f-]{8,64}$/i.test(x))) return null;
  return { scope: t.scope as TeammateRunsScope, picked: [...new Set(t.picked as string[])] };
}

/**
 * Does this reader get "<runner> finished a run"? Mirrors isPushCategoryMuted for the category,
 * plus the one thing a category can't know: which runner it is about.
 */
export function teammateRunAllowed(
  runnerId: string, prefs: Partial<Record<string, unknown>> | null | undefined, isStaff?: boolean, role?: string | null,
): boolean {
  if (isPushCategoryMuted(TEAMMATE_RUNS_CATEGORY, prefs, isStaff, role)) return false;
  const runs = readTeammateRuns(prefs, isStaff, role);
  return runs.scope !== 'picked' || runs.picked.includes(runnerId);
}
export const GROUP_CHAT_KINDS: readonly string[] = ['group_chat_message', 'group_chat_mention'];

export interface KindCategoryOptions {
  /** group_chat_notif_kind is on: the group-chat kinds resolve to `group_chat`. */
  groupChatKind?: boolean;
}

/** The switch that governs `kind` (undefined = none). Off = KIND_CATEGORY exactly as before. */
export function kindCategory(kind: string, opts?: KindCategoryOptions): PushCategory | undefined {
  if (opts?.groupChatKind && GROUP_CHAT_KINDS.includes(kind)) return GROUP_CHAT_CATEGORY;
  // Muted only by `off` (isPushCategoryMuted). `picked`, the default included, is a filter and not a
  // mute: a run of a runner nobody picked never becomes a row, so the rows that exist still count.
  if (kind === 'kudos_activity') return TEAMMATE_RUNS_CATEGORY;
  return KIND_CATEGORY[kind];
}

/** The categories a member can switch: CATEGORIES, plus `group_chat` while the flag is on. */
export function categoriesFor(opts?: KindCategoryOptions): readonly PushCategory[] {
  return opts?.groupChatKind ? [...CATEGORIES, GROUP_CHAT_CATEGORY] : CATEGORIES;
}

/**
 * Is this push category muted for this reader? The one rule the send path (push.ts
 * computeMutedAthleteIds), the badge and the inbox share. For a `Category` it is the rule
 * isKindMuted always had; `group_chat` falls back to `teammates` while it is unset, and a SPLIT_FROM
 * category to the one it came out of.
 */
export function isPushCategoryMuted(
  category: PushCategory,
  prefs: Partial<Record<string, unknown>> | null | undefined,
  isStaff?: boolean,
  role?: string | null,
): boolean {
  if (isClubAccount(role) && category !== 'management') return true;
  if (category === TEAMMATE_RUNS_CATEGORY) {
    // `picked` is not muted as a category: the runner filter (teammateRunAllowed) decides.
    const saved = readSavedTeammateRuns(prefs);
    if (saved) return saved.scope === 'off';
    return isPushCategoryMuted('teammates', prefs, isStaff, role);
  }
  if (category === GROUP_CHAT_CATEGORY) {
    const own = prefs?.[GROUP_CHAT_CATEGORY];
    if (typeof own === 'boolean') return own === false;
    return isPushCategoryMuted('teammates', prefs, isStaff, role);
  }
  if (isSplitCategory(category)) {
    const own = prefs?.[category];
    if (typeof own === 'boolean') return own === false;
    return isPushCategoryMuted(SPLIT_FROM[category], prefs, isStaff, role);
  }
  const saved = prefs?.[category];
  if (saved === undefined) return defaultsFor(isStaff)[category] === false;
  return saved === false;
}

/** The effective SPLIT_FROM switches for the prefs screen (true = on): the member's own choice, else what they follow. */
export function splitChoices(
  prefs: Partial<Record<string, unknown>> | null | undefined, isStaff?: boolean, role?: string | null,
): Record<SplitCategory, boolean> {
  return Object.fromEntries(
    SPLIT_CATEGORIES.map((c) => [c, !isPushCategoryMuted(c, prefs, isStaff, role)]),
  ) as Record<SplitCategory, boolean>;
}

/** The effective `group_chat` switch for the prefs screen (true = on). */
export function groupChatEnabled(prefs: Partial<Record<string, unknown>> | null | undefined, isStaff?: boolean, role?: string | null): boolean {
  return !isPushCategoryMuted(GROUP_CHAT_CATEGORY, prefs, isStaff, role);
}

/**
 * Idempotency-sentinel rows stash their dedup tag in `url` as `#ledger:<tag>`
 * (post-workout prompts, the training-day reminder cron, workout-watch). They
 * are bookkeeping, not messages: GET /api/notifications/inbox has always
 * excluded them, but the badge counters did not, so 77 of them — 26 written
 * with audience_type 'all', hence matching every athlete — were being counted
 * as unread notifications nobody could ever open or clear.
 */
export function isLedgerRow(url: string | null | undefined): boolean {
  return String(url || '').startsWith('#ledger:');
}
