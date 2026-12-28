/**
 * The plan builder's product defaults. Each one is an OPEN question to Ofer
 * (design/plan-builder-prototype/NOTES.md) answered here with the prototype's
 * default, so the eventual answer is a one-line change. The native app reads the
 * same values from GET /api/plan-builder/config — never hardcode them client-side.
 */

/** NOTES Q1 — default publish mode and moment: scheduled, Friday 20:00 Israel time
 *  of the week BEFORE the plan week. (getDisplayWeekStart rolls only on Saturday 20:00,
 *  so runners see the new week ~24 h after it is published.) */
export const DEFAULT_PUBLISH_MODE: 'scheduled' | 'now' = 'scheduled';
export const DEFAULT_PUBLISH_WEEKDAY = 5; // 0 = Sunday … 5 = Friday
export const DEFAULT_PUBLISH_HOUR_IL = 20;
/** The same while `coach_plan_deadline` is on: entered by Saturday 14:00, out on Saturday at 18:00. */
export const DEADLINE_PUBLISH = { weekday: 6, hour: 18 } as const;

/** A scheduled publish this late (hours) is not sent by the cron any more: no plan write, no message, no
 *  watch. Someone on the staff publishes it by hand or sets a new time. 12 covers an outage of a whole evening
 *  or night; a plan at the default Friday 20:00 stops by Saturday 08:00, before its week begins on Sunday. */
export const LATE_PUBLISH_HOURS = 12;

/** NOTES Q2 — low-confidence flags are counted and shown but never block publishing. */
export const FLAGS_BLOCK_PUBLISH = false;

/** NOTES Q3 — after publishing, a change notifies only the groups/athletes it touches. */
export const CHANGE_NOTICE_SCOPE: 'affected' | 'everyone' = 'affected';

/** NOTES Q4 — "overwrite workouts already on the watch" is off by default. */
export const DEFAULT_OVERWRITE_WATCH = false;

/** NOTES Q5 — soft lock (shows who is editing + "ask them to finish") rather than merge. */
export const EDIT_LOCK_MODE: 'soft' | 'none' = 'soft';
export const PLAN_LOCK_TTL_SEC = 120;

/** NOTES Q6 — "copy last week" keeps every pace as-is (0 s/km shift). */
export const COPY_LAST_WEEK_PACE_SHIFT_SEC = 0;

/** Push backoff after Garmin 429, seconds; doubles per attempt up to the cap. */
export const PUSH_BACKOFF_BASE_SEC = 60;
export const PUSH_BACKOFF_MAX_SEC = 30 * 60;
/** Sends of one version to one runner, the first included, while our own reads fail; then it is the coach's to send again. */
export const PUSH_READ_TRIES = 4;
/** After Garmin was down the week is tried by itself up to this many times in all (about an hour); then it waits for a person. */
export const PUSH_DOWN_MAX_ATTEMPTS = 7;

/** From the start of the run: after this no further runner is taken, so the send in hand can end before the
 *  run is cut. cron/tick may run 60 s and does other work first; a person's send may run 300 s. */
export const TICK_SEND_BUDGET_SEC = 40;
export const NOW_SEND_BUDGET_SEC = 240;
/** A timed week still put off this long after its hour (about three runs) is reported. */
export const PUBLISH_DEFERRED_WARN_MIN = 15;

/** A timed week a run took this long ago and did not finish: the run was cut. Writing the week takes a second or two, and a
 *  run that is only slow does not finish a week that was given back (publishVersion). */
export const TIMED_TAKE_SEC = 120;
/** The same for a week a person published: their request may run 300 s. */
export const HAND_TAKE_SEC = 330;

export function planBuilderConfig(deadline = false) {
  return {
    defaultPublishMode: DEFAULT_PUBLISH_MODE,
    defaultPublishWeekday: deadline ? DEADLINE_PUBLISH.weekday : DEFAULT_PUBLISH_WEEKDAY,
    defaultPublishHourIL: deadline ? DEADLINE_PUBLISH.hour : DEFAULT_PUBLISH_HOUR_IL,
    flagsBlockPublish: FLAGS_BLOCK_PUBLISH,
    changeNoticeScope: CHANGE_NOTICE_SCOPE,
    defaultOverwriteWatch: DEFAULT_OVERWRITE_WATCH,
    editLockMode: EDIT_LOCK_MODE,
    lockTtlSec: PLAN_LOCK_TTL_SEC,
    copyLastWeekPaceShiftSec: COPY_LAST_WEEK_PACE_SHIFT_SEC,
  };
}
