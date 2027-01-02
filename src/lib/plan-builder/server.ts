import { writeUnanswered } from '@/lib/supabase/no-answer';
import { createHash } from 'crypto';
import { createServerClient } from '@/lib/supabase/server';
import { saveWorkoutsToLibrary } from '@/lib/workouts/library';
import { parseWorkoutPlan, EmptyParseError, ParseTimeoutError } from '@/lib/ai/parser';
import type { DaySoFar } from '@/lib/ai/finished-days';
import { lineReader } from '@/lib/academy/one-line-reader';
import { unreadableFile } from '@/lib/ai/media-type';
import type { ParsedWeeklyPlan, ParsedWorkout } from '@/lib/ai/types';
import { normalizeParsedWorkouts, normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { markWaits } from '@/lib/plans/lap-waits';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { badDayBody, settleDays } from '@/lib/plans/bad-day';
import { NOT_IN_PACE_GROUP, clubPaceGroupOf, type PaceGroupKey, type PaceGroupSource } from '@/lib/plans/pace-group';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { PacksDiffer, sameWeek, unifyPacks, packsWithLists, UnsentWeek, type ReplaceUnsent } from './from-packs';
import { revalidateWeeklyPlans } from '@/lib/plans/cache';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { matchAtPublish, PUBLISH_MATCH_LONG_MS } from '@/lib/plans/match-at-publish';
import { isManualPlan, noClubWeekIds } from '@/lib/plans/scope-server';
import { lastTakenBack, takenBackIds } from '@/lib/plans/given-plan';
import { leftBehind, nothingNew, oldStaysAnswer, stayedAnswer, takenOffAnswer } from '@/lib/watch/old-stays';
import { daysToSend, pushWeekToAthlete, type PushResult } from '@/lib/garmin/push-week';
import { heldAs, watchMessageHeld } from '@/lib/notifications/send-approval';
import { paceAlertsFor } from '@/lib/academy/pace-alerts';
import { notifyAthlete, notifyAthletes, type NotifyAthleteOptions, type NotifyResult } from '@/lib/push';
import { isPushCategoryMuted } from '@/lib/notifications/prefs';
import { recipientsForKind } from '@/lib/notifications/routing';
import { planChangedStaffCopy, planLockReleaseCopy, planParsedCopy, planParseFailedCopy, planPublishedCopy, planReadyCopy } from '@/lib/notifications/catalog';
import { COACH_ID } from '@/lib/constants';
import { youthAthleteIds } from '@/lib/youth/world';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { listOfIndex, resolveGroup, addDaysToDateStr, israelToday } from '@/lib/utils';
import { numberWeek } from '@/lib/ai/step-order';
import { onePracticeWeek } from '@/lib/plans/one-practice';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { annotatePlan, stripAnnotations } from './provenance';
import { affectedGroups, changeMessage, diffPlans, type GroupNo } from './diff';
import { DraftChanged, DraftIsOut, NO_DRAFT, bodyRev, draftVersionOf } from './draft-version';
import { lockView, mayTakeLock, type LockRow } from './lock';
import { SEND_LOCK_TTL_SEC } from '@/lib/watch/send-lock';
import { lastPartsOf, ranNumbers, usedPartsOf } from './last-parts';
import { freeCopiedParts } from './copied-parts';
import { CLUB, WeekBusy, WeekChanged, holdWeeks, inWeekTurn, storedWeekVersion, workoutsOf } from '@/lib/plans/week-guard';
import { withFirstBy } from '@/lib/plans/first-by';
import { prepWeekFor } from './prep';
import { daysAlike, daysApart, isKept, joinDraft, olderPageDays, toldOf, weekVersionOf, withoutCleared } from './week-version';
import { GARMIN_DOWN, classifyPushError, nextRetryAt, reasonCode, sinceOf, withSince, withoutSince, NOTHING_NEW, sentNoWorkout, withNoWorkout } from './push-status';
import { isFeatureEnabled } from '@/lib/features/server';
import { withTimeout } from '@/lib/with-timeout';
import { programWeekUrl } from '@/lib/academy/member-links';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { CHANGE_NOTICE_SCOPE, LATE_PUBLISH_HOURS, COPY_LAST_WEEK_PACE_SHIFT_SEC, DEFAULT_OVERWRITE_WATCH, NOW_SEND_BUDGET_SEC, PUBLISH_DEFERRED_WARN_MIN, PUSH_DOWN_MAX_ATTEMPTS, PUSH_READ_TRIES, HAND_TAKE_SEC, TIMED_TAKE_SEC } from './constants';
import { shiftPaces } from './schedule';
import { keepOverwritten, keepReplaced } from './timed-beside';
import { carryMark, lacksMark } from '@/lib/plans/carry-mark';
import { hasDayWithoutNumbers, keepSavedKeys, lostNumbers } from '@/lib/plans/keep-keys';
import { ownPacks, rowOf, withOwnPacks } from './pack-weeks';
import { claimTold, firstTelling, mayTellOfVersion, nextRoundHour, onlyMarks, ownWeeks, planTellSince, standing, tellAt, tellWeek } from './week-told';
import { hourPeople } from './week-told-clock';
import { errorCode, noteSwallowed, swallow } from '@/lib/errors/swallowed';

/**
 * Where a plan push opens. Both must be push targets (lib/notifications/push-targets.ts):
 * the old `/today` and `/coach/plan` were known to neither client, so a tap 404'd on
 * the web and fell to the home screen in the app.
 */
export const PLAN_RUNNER_URL = '/dashboard';
/**
 * WG-09: a week that is not on the home screen yet (Saturday's 18:00 publish, before the 20:00 turn) opens as itself: the home
 * still shows the week that is closing. The app reads `week` for these two kinds and shows the reader their own week, a trainee
 * too; `planPushedUrl`'s academy link is not used, because without the app's academy home it opens the notifications.
 */
const planOutUrl = (week: string, now = new Date()) => (week.slice(0, 10) > getDisplayWeekStart(now) ? programWeekUrl(week.slice(0, 10)) : PLAN_RUNNER_URL);
export const PLAN_STAFF_URL = '/dashboard/week';

type Db = ReturnType<typeof createServerClient>;

export class MigrationPending extends Error { code = 'migration_pending'; }
function check<T>(r: { data: T; error: any }): T {
  if (r.error) {
    if (r.error.code === '42P01' || /does not exist|schema cache/i.test(r.error.message || '')) throw new MigrationPending('migration 187 not applied');
    throw new Error(r.error.message);
  }
  return r.data;
}

export interface VersionRow {
  id: string; week_start: string; plan_id: string | null; version: number; body: ParsedWeeklyPlan;
  state: 'draft' | 'scheduled' | 'published' | 'superseded' | 'unpublished';
  publish_at: string | null; publish_opts: PublishOpts | null; published_at: string | null;
  /** null / absent = the group week. Set = one academy trainee's own week (migration 198). */
  athlete_id?: string | null;
  /** `rev`: which save of the body this is (./draft-version). */
  source?: { rev?: string; /** Who saved it last (saveDraft): `created_by` is only who began it. */ lastBy?: string; /** `<rev>.<hash of what was sent>`, when the save changed it (saveDraft). */ sent?: string; kind?: string; /** A send whose sender asked to tell nobody (./week-told). */ quiet?: boolean;
    /** A trainee's draft: which week it was begun on (./week-version.ts weekVersionOf), so a day changed since is seen at the publish. */ seen?: string;
    /** The website's unsent week this draft replaces, by the coach's own yes (unsentWeekToReplace). */ replaces?: string;
    /** Who was told by a stopped publish, and which days. Nobody else was. */ told?: { by: string; days: number[] }[];
    /** Every day a stopped publish or save named for this draft (toldDays of the week). */ named?: number[];
    /** The last save that was stopped for another version than the draft's (olderPageDays): the same page's next save goes, as the answer says. */ stopped?: { saw: string; by: string; days: number[] }; /** When the coach took the week back. */ takenBackAt?: string;
    /** A trainee's: the week that was taken back, as its row holds it (storedWeekVersion). Another one there is a coach's new work. */ takenBackWeek?: string;
    /** The withdrawn week a write put away for its own days, and when: its days were not taken out by somebody. */ cleared?: { week: string; at: string };
    /** A timed week: who timed it, and for which hour (`publish_at`). They are told when it does not go out (./timed-stopped.ts). */ timedBy?: string; timedFor?: string;
    /** A save took this hour off the week, and nobody timed it again: said on the deadline card while it is a draft (./deadline.ts). */ lostHour?: string;
    /** The hour it did not go out at because its trainee was not in the academy then, and who timed it (./timed-may.ts). Until it is saved or timed again. */ left?: { at: string; by?: string };
    /** When a timed publish took this version (takeTimed). Without `published_at` it did not finish. */ clockAt?: string;
    /** The same for a week a person published (claimDraft). */ takenAt?: string;
    /** A person's publish of this draft was cut (giveBackHand): nobody was told or sent it. Until the next publish takes it. */ cutAt?: string } | null;
  /** Who wrote the draft: the person behind a scheduled publish, which nobody is signed in for. */
  created_by?: string | null;
}
export interface PublishOpts { notify: boolean; push: boolean; overwriteWatch: boolean; message?: string | null; scope?: 'affected' | 'everyone';
  /** Switch saturday_plan_push: 'hour' = the coach chose neither "now" nor a time, so it is told at the next round hour (./week-told). */ announce?: 'now' | 'hour';
  /** Only one pack's own week changed (./pack-week-publish): nobody else is sent to or told, also when the watches had nothing yet. */ packAlone?: true;
  /** "Week X of the preparation", as the coach typed it: before the number by the club's dates (./prep). */ prepWeek?: number }

// ── Parse jobs ──────────────────────────────────────────────────────────────

export interface ParseInput { text?: string; imageBase64?: string; imageMediaType?: string }

const kindOf = (input: ParseInput) => (input.imageBase64 ? (input.imageMediaType === 'application/pdf' ? 'pdf' : 'image') : 'text');

/** A reading runs inside its request (300 s, parse-jobs/route.ts). One that is open for longer was cut and will not end. */
const READING_ENDS_MS = 6 * 60_000;
const OPEN = ['queued', 'running'];
/** A draft of lib/academy/programme: not listed or opened as a reading of the week. */
export const ACADEMY_PROGRAMME_STAGE = 'academy_programme';
/** The same for a draft of ./group-week.ts. */
export const GROUP_WEEK_STAGE = 'group_week';
export const isCoachDraft = (stage: unknown) => stage === ACADEMY_PROGRAMME_STAGE || stage === GROUP_WEEK_STAGE;
/**
 * For how long the same file is given the reading that has it. Shorter than READING_ENDS_MS: the app stops waiting after 5
 * minutes, and its "try again" must not meet a dead one. A reading starts right after the reply, so one that is still
 * `queued` later than this did not start.
 */
const SAME_READING_MS: Record<string, number> = { queued: 30_000, running: 5 * 60_000 };
/** How far back a coach still finds a reading that ended. Nothing records that it was collected. */
const READINGS_KEPT_MS = 24 * 3600_000;
const since = (ms: number) => new Date(Date.now() - ms).toISOString();

/**
 * A reading of this file for this week, or the one this coach already has running (`started` false: it is not run again).
 * What was sent is known by its hash, kept in `result` until the reading's own result takes its place.
 */
export async function startParseJob(db: Db, weekStart: string, input: ParseInput, by: string): Promise<{ id: string; started: boolean }> {
  const file = createHash('sha256').update(JSON.stringify([input.text ?? '', input.imageBase64 ?? ''])).digest('hex');
  const mine = () => db.from('plan_parse_jobs').select('id, status, created_at, result').eq('created_by', by).eq('week_start', weekStart);
  let id: string | undefined;
  try {
    // The last one is read first: two requests at the same moment then make the same id, and only one of them gets it.
    const last = check(await mine().order('created_at', { ascending: false }).limit(1)) as Array<{ id: string }>;
    const open = check(await mine().in('status', OPEN).gte('created_at', since(SAME_READING_MS.running))) as Array<{ id: string; status: string; created_at: string; result: { file?: string } | null }>;
    const same = open.find((j) => j.result?.file === file && Date.parse(j.created_at) > Date.now() - SAME_READING_MS[j.status]);
    if (same) return { id: same.id, started: false };
    const h = createHash('sha256').update([by, weekStart, file, last[0]?.id ?? ''].join('|')).digest('hex');
    id = `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
  } catch (e) {
    noteSwallowed('plan-builder.sameReading', e); // not known: a second reading is better than none. With no table the insert says so
  }
  const { data, error } = await db.from('plan_parse_jobs')
    .insert({ ...(id ? { id } : {}), week_start: weekStart, input_kind: kindOf(input), created_by: by, status: 'queued', stage: 'upload', result: { file } })
    .select('id').single();
  if (id && error?.code === '23505') return { id, started: false };
  return { id: (check({ data, error }) as { id: string }).id, started: true };
}

/** This coach's own readings of a week: the running ones and those that ended in the last day, newest first. Nothing of what is in them. */
export async function listParseJobs(db: Db, weekStart: string, by: string) {
  const rows = check(await db.from('plan_parse_jobs').select('id, status, stage, input_kind, started_at, finished_at, created_at')
    .eq('created_by', by).eq('week_start', weekStart).neq('status', 'cancelled').gte('created_at', since(READINGS_KEPT_MS))
    .order('created_at', { ascending: false }).limit(20)) as any[];
  // One programme for the academy (item 156) is a row of this table too, and not a reading of this week.
  return rows.filter((r) => !isCoachDraft(r.stage)).filter((r) => !OPEN.includes(r.status) || Date.parse(r.created_at) > Date.now() - READING_ENDS_MS).map((r) => {
    const { id, status, stage, inputKind, elapsedSec } = jobView(r);
    return { id, status, stage, inputKind, elapsedSec, createdAt: new Date(r.created_at).toISOString() };
  });
}

const SWITCH_WAIT_MS = 2_000;

/**
 * Switch plan_days_while_reading: the days a reading has finished are kept beside the file's hash in `result`, until the
 * reading's own result takes its place. Only names. Null = the switch is off, or what is there now was not read.
 */
async function daysWhileReading(db: Db, id: string, by: string | null) {
  try {
    // The reading itself waits for this answer: with none in time, it goes on as with the switch off.
    if (!by || !(await withTimeout(isFeatureEnabled('plan_days_while_reading', by, db), SWITCH_WAIT_MS, 'plan_days_while_reading'))) return null;
    const { file } = (check(await db.from('plan_parse_jobs').select('result').eq('id', id).single()) as { result: { file?: string } | null }).result ?? {};
    let next: DaySoFar[] | null = null, writing: Promise<void> | null = null, over = false;
    const write = async () => {
      await null;   // `writing` is set before anything here can end
      try {
        while (next) {
          const days: DaySoFar[] = next;
          next = null;
          // Only while it runs: a reading the coach stopped stays as it is.
          check(await db.from('plan_parse_jobs').update({ result: { file, ...(days.length ? { days } : {}) } }).eq('id', id).eq('status', 'running').select('id'));
        }
      } catch (e) { noteSwallowed('plan-builder.daysWhileReading', e); } finally { writing = null; }
    };
    return {
      /** One write at a time; what came meanwhile goes in the next one. */
      say: (days: DaySoFar[]) => { if (!over) { next = days; writing ??= write(); } },
      /** Nothing is written after it. */
      end: async () => { over = true; next = null; await writing; },
      /** The row's `result` with no days in it. */
      without: { result: { file } },
    };
  } catch (e) { noteSwallowed('plan-builder.daysWhileReading', e); return null; }
}

/** Runs after the reply (next/server `after`). The coach's phone only polls. `week` = whose builder the push opens. */
export async function runParseJob(db: Db, id: string, input: ParseInput, notifyId: string | null, week?: string) {
  const url = `${PLAN_STAFF_URL}?job=${id}${week ? `&week=${week}` : ''}`;
  const cancelled = async () => (check(await db.from('plan_parse_jobs').select('status').eq('id', id).single()) as any)?.status === 'cancelled';
  await db.from('plan_parse_jobs').update({ status: 'running', stage: 'reading', started_at: new Date().toISOString() }).eq('id', id);
  const early = await daysWhileReading(db, id, notifyId);
  const dropDays = async () => { if (early) await db.from('plan_parse_jobs').update(early.without).eq('id', id).eq('status', 'cancelled'); };
  try {
    const reader = input.imageBase64 ? undefined : await lineReader(() => db);
    const plan = await parseWorkoutPlan(input, early?.say, reader);
    await early?.end();
    if (await cancelled()) return void await dropDays();
    await db.from('plan_parse_jobs').update({ stage: 'checking' }).eq('id', id);
    const result = annotatePlan({ ...normalizeWorkoutParts(plan), restDays: plan.restDays });
    await db.from('plan_parse_jobs').update({ status: 'done', stage: 'done', result, finished_at: new Date().toISOString() }).eq('id', id);
    if (notifyId) {
      await notifyAthlete({
        athleteId: notifyId, kind: 'plan_parse_done', category: 'management', url,
        copy: (locale) => planParsedCopy(locale, { flagCount: result.flagCount }),
      }).catch(swallow('plan-builder.parseDoneNotify'));
    }
  } catch (err: any) {
    await early?.end();
    if (await cancelled().catch(() => false)) return void await dropDays();
    const file = unreadableFile(err);   // its message is for the coach
    const code = err instanceof EmptyParseError ? 'empty_parse'
      : file ? file.code
      : err instanceof ParseTimeoutError ? 'parse_timeout'
      : /credit balance/i.test(err?.message || '') ? 'insufficient_credits'
      : err?.status === 429 || err?.status === 529 ? 'rate_limited' : 'parse_failed';
    // Nobody waits for an answer here, so without this a failed reading is in no log.
    if (!file) reportRouteError('plan-builder/parse-job', err, { jobId: id, code });
    await db.from('plan_parse_jobs').update({ ...early?.without, status: 'failed', error_code: code, error: String(file?.message || err?.message || err).slice(0, 500), finished_at: new Date().toISOString() }).eq('id', id);
    // The screen says it can be closed until the reading is ready: a reading that failed is told too.
    if (notifyId) {
      await notifyAthlete({
        athleteId: notifyId, kind: 'plan_parse_failed', category: 'management', url,
        copy: (locale) => planParseFailedCopy(locale),
      }).catch(swallow('plan-builder.parseFailedNotify'));
    }
  }
}

/** `me`: whoever asks. The days read so far are only for the coach whose reading it is, and only while it runs. */
export function jobView(row: any, now = Date.now(), me?: string) {
  const start = Date.parse(row.started_at || row.created_at);
  const end = row.finished_at ? Date.parse(row.finished_at) : now;
  const days: DaySoFar[] | undefined = me && row.created_by === me && row.status === 'running' && now - Date.parse(row.created_at) < READING_ENDS_MS ? row.result?.days : undefined;
  // `result` is left out until there is one: the phone app reads this answer, and an empty value there is not the same as no field.
  return {
    id: row.id, status: row.status, stage: row.stage, inputKind: row.input_kind,
    elapsedSec: Math.max(0, Math.round((end - start) / 1000)),
    ...(row.status === 'done' && row.result != null ? { result: onePracticeWeek(numberWeek(row.result)) } : {}),
    error: row.status === 'failed' ? { code: row.error_code, message: row.error } : null,
    ...(days?.length ? { daysSoFar: days } : {}),
  };
}

// ── Whose week ──────────────────────────────────────────────────────────────
//
// Every version / lock / weekly_plans query below is scoped by `who`: null = the group week,
// a uuid = that trainee's own week (migration 198). The two streams must never cross — an
// unscoped draft lookup, supersede or unpublish would mix a trainee's week into the club's.

export type Who = string | null;

/** `.is('athlete_id', null)` for the group, `.eq('athlete_id', X)` for a trainee. */
export function scopeTo<Q extends { is: (c: string, v: null) => Q; eq: (c: string, v: string) => Q }>(q: Q, who: Who): Q {
  return who ? q.eq('athlete_id', who) : q.is('athlete_id', null);
}

const missingAthleteCol = (e: any) => !!e && (e.code === '42703' || e.code === 'PGRST204') && /athlete_id/.test(e.message || '');

/**
 * Runs a versions/locks query scoped to `who`. The GROUP path keeps working before migration
 * 198 (the column is missing → the same query unscoped, which is exactly today's behaviour);
 * a TRAINEE path never falls back — it throws MigrationPending (→ 503), so nothing is ever
 * written to the group week on a trainee's behalf.
 */
async function scoped<T>(who: Who, make: (scope: boolean) => PromiseLike<{ data: any; error: any }>): Promise<T> {
  const r = await make(true);
  if (r.error && missingAthleteCol(r.error)) {
    if (who) throw new MigrationPending('migration 198 not applied');
    return check(await make(false)) as T;
  }
  return check(r) as T;
}

// ── Versions ────────────────────────────────────────────────────────────────

export async function versionsFor(db: Db, week: string, who: Who = null): Promise<VersionRow[]> {
  const vs = await storedVersions(db, week, who);
  if (who) return vs;
  return Promise.all(vs.map((v) => (v.state === 'published' ? everyPack(db, v) : v)));
}
/** The rows as stored, without a week that was only kept (./timed-beside). */
async function storedVersions(db: Db, week: string, who: Who): Promise<VersionRow[]> {
  return (await scoped<VersionRow[]>(who, (sc) => {
    const q = db.from('weekly_plan_versions').select('*').eq('week_start', week);
    return (sc ? scopeTo(q as any, who) : q).order('version', { ascending: false });
  }))?.filter((v) => !isKept(v)) || [];
}
/** Set on versions recorded for a save made outside the builder (recordPublishedVersion). */
const recordedFrom = (v: VersionRow) => (v as { source?: { kind?: string } | null }).source?.kind;
/**
 * A web-planner week used to be recorded with pack 1's list only. Read together with its plan row,
 * which still has all three, so the builder shows (and an edit starts from) every pack's paces.
 * Packs that one list can't hold stay as recorded: the save is what refuses (assertOneWeek).
 */
async function everyPack(db: Db, v: VersionRow): Promise<VersionRow> {
  if (!recordedFrom(v) || !v.plan_id || v.athlete_id) return v;
  const row = check(await db.from('weekly_plans').select('parsed_workouts').eq('id', v.plan_id).maybeSingle()) as { parsed_workouts?: { group1?: ParsedWeeklyPlan } } | null;
  const first = row?.parsed_workouts?.group1?.workouts;
  if (!Array.isArray(first) || !sameWeek(first, v.body?.workouts ?? [])) return v;
  const one = unifyPacks(row!.parsed_workouts);
  return one && one !== 'differ' ? { ...v, body: one } : v;
}
/** Refuses a club week already sent whose packs one list can't hold (./from-packs). */
async function assertOneWeek(db: Db, week: string) {
  const rows = check(await db.from('weekly_plans').select('parsed_workouts, status, created_at').eq('coach_id', COACH_ID).eq('week_start_date', week).is('athlete_id', null).order('created_at', { ascending: false }).limit(1)) as Array<{ parsed_workouts: unknown; status: string }> | null;
  const row = rows?.[0];
  if (row && SENT_STATUSES.has(row.status) && unifyPacks(row.parsed_workouts) === 'differ') throw new PacksDiffer();
}
/**
 * A per-pack week the website stored and nobody sent. The builder shows only its own versions, so the coach starts
 * from an empty week and the publish replaces every pack's list unseen. Throws for an app that can ask; answers which
 * stored week the coach said "replace" about, to be kept with the draft so they are asked once. The club's row keeps its
 * id over every save, so the week is known by its content: another one stored in the same row is asked about again.
 * Not covered: a week stored after a publish was scheduled. When its hour comes nobody is there to ask.
 */
async function unsentWeekToReplace(db: Db, week: string, vs: VersionRow[], r: ReplaceUnsent): Promise<string | undefined> {
  if (!r.asksBeforeReplace && !r.replaceUnsent) return undefined;
  const rows = check(await db.from('weekly_plans').select('id, parsed_workouts, status, created_at').eq('coach_id', COACH_ID).eq('week_start_date', week).is('athlete_id', null).order('created_at', { ascending: false }).limit(1)) as Array<{ id: string; parsed_workouts: unknown; status: string }> | null;
  const row = rows?.[0];
  const packs = packsWithLists(row?.parsed_workouts);
  if (!row || SENT_STATUSES.has(row.status) || !packs.length) return undefined;
  const seen = `${row.id}.${bodyRev(row.parsed_workouts)}`;
  if (draftOf(vs)?.source?.replaces === seen) return undefined;
  // This very week was a version (it was taken back), so the builder showed it with every pack, unless one list can't
  // hold them. An older record holds pack 1's list only.
  const one = unifyPacks(row.parsed_workouts);
  if (one && one !== 'differ') {
    const shown = [one.workouts, (row.parsed_workouts as { group1?: ParsedWeeklyPlan }).group1?.workouts ?? []];
    if (vs.some((v) => v.plan_id === row.id && shown.some((ws) => ws.length > 0 && sameWeek(ws, v.body?.workouts ?? [])))) return undefined;
  }
  if (!r.replaceUnsent) throw new UnsentWeek(week, packs);
  return seen;
}
/** The same question before a publish: the website's week may have been stored after the draft was saved. */
export async function askBeforePublish(db: Db, week: string, r: ReplaceUnsent): Promise<void> {
  if (r.asksBeforeReplace && !r.replaceUnsent) await unsentWeekToReplace(db, week, await versionsFor(db, week), r);
}
const live = (vs: VersionRow[]) => vs.find((v) => v.state === 'published') || null;
/** Is this version still its week's published one? One small read, for an automatic send, right before each runner. Throws when not read. */
async function isLive(db: Db, v: VersionRow): Promise<boolean> {
  const who = v.athlete_id ?? null;
  const rows = await scoped<Array<{ id: string }>>(who, (sc) => {
    const q = db.from('weekly_plan_versions').select('id').eq('week_start', v.week_start).eq('state', 'published');
    return (sc ? scopeTo(q as any, who) : q).order('version', { ascending: false });
  });
  return rows?.[0]?.id === v.id;
}
/**
 * Which week a trainee's screen has in front of it (`weekVersion`): what its draft was begun on, or, with no draft, the
 * week that is out, or was taken back. Not the stored row: what a save put there without a version is not on that screen,
 * and has to be met at the publish. A draft that is older than the week keeps its own: named by today's week, its old
 * days would pass for days its coach changed, and go out over the newer ones.
 * Undefined = a draft from before this was kept: it is published whole, so nothing is promised about the other days.
 */
function begunOn(vs: VersionRow[]): string | undefined {
  const draft = draftOf(vs);
  if (draft) return draft.source?.seen;
  const begun = live(vs) ?? vs.find((v) => v.state === 'unpublished');
  return begun ? versionOut(begun.body) : '';
}
/** The `weekVersion` of a week as it is stored once it is out. */
const versionOut = (body: ParsedWeeklyPlan) => storedWeekVersion(normalizeParsedWorkouts(body));
const draftOf = (vs: VersionRow[]) => vs.find((v) => v.state === 'draft' || v.state === 'scheduled') || null;
/** The week's draft or scheduled version, for this scope only. */
export async function draftFor(db: Db, week: string, who: Who = null) { return draftOf(await versionsFor(db, week, who)); }
export async function publishedFor(db: Db, week: string, who: Who = null) { return live(await versionsFor(db, week, who)); }

export async function readLock(db: Db, week: string, who: Who = null): Promise<LockRow | null> {
  return scoped<LockRow | null>(who, (sc) => {
    const q = db.from('plan_edit_locks').select('*').eq('week_start', week);
    return (sc ? scopeTo(q as any, who) : q).maybeSingle();
  });
}

/**
 * The group's week as this trainee's own start: their pack's version at THEIR pace, as their board and "the whole
 * week from the club" have it (lib/academy/club-week-start). For a trainee week with no version of its own (`fromClub`).
 */
async function groupSeed(db: Db, week: string, who: string, opts: { liveOnly?: boolean; /** The week it is for, when that is not `week`: its pace update. */ into?: string } = {}): Promise<ParsedWeeklyPlan | null> {
  const vs = await storedVersions(db, week, null);
  const v = live(vs) || (opts.liveOnly ? null : draftOf(vs));
  let club: unknown = v ? await packsOf(db, v) : null;
  if (!v) {
    // Not read is an error, not an empty week.
    const rows = check(await db.from('weekly_plans').select('parsed_workouts').eq('week_start_date', week).is('athlete_id', null).eq('status', 'pushed').order('created_at', { ascending: false }).limit(1)) as Array<{ parsed_workouts?: unknown }> | null;
    club = rows?.[0]?.parsed_workouts;
  }
  if (!legacyBody(club)) return null;
  // Loaded here: the academy's own writer imports this file.
  const { clubWeekFor } = await import('@/lib/academy/club-week-start');
  return { workouts: await clubWeekFor(db, who, club, opts.into ?? week) };
}
/** The week with every pack's paces: a web-planner week recorded with pack 1's list alone is read from its plan row. */
async function packsOf(db: Db, v: VersionRow): Promise<unknown> {
  if (!recordedFrom(v) || !v.plan_id) return ownPacks(v.body).length ? rowOf(v.body) : v.body;
  const row = check(await db.from('weekly_plans').select('parsed_workouts').eq('id', v.plan_id).maybeSingle()) as { parsed_workouts?: { group1?: ParsedWeeklyPlan } } | null;
  const first = row?.parsed_workouts?.group1?.workouts;
  return Array.isArray(first) && sameWeek(first, v.body?.workouts ?? []) ? row!.parsed_workouts : v.body;
}
/** A stored club week as the builder's one list, with every pack's pace. */
function clubBody(pw: unknown): ParsedWeeklyPlan | null {
  const one = unifyPacks(pw);
  if (one === 'differ') throw new PacksDiffer();
  return one;
}
function legacyBody(pw: any): ParsedWeeklyPlan | null {
  return pw?.workouts ? pw : pw?.group1 ? pw.group1 : null;
}

/**
 * The club's week is no start for this trainee: in the academy and no pack, or a youth (R89-01).
 * Throws when the read fails, so an unread trainee never opens on the club's week.
 */
const startsEmpty = async (db: Db, who: string) => (await noClubWeekIds(db, [who])).has(who);

export async function weekState(db: Db, week: string, me: string, who: Who = null) {
  const [vs, lock, row] = await Promise.all([versionsFor(db, week, who), readLock(db, week, who), who ? traineeRowOf(db, week, who) : null]);
  const published = live(vs);
  let draft = draftOf(vs);
  // A trainee week nobody has built yet: the club's week as the seed (matches week-board),
  // or nothing for a trainee the club's week isn't for.
  // The seed is not a stored version (id null, version 0) — the first PUT stores it.
  let fromClub = false;
  const noClub = !!who && await startsEmpty(db, who);
  // Their own week, stored by a page that leaves no version (the website's old composer: a draft, or a send that stopped). It is the
  // start, as it is: with the club's week in its place the coach would write over a week nobody showed them.
  const kept = who && !vs.length ? asWritten(row) : [];
  if (who && kept.length) {
    draft = { id: null as any, week_start: week, plan_id: null, version: 0, body: { workouts: kept } as ParsedWeeklyPlan, state: 'draft', publish_at: null, publish_opts: null, published_at: null, athlete_id: who };
  } else if (who && !vs.length && !noClub) {
    const seed = await groupSeed(db, week, who);
    if (seed) {
      fromClub = true;
      draft = { id: null as any, week_start: week, plan_id: null, version: 0, body: seed, state: 'draft', publish_at: null, publish_opts: null, published_at: null, athlete_id: who };
    }
  }
  // A draft saved while the reader still cut a practice in parts (lib/plans/one-practice). The save and the publish join it too.
  if (!who && draft?.source?.rev) draft = { ...draft, body: onePracticeWeek(draft.body, published?.body) };
  const changes = published && draft ? diffPlans(published.body, draft.body) : [];
  const weekVersion = kept.length ? weekVersionOf(kept) : who ? begunOn(vs) : undefined;
  const now = who ? nowBeside(row, published, draft) : {};
  const [prepWeek, push, lastParts] = await Promise.all([prepWeekFor(db, week), published ? pushSummary(db, published.id).then((s) => withSentBefore(db, published, s, vs)) : null, lastPartsOf(db, week, vs, who, row?.id ?? null)]);
  // The page names every pack then, not only the ones that changed.
  const noWatchYet = !who && published ? await firstWatchSend(db, week, published, () => athletesForPush(db, null)) : null;
  const prev = addDaysToDateStr(week, -7);
  const lastWeek = (await versionsFor(db, prev, who)).some((v) => v.state === 'published')
    || (!!who && !noClub && (await versionsFor(db, prev, null)).some((v) => v.state === 'published'));
  return {
    week, published, draft: draft && isLatePublish(draft) ? { ...draft, late: true } : draft, ...await audienceOrUnread(db, who),
    diff: { changes, groups: affectedGroups(changes), message: changeMessage(changes) },
    lock: lockView(lock, me), push, lastWeek,
    // The packs a publish of this week leaves as they are.
    ...(!who && ownPacks(published?.body).length ? { ownPacks: ownPacks(published?.body) } : {}),
    ...(noWatchYet ? { noWatchHasWeek: true } : {}), ...(prepWeek ? { prepWeek } : {}),
    ...(published && isTaken(published) ? { publishing: isCut(published) ? 'cut' : 'running' } : draft?.source?.cutAt ? { publishing: 'cut' } : {}),
    ...(who ? { athleteId: who, fromClub } : {}),
    ...(weekVersion !== undefined ? { weekVersion } : {}), ...now, ...(lastParts ? { lastParts } : {}),
  };
}

/**
 * What the versions do not say about a trainee's week. `daysNow`: a day the plan row holds otherwise than `published.body`
 * (a save that sent nothing to a watch leaves no version), also when only a workout's mark differs. `toldDays`: a day a stopped publish or save named, and the
 * draft still has its own. Each only when there is one. `weekVersionNow`: with `daysNow` and no draft, the version of the
 * two together, for a page that opens on them. `weekVersion` can't say it: an app that does not know `daysNow` shows the
 * week without them, and would put its days over the newer ones unasked.
 */
function nowBeside(row: { parsed_workouts: unknown } | null, published: VersionRow | null, draft: VersionRow | null) {
  const now = asWritten(row);
  const listed = (v: VersionRow) => workoutsOf(normalizeParsedWorkouts(v.body));
  // A publish on its way has marked its version and not written the row yet.
  const daysNow = row && published?.published_at
    ? daysApart(listed(published), now).map((d) => ({ dayOfWeek: d, workouts: now.filter((w) => w.dayOfWeek === d) })) : [];
  const told = draft?.source?.named ?? [];
  const toldDays = draft && told.length ? daysApart(listed(draft), now).filter((d) => told.includes(d)) : [];
  return { ...(daysNow.length ? { daysNow, ...(draft ? {} : { weekVersionNow: weekVersionOf(now) }) } : {}), ...(toldDays.length ? { toldDays } : {}) };
}

/**
 * A save from a page older than the week the draft was begun on: a day that is newer there stops it (WeekChanged), once.
 * The answer says that one more save replaces the day, and an app may send that save with the same version.
 */
async function stopOlderPage(db: Db, draft: VersionRow, who: string, body: ParsedWeeklyPlan, by: string, saw: string) {
  const { seen, told = [], named = [], stopped, rev } = draft.source ?? {};
  if (seen === undefined || seen === saw) return;
  const days = olderPageDays(saw, seen, workoutsOf(normalizeParsedWorkouts(draft.body)), workoutsOf(normalizeParsedWorkouts(body)), told.filter((t) => t.by === by).flatMap((t) => t.days))
    .filter((d) => !(stopped?.saw === saw && stopped.by === by && stopped.days.includes(d)));
  if (!days.length) return;
  const before = stopped?.saw === saw && stopped.by === by ? stopped.days : [];
  const mark = db.from('weekly_plan_versions').update({ source: { ...draft.source, named: both(named, days), stopped: { saw, by, days: both(before, days) } } })
    .eq('id', draft.id).in('state', ['draft', 'scheduled']);
  check(await (rev ? mark.eq('source->>rev', rev) : mark.is('source->>rev', null)).select('id'));
  throw new WeekChanged({ athleteId: who, days, weekVersion: seen }, seen);
}
const both = (a: number[], b: number[]) => [...new Set([...a, ...b])].sort();

/** Without who timed it: a draft that waits for no hour. */
const untimed = (source: VersionRow['source']) => Object.fromEntries(Object.entries(source ?? {}).filter(([k]) => k !== 'timedBy' && k !== 'timedFor' && k !== 'left'));
/** A timed week `v` that does not go out because of somebody else's change: what tells the coach who timed it, or null. Never stops a save or a run. */
async function stoppedTimed(db: Db, v: VersionRow, savedBy: string | null): Promise<(() => Promise<void>) | null> {
  if (v.state !== 'scheduled' || !v.source?.timedBy || v.source.timedBy === savedBy) return null;
  try { return await (await import('./timed-stopped')).timedStoppedNotice(db, v, untimed(v.source)); }
  catch (e) { noteSwallowed('plan-builder.timedStopped', e); return null; }
}

/**
 * `screenSaw`: the `weekVersion` the screen was given. A first save begins its draft on it; a draft keeps the week it was
 * begun on, and a save from an older page is compared with that. None = an app that knows no version: never stopped here.
 * `over`: the `draftVersion` the page read (NO_DRAFT = there was none): only that save of the draft is written over, else
 * DraftChanged and nothing is written. None (apps before 48) = over whatever draft stands, as before. The club's draft that somebody
 * else saved last is kept first (keepOverwritten); not kept = not saved.
 * `keepTiming`: see staysTimed.
 * `out`: the id of the published version it read (NO_DRAFT = none was out). A newer one that is out: the same DraftChanged. None = not looked at.
 */
export async function saveDraft(db: Db, week: string, body: ParsedWeeklyPlan, by: string, who: Who = null, screenSaw?: string, copied = false, over?: string, out?: string, keepTiming = false, replace: ReplaceUnsent = {}, tries = 3): Promise<VersionRow> {
  if (!who) await assertOneWeek(db, week);
  const vs = await versionsFor(db, week, who);
  const replaces = who ? undefined : await unsentWeekToReplace(db, week, vs, replace);
  const sent = stripAnnotations(body as any);
  let clean = who ? sent : onePracticeWeek(sent, live(vs)?.body);
  const draft = draftOf(vs);
  // Another week's workouts bring their own marks; a page that doesn't know the mark must not take it off.
  if (!copied && lacksMark(clean.workouts)) for (const was of await onTheScreen(db, week, who, vs)) clean = carryMark(was, clean);
  if (!copied && hasDayWithoutNumbers(clean)) clean = await keptKeys(db, week, who, clean, vs);
  // A pace that was typed or imported holds today's update already. Loaded here: the academy's own writer imports this file.
  if (who && !copied) clean = await (await import('@/lib/academy/typed-paces')).withTypedPaces(db, who, week, clean, () => onTheScreen(db, week, who, vs));
  // The marks and numbers a save gets depend on what is saved already, so the same save sent again can come out another way. Such a
  // draft also keeps the hash of what was sent, beside the hash of the body that came of it: it counts only while that body stands.
  const rev = bodyRev(clean);
  const mark = { rev, lastBy: by, ...(clean === sent ? {} : { sent: `${rev}.${bodyRev(sent)}` }), ...(replaces ? { replaces } : {}) };
  const checked = over !== undefined || out !== undefined;
  if ((over !== undefined && !readAs(vs, over)) || (out !== undefined && newerOut(vs, out, over))) {
    // This very week stands already: the same save again, because its first answer was lost.
    const stands = !!draft?.source?.rev && (draft.source.rev === rev || draft.source.sent === `${draft.source.rev}.${bodyRev(sent)}`);
    if (draft && stands && (draft.state === 'draft' || keepTiming && await staysTimed(db, draft, clean))) return draft;
    throw new DraftChanged();
  }
  // A save with no version can't be told what it did not see, and an app that sends none has no way out of a refusal.
  const unseen = !who && !checked;
  if (draft && unseen && draft.source?.lastBy !== by) await keepOverwritten(db, draft, clean, by);
  if (draft) {
    if (who && screenSaw !== undefined) await stopOlderPage(db, draft, who, clean, by, screenSaw);
    if (keepTiming && await staysTimed(db, draft, clean)) {
      // Only what is in it: its hour stands. Timed anew, stopped or taken by the clock since = no match, and it is saved as below.
      const t = db.from('weekly_plan_versions').update({ body: clean, source: { ...draft.source, ...mark } })
        .eq('id', draft.id).eq('state', 'scheduled').eq('publish_at', draft.publish_at);
      const was = draft.source?.rev;
      const kept = check(await (was ? t.eq('source->>rev', was) : t.is('source->>rev', null)).select('*').maybeSingle()) as VersionRow | null;
      if (kept) return kept;
    }
    const tell = await stoppedTimed(db, draft, by);
    // Only while it is still a draft: a save that lands just after a publish took this row must
    // not turn the published version back into a draft. It becomes the next version, below.
    const q = db.from('weekly_plan_versions').update({ body: clean, state: 'draft', publish_at: null, source: { ...untimed(draft.source), ...mark, ...(draft.state === 'scheduled' && draft.publish_at ? { lostHour: draft.publish_at } : {}) } })
      .eq('id', draft.id).in('state', ['draft', 'scheduled']);
    const was = draft.source?.rev;
    const saved = check(await (over === undefined && !unseen ? q : was ? q.eq('source->>rev', was) : q.is('source->>rev', null)).select('*').maybeSingle()) as VersionRow | null;
    if (saved) {
      await tell?.();
      return saved;
    }
    // Saved, published or deleted between the look and this write.
    if (checked) throw new DraftChanged();
    // Saved again since it was read here, so that save was not kept: looked at anew.
    if (unseen && check(await db.from('weekly_plan_versions').select('id').eq('id', draft.id).in('state', ['draft', 'scheduled']))?.length) {
      if (tries <= 1) throw new DraftChanged();
      return saveDraft(db, week, body, by, who, screenSaw, copied, over, out, keepTiming, replace, tries - 1);
    }
  }
  // A draft that was read above was published just now: the week that is out is still what this one is begun on.
  const seen = who ? { seen: screenSaw ?? begunOn(vs.filter((v) => v !== draft)) ?? '' } : {};
  const added = await db.from('weekly_plan_versions')
    .insert({ week_start: week, version: (vs[0]?.version ?? 0) + 1, body: clean, state: 'draft', source: { ...mark, ...seen }, created_by: by, plan_id: live(vs)?.plan_id ?? null, ...(who ? { athlete_id: who } : {}) })
    .select('*').single();
  // Somebody's first save landed since: (week, athlete, version) is unique.
  if (checked && added.error?.code === '23505') throw new DraftChanged();
  return check(added) as VersionRow;
}

/**
 * A week about to be saved, with the number of each workout that is saved already (lib/plans/keep-keys.ts): the ones that are out
 * first, by the version and by the row, then the draft's. Not read = as it came, logged. Never throws.
 */
export async function keptKeys<T>(db: Db, week: string, who: Who, incoming: T, vs?: VersionRow[], row?: { id: string | null; parsed: unknown }): Promise<T> {
  if (!hasDayWithoutNumbers(incoming)) return incoming;
  try {
    const all = vs ?? await versionsFor(db, week, who), now = live(all);
    const id = row ? row.id : now ? null : await legacyRowOf(db, week, who);
    const stored = row ? row.parsed : id ? (check(await db.from('weekly_plans').select('parsed_workouts').eq('id', id).maybeSingle()) as { parsed_workouts: unknown } | null)?.parsed_workouts : null;
    if (!stored && !now) return incoming; // never out: no watch and no run knows it
    const saved = [stored, now?.body, draftOf(all)?.body];
    const lost = lostNumbers(saved, incoming);
    const ran = lost.length ? await ranNumbers(db, [...new Set([id, ...all.map((v) => v.plan_id)].filter((x): x is string => !!x))], who, lost) : undefined;
    if (!ran?.size && keepSavedKeys(saved, incoming) === incoming) return incoming;
    return keepSavedKeys(saved, incoming, await usedPartsOf(db, all, who, id), ran);
  } catch (e) {
    noteSwallowed('plan-builder.keys', e);
    return row ? keepSavedKeys([row.parsed], incoming) : incoming;
  }
}

/**
 * Switch `coach_plan_deadline` and a page that asks for it (`keepTiming`): a timed week that is saved again before its hour stays
 * timed, with what was saved now. Not one that could not be published as it is (empty, or a day still in question): that is a draft.
 * The app does not ask: it says before the save that the timing is cancelled, and that is what happens.
 */
async function staysTimed(db: Db, draft: VersionRow, clean: ParsedWeeklyPlan): Promise<boolean> {
  if (draft.state !== 'scheduled' || !(Date.parse(draft.publish_at ?? '') > Date.now())) return false;
  if (!clean.workouts?.length || badDayBody(clean.workouts, 'publish')) return false;
  return clubSwitchOn('coach_plan_deadline', db);
}

/** Does the week still stand as a page read it (`over` of saveDraft)? A draft published just as it was read counts: the save begins the next one. */
function readAs(vs: VersionRow[], over: string): boolean {
  const draft = draftOf(vs);
  if (over === NO_DRAFT) return !draft;
  return draftVersionOf(draft ?? live(vs)) === over;
}

/** Is a week out that the page did not read? Not the draft it read, published as it was; and a week taken down since is not a newer one. */
function newerOut(vs: VersionRow[], out: string, over?: string): boolean {
  const now = live(vs);
  return !!now && now.id !== out && draftVersionOf(now) !== over;
}

/** The week a save was written over, for the marks that a page which doesn't know them left out: newest first. */
async function onTheScreen(db: Db, week: string, who: Who, vs: VersionRow[]): Promise<unknown[]> {
  const draft = draftOf(vs);
  if (draft || !who) return [(draft ?? live(vs))?.body];
  // A trainee's first save, on the club's week. Not read = saved without the club's marks, as it was before there were any.
  if (!vs.length) return [await startsEmpty(db, who).then((empty) => (empty ? null : groupSeed(db, week, who))).catch((e) => { noteSwallowed('plan-builder.marks', e); return null; })];
  const row = await traineeRowOf(db, week, who).catch((e) => { noteSwallowed('plan-builder.marks', e); return null; });
  return [row?.parsed_workouts, live(vs)?.body];
}

/** A draft about to be published over a week that was marked meanwhile elsewhere, saved by an app that doesn't know the mark: it keeps the week's marks, in the version too. */
async function withRowMarks(db: Db, v: VersionRow, who: Who): Promise<VersionRow> {
  if (!lacksMark(v.body?.workouts)) return v;
  // Not read = published without them, logged: a publish must not stop for a mark.
  const row = await (async () => {
    const id = await legacyRowOf(db, v.week_start, who);
    return id ? check(await db.from('weekly_plans').select('parsed_workouts').eq('id', id).maybeSingle()) as { parsed_workouts: unknown } | null : null;
  })().catch((e) => { noteSwallowed('plan-builder.marks', e); return null; });
  const body = carryMark(row?.parsed_workouts, v.body);
  return body === v.body ? v : { ...v, body }; // stored with the version when the publish is finished, as a joined week is
}

/** A draft from before a saved workout kept its number (keptKeys), about to be published over the week that is out. */
async function withRowKeys(db: Db, v: VersionRow, who: Who): Promise<VersionRow> {
  if (!hasDayWithoutNumbers(v.body)) return v;
  const others = await versionsFor(db, v.week_start, who).catch((e) => { noteSwallowed('plan-builder.keys', e); return null; });
  if (!others) return v;
  const body = await keptKeys(db, v.week_start, who, v.body, others.filter((x) => x.id !== v.id));
  return body === v.body ? v : { ...v, body };
}

/**
 * Last week's published plan as this week's draft. A trainee: their own previous week
 * (builder version, else their legacy weekly_plans row), falling back to the GROUP's
 * previous week — today's copy-week semantics. A trainee the club's week isn't for: only their own.
 * `copiedFrom`, for a trainee only: whose week it was. Not a column: the route answers it beside the draft.
 * `over`, `out`: what the page read, as in saveDraft.
 * `partsFree`: this week had used numbers, and no workout of the copy has one that another used (./copied-parts). Not there = none
 * was used, or that was not read, and the numbers are as they came. Not a column either.
 */
export async function copyLastWeek(db: Db, week: string, by: string, who: Who = null, over?: string, out?: string, replace: ReplaceUnsent = {}): Promise<(VersionRow & { copiedFrom?: 'own' | 'club'; partsFree?: true }) | null> {
  const prevWeek = addDaysToDateStr(week, -7);
  let body = live(await versionsFor(db, prevWeek, who))?.body as ParsedWeeklyPlan | undefined;
  if (!body && who) {
    // Not a race written by hand: that row is the runner's day, with or without the club's, not their coach's week.
    const rows = check(await db.from('weekly_plans').select('parsed_workouts, created_at').eq('week_start_date', prevWeek).eq('athlete_id', who).order('created_at', { ascending: false })) as Array<{ parsed_workouts?: unknown }> | null;
    body = legacyBody(rows?.find((r) => !isManualPlan(r))?.parsed_workouts) ?? undefined;
  }
  const own = !!body;
  if (!body && who && await startsEmpty(db, who)) return null;
  if (!body && who) body = await groupSeed(db, prevWeek, who, { liveOnly: true, into: week }) ?? undefined;
  if (!who) await assertOneWeek(db, prevWeek);
  if (!body && !who) {
    // Fallback to the legacy table: a week published before the builder existed.
    const rows = check(await db.from('weekly_plans').select('parsed_workouts').eq('week_start_date', prevWeek).is('athlete_id', null).eq('status', 'pushed').order('created_at', { ascending: false }).limit(1)) as Array<{ parsed_workouts?: unknown }> | null;
    body = clubBody(rows?.[0]?.parsed_workouts) ?? undefined;
  }
  if (!body) return null;
  // A week from before days were checked: its workout with no day comes on one, to be moved.
  if (Array.isArray(body.workouts)) body = { ...body, workouts: settleDays(body.workouts) };
  // A trainee's own: with the pace update of the week it goes into, not of the one it was written in.
  if (own && who && Array.isArray(body.workouts)) body = { ...body, workouts: await (await import('@/lib/academy/club-week-start')).ownWeekInto(db, who, body.workouts, week) };
  const copied = shiftPaces(body, COPY_LAST_WEEK_PACE_SHIFT_SEC);
  const free = await partsFreed(db, week, copied, who);
  const draft = await saveDraft(db, week, free ?? copied, by, who, undefined, true, over, out, false, replace);
  return { ...draft, ...(who ? { copiedFrom: own ? 'own' as const : 'club' as const } : {}), ...(free ? { partsFree: true as const } : {}) };
}
/**
 * A week that was copied, or read from a file, with no number that `week` used for another workout: the club's (`who` null) or
 * that trainee's alone. Null = none was used, or that is not known: it goes as it came. `read`: this very week, read again from its
 * file or text (./copied-parts `reading`). Never throws.
 */
export async function partsFreed(db: Db, week: string, copied: ParsedWeeklyPlan, who: Who, read = false): Promise<ParsedWeeklyPlan | null> {
  try {
    const [vs, row] = await Promise.all([versionsFor(db, week, who), who ? traineeRowOf(db, week, who) : null]);
    const used = await usedPartsOf(db, vs, who, row?.id ?? null);
    // A trainee's row can hold a day that was sent with no version of its own (daysNow).
    return used?.size ? freeCopiedParts(copied, [row?.parsed_workouts, ...vs.filter((v) => v.state === 'published' || v.published_at).map((v) => v.body)].filter(Boolean), used, read ? { marks: draftOf(vs)?.body } : undefined) : null;
  } catch (e) { noteSwallowed('plan-builder.copiedParts', e); return null; }
}
/**
 * The club's week as it was read from a file or a text, with the keys of its numbers. No number was used = the very same object.
 * `partsFree`: as copyLastWeek's, there only when the week had used numbers and they were seen to.
 */
export async function readWeekFreed<T extends ParsedWeeklyPlan>(db: Db, week: string, read: T): Promise<{ plan: T; partsFree?: true }> {
  const free = await partsFreed(db, week, read, null, true);
  if (!free) return { plan: read };
  return { plan: free === read ? read : normalizeParsedWorkouts({ ...read, workouts: free.workouts }), partsFree: true };
}

/**
 * Who a publish reaches: the sentence above the publish button. Counts only — never the credential.
 * The club week's counts are of the runners it goes to (clubPackOf), the same filter as the send.
 * `packs`: the club week's runners by pack, 1 to 3. They add up to `runners`. A trainee's own week has none.
 * Throws when the runners were not read: "0 watches" is an answer the app acts on (it then sends nothing).
 */
export async function audience(db: Db, who: Who = null): Promise<{ runners: number; garmin: number; academy: number; packs?: Record<GroupNo, number> }> {
  let q = db.from('athletes').select('garmin_auth:has_garmin, is_academy, group_id');
  q = who ? q.eq('id', who) : q.eq('status', 'active');
  const [read, packOf] = await Promise.all([q, who ? null : clubPackOf(db)]);
  const rows = ((check(read) as any[]) || []).filter((r) => !packOf || packOf(r.group_id) !== null);
  const counts = { runners: rows.length, garmin: rows.filter((r) => !!r.garmin_auth).length, academy: rows.filter((r) => r.is_academy).length };
  if (!packOf) return counts;
  const packs: Record<GroupNo, number> = { 1: 0, 2: 0, 3: 0 };
  for (const r of rows) packs[Number(String(packOf(r.group_id)).slice(-1)) as GroupNo] += 1;
  return { ...counts, packs };
}

/** The counts beside the week. Not read, after one more try: null and a mark, and the week itself still opens (R119-02). */
async function audienceOrUnread(db: Db, who: Who) {
  const read = () => audience(db, who);
  return read().catch(read).then((counts) => ({ audience: counts }), (e: unknown) => {
    console.error('[plan-builder] who a publish reaches was not read:', (e as Error)?.message);
    return { audience: null, audienceUnread: true as const };
  });
}

// ── Lock ────────────────────────────────────────────────────────────────────

/** One lock per (week, athlete). Update-or-insert, since the key is no longer the PK after 198. */
export async function takeLock(db: Db, week: string, me: string, name: string | null, who: Who = null) {
  const row = await readLock(db, week, who);
  if (!mayTakeLock(row, me)) return { ok: false as const, lock: lockView(row, me) };
  const keepRequest = row?.editor_id === me;
  const patch = {
    editor_id: me, editor_name: name, heartbeat_at: new Date().toISOString(),
    release_requested_by: keepRequest ? row?.release_requested_by ?? null : null,
    release_requested_at: keepRequest ? row?.release_requested_at ?? null : null,
  };
  if (row) {
    // Night queue #64: taking over a stale lock is conditional on the row still being the one we read
    // (same editor, same heartbeat). Two coaches taking the same stale lock at once: one update matches,
    // the other matches nothing and is answered as a held lock instead of both being told ok.
    const taken = await scoped<Array<{ editor_id: string }> | null>(who, (sc) => {
      const q: any = db.from('plan_edit_locks').update(patch).eq('week_start', week)
        .eq('editor_id', row.editor_id).eq('heartbeat_at', row.heartbeat_at);
      return (sc ? scopeTo(q, who) : q).select('editor_id');
    });
    if (!taken || taken.length === 0) {
      const now = await readLock(db, week, who);
      return { ok: now?.editor_id === me, lock: lockView(now, me) };
    }
  } else {
    try {
      await scoped(who, (sc) => db.from('plan_edit_locks').insert({ week_start: week, ...patch, ...(sc && who ? { athlete_id: who } : {}) }));
    } catch (e: any) {
      // Two coaches taking a free lock at once: the unique (week, athlete) key lets one
      // insert win (23505 for the other). The loser re-reads, exactly like a held lock.
      if (!/duplicate key|23505/.test(e?.message || '')) throw e;
      const now = await readLock(db, week, who);
      return { ok: now?.editor_id === me, lock: lockView(now, me) };
    }
  }
  return { ok: true as const, lock: lockView(await readLock(db, week, who), me) };
}
export async function releaseLock(db: Db, week: string, me: string, who: Who = null) {
  await scoped(who, (sc) => {
    const q = db.from('plan_edit_locks').delete().eq('week_start', week).eq('editor_id', me);
    return sc ? scopeTo(q as any, who) : q;
  });
}
export async function requestRelease(db: Db, week: string, me: string, myName: string, who: Who = null) {
  const row = await readLock(db, week, who);
  if (!row || lockView(row, me).state !== 'other') return false;
  await scoped(who, (sc) => {
    const q = db.from('plan_edit_locks').update({ release_requested_by: myName, release_requested_at: new Date().toISOString() }).eq('week_start', week);
    return sc ? scopeTo(q as any, who) : q;
  });
  await notifyAthlete({ athleteId: row.editor_id, kind: 'plan_lock_release', category: 'management', url: PLAN_STAFF_URL, copy: (locale) => planLockReleaseCopy(locale, { name: myName }) }).catch(() => {});
  return true;
}

// ── Publish ─────────────────────────────────────────────────────────────────

/**
 * ONLY runners in pace group 1, 2 or 3 receive the club week (Ofer, 2026-12-01,
 * docs/contracts/club-week-pace-groups.md): the planner's and push-workouts' resolver, not another
 * one. Null = not theirs: no watch, no push message, not counted. A club runner who is also a trainee
 * is in their pack, and gets it. Throws when the groups can't be read: not sent, rather than sent to
 * people it shouldn't reach.
 */
async function clubPackOf(db: Db): Promise<(groupId: string | null | undefined) => PaceGroupKey | null> {
  const rows = (check(await db.from('groups').select('id, pace_profile, created_at').eq('coach_id', COACH_ID)) as Array<{ id: string; pace_profile: { marathonGoal?: string | number } | null; created_at: string | null }> | null) || [];
  const testOnly = await testOnlyGroupIds(db, { orThrow: true });
  const sources: PaceGroupSource[] = [...rows]
    .sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')))
    .map((g) => ({ id: g.id, marathonGoal: g.pace_profile?.marathonGoal ?? null, testOnly: testOnly.has(g.id) }));
  return (groupId) => clubPaceGroupOf(sources, groupId);
}

export async function athletesForPush(db: Db, groups: GroupNo[] | null, who: Who = null) {
  let q = db.from('athletes').select('id, name, garmin_auth, is_academy, group_id, groups!group_id(name, pace_profile)');
  // A trainee week reaches that trainee only — and only while active: a removed trainee is
  // neither pushed nor notified.
  q = who ? q.eq('id', who).eq('status', 'active') : q.eq('status', 'active');
  const rows = (check(await q) as any[]) || [];
  // And only while they are in the academy: a coach's week that waited for Garmin does not follow somebody who left.
  // A youth's own week is theirs without it. Who is a youth not read = it throws, and the line waits as it is.
  if (who) {
    if (rows.every((a) => a.is_academy)) return rows;
    const youth = await youthAthleteIds(db);
    if (youth.failed) throw new Error('youth-not-read');
    return rows.filter((a) => a.is_academy || youth.ids.has(a.id));
  }
  const packOf = await clubPackOf(db);
  return rows
    .map((a) => ({ ...a, pack: packOf(a.group_id) }))
    .filter((a) => a.pack !== null)
    // A pack whose name says no number is the one its goal says, as for the paces it gets: with 0 its runners were left out of
    // every change that is for some of the packs (WG-16).
    .map((a) => ({ ...a, groupNo: (listOfIndex(resolveGroup(a.groups?.name).index) ?? Number(String(a.pack).slice(-1))) as GroupNo | 0 }))
    .filter((a) => !groups || (a.groupNo && groups.includes(a.groupNo)));
}

/** The weekly_plans row a version publishes into: the group row, or the trainee's newest own row. Never one written
 *  by hand (a race): it stands beside the academy week, and a save into it would lose the race. */
async function legacyRowOf(db: Db, week: string, who: Who): Promise<string | null> {
  // Night queue #62: the group week used maybeSingle() with no coach filter, so a duplicate row (two coaches'
  // weeks, or a race between two first publishes) answered PGRST116 → 500. Same shape as the trainee branch now:
  // this coach's rows, newest first, one.
  if (!who) {
    const groups = check(await db.from('weekly_plans').select('id, created_at').eq('coach_id', COACH_ID).eq('week_start_date', week).is('athlete_id', null).order('created_at', { ascending: false }).limit(1)) as any[];
    return groups?.[0]?.id ?? null;
  }
  return (await traineeRowOf(db, week, who))?.id ?? null;
}
/** The club's stored week, null when there is none. */
async function clubRowOf(db: Db, week: string): Promise<unknown> {
  const rows = check(await db.from('weekly_plans').select('parsed_workouts').eq('coach_id', COACH_ID).eq('week_start_date', week).is('athlete_id', null).order('created_at', { ascending: false }).limit(1)) as Array<{ parsed_workouts: unknown }> | null;
  return rows?.[0]?.parsed_workouts ?? null;
}
export async function traineeRowOf(db: Db, week: string, who: string): Promise<{ id: string; parsed_workouts: unknown; status?: string | null } | null> {
  const rows = check(await db.from('weekly_plans').select('id, created_at, parsed_workouts, status').eq('coach_id', COACH_ID).eq('athlete_id', who).eq('week_start_date', week).order('created_at', { ascending: false })) as Array<{ id: string; parsed_workouts: unknown; status?: string | null }> | null;
  return rows?.find((r) => !isManualPlan(r)) ?? null;
}
/** A write of a trainee's row that checks nothing goes in its turn (week-guard.ts); the club's just goes. (A publish takes the club's lease itself.) */
const inTurn = <T>(db: Db, who: Who, week: string, write: () => Promise<T>) => (who ? inWeekTurn(db, who, week, write) : write());

async function writeLegacyPlan(db: Db, week: string, body: ParsedWeeklyPlan, status: string, who: Who, by: string | null) {
  if (!who) await assertOneWeek(db, week);
  const row: { coach_id: string; week_start_date: string; parsed_workouts: any; status: string; athlete_id?: string; original_input?: string } =
    { coach_id: COACH_ID, week_start_date: week, parsed_workouts: rowOf(body), status };
  const existing = await legacyRowOf(db, week, who);
  const saved = existing
    ? check(await db.from('weekly_plans').update(row).eq('id', existing).select('id').single())
    : check(await db.from('weekly_plans').insert(who ? { ...row, athlete_id: who, original_input: '[built in-app]' } : row as typeof row).select('id').single());
  revalidateWeeklyPlans();
  // T122 (flag workout_library): the week's workouts into the library. Best effort, never throws.
  await saveWorkoutsToLibrary(db, { planId: (saved as { id?: string } | null)?.id, parsed: row.parsed_workouts, by, personal: !!who });
  return (saved as any).id as string;
}

/**
 * Takes the draft the coach was looking at, in one UPDATE that matches only while the row is
 * still a draft holding that very save. Two coaches at once: one matches, the other matches
 * nothing and gets DraftChanged. The row it returns is the body to publish.
 */
export async function claimDraft(db: Db, draft: VersionRow, draftVersion: string, patch: Partial<VersionRow>): Promise<VersionRow> {
  if (draftVersionOf(draft) !== draftVersion) throw new DraftChanged();
  const q = db.from('weekly_plan_versions').update(patch).eq('id', draft.id).in('state', ['draft', 'scheduled']);
  const rev = draft.source?.rev;
  const taken = check(await (rev ? q.eq('source->>rev', rev) : q.is('source->>rev', null)).select('*').maybeSingle()) as VersionRow | null;
  if (!taken) throw new DraftChanged();
  return taken;
}

/**
 * Is this draft what the trainee sees now, with no published version that says so? A publish that wrote the plan and
 * failed on its last write leaves it like that. A draft nobody changed anything in is not one.
 */
async function isOutAlready(db: Db, draft: VersionRow, who: string): Promise<boolean> {
  const row = await traineeRowOf(db, draft.week_start, who);
  if (!row || !(PLAN_STATUSES as readonly string[]).includes(row.status ?? '')) return false;
  const now = asWritten(row), mine = workoutsOf(normalizeParsedWorkouts(draft.body)), seen = draft.source?.seen;
  if (seen !== undefined && weekVersionOf(mine) === seen) return false;
  // As the publish wrote it: with the days the draft did not touch as they were in the plan.
  const { kept, changed } = seen === undefined ? { kept: [], changed: [] } : joinDraft(seen, now, mine);
  if (changed.length || daysApart(withDays(mine, now, kept), now).length) return false;
  const out = await publishedFor(db, draft.week_start, who);
  return !out || daysApart(workoutsOf(normalizeParsedWorkouts(out.body)), now).length > 0;
}

/**
 * Throws away a trainee's draft, in one DELETE that matches only while the row is still a draft (not scheduled) holding
 * the save the coach was looking at. Only that row: the published week, the plan row and the watch lines are not touched.
 * Null = there was none. Under the week's lease, so no save of the trainee's row comes between the look at it and the delete.
 */
export async function deleteDraft(db: Db, week: string, who: string, draftVersion: string): Promise<VersionRow | null> {
  const held = await holdWeeks(db, [who], week, async () => {
    const draft = await draftFor(db, week, who);
    if (!draft) return null;
    if (draft.state !== 'draft' || draftVersionOf(draft) !== draftVersion) throw new DraftChanged();
    if (await isOutAlready(db, draft, who)) throw new DraftIsOut();
    const q = db.from('weekly_plan_versions').delete().eq('id', draft.id).eq('state', 'draft').eq('athlete_id', who);
    const rev = draft.source?.rev;
    const gone = check(await (rev ? q.eq('source->>rev', rev) : q.is('source->>rev', null)).select('id')) as Array<{ id: string }> | null;
    if (!gone?.length) throw new DraftChanged();
    return draft;
  });
  if (held.busy) throw new WeekBusy();
  return held.value;
}

/**
 * A timed week is taken before anything of it is written, only while it still waits for its hour as it was read.
 * Otherwise a person published, cancelled or saved it: it is theirs, and nothing of it is touched. From here on a save
 * is the week's next version, as after any publish. Answers when it was taken: this run's mark on it.
 */
async function takeTimed(db: Db, v: VersionRow): Promise<string> {
  const clockAt = new Date().toISOString();
  const q = db.from('weekly_plan_versions').update({ state: 'published', published_at: null, source: { ...v.source, clockAt } }).eq('id', v.id).eq('state', 'scheduled');
  const rev = v.source?.rev;
  const taken = check(await (rev ? q.eq('source->>rev', rev) : q.is('source->>rev', null)).select('id')) as Array<{ id: string }> | null;
  if (!taken?.length) throw new DraftChanged();
  return clockAt;
}

/** Taken by a publish, timed or by hand, that did not finish (yet): nobody was told of it or sent it. */
const isTaken = (v: VersionRow) => v.state === 'published' && !!(v.source?.clockAt || v.source?.takenAt) && !v.published_at;
/** Taken by hand so long ago that no request can still be at it. */
const isCut = (v: VersionRow, now = Date.now()) => isTaken(v) && !v.source?.clockAt && now - Date.parse(v.source!.takenAt!) >= HAND_TAKE_SEC * 1000;

/** Without the mark of the timed publish that took it, or of one that was cut. */
const untaken = (source: VersionRow['source']) => Object.fromEntries(Object.entries(source ?? {}).filter(([k]) => k !== 'clockAt' && k !== 'cutAt'));

/**
 * Taken, not finished: back to waiting for its hour, and the next run does it. Only this taking, and never one that finished.
 * Without its mark: a person who publishes it later is not a run that was cut.
 */
const giveBack = (db: Db, v: Pick<VersionRow, 'id' | 'source'>, clockAt: string) => db.from('weekly_plan_versions')
  .update({ state: 'scheduled', source: untaken(v.source) })
  .eq('id', v.id).eq('state', 'published').is('published_at', null).eq('source->>clockAt', clockAt);

/**
 * A person's publish that was cut before its last write. Nobody was told or sent anything, so it goes back to what it was,
 * and publishing it again is its first time. A newer draft, or another week that is out over it, stays instead.
 * Only this very taking: one that finished meanwhile has a date, and is left alone. Throws when not written.
 */
async function giveBackHand(db: Db, v: VersionRow): Promise<void> {
  const vs = await versionsFor(db, v.week_start, v.athlete_id ?? null);
  const back = live(vs)?.id === v.id && !draftOf(vs);
  const { takenAt, ...source } = v.source ?? {};
  // Never back to its hour by itself when that has passed: only the person who pressed knows if it should still go.
  const state = !back ? 'superseded' as const : v.publish_at && Date.parse(v.publish_at) > Date.now() ? 'scheduled' as const : 'draft' as const;
  const patch = back ? { state, ...(state === 'draft' ? { publish_at: null } : {}), source: { ...source, cutAt: takenAt } } : { state };
  const rows = check(await db.from('weekly_plan_versions').update(patch)
    .eq('id', v.id).eq('state', 'published').is('published_at', null).eq('source->>takenAt', takenAt!).select('id')) as Array<{ id: string }> | null;
  if (!rows?.length) return;
  // A newer draft saved between the look and the write: that one stays, and this one, timed or not, is never published beside it.
  if (back) {
    const others = (await versionsFor(db, v.week_start, v.athlete_id ?? null)).filter((x) => x.id !== v.id);
    if (draftOf(others)) check(await twice(() => db.from('weekly_plan_versions').update({ state: 'superseded', source: v.source }).eq('id', v.id).eq('state', state).eq('source->>cutAt', takenAt!).select('id')));
  }
  // The week is back already, and a publish pressed now writes the row anyway: a failure here stops neither.
  await rowGoesBack(db, v).catch((e) => console.error('[plan-builder] the plan row of a cut publish was not put back', v.id, (e as { code?: string })?.code ?? (e as Error)?.name));
}

/**
 * The write only while the plan row still holds what this version wrote there, in its turn: the club's week too, the lease its
 * saves take (save-week.ts). Never called by one who holds it. False = the row is somebody else's by now.
 */
const whileItsRow = (db: Db, v: VersionRow, planId: string, who: Who, write: () => Promise<unknown>) => inWeekTurn(db, who ?? CLUB, v.week_start, async () => {
  const row = check(await db.from('weekly_plans').select('parsed_workouts').eq('id', planId).maybeSingle()) as { parsed_workouts: unknown } | null;
  if (!row || stableJson(row.parsed_workouts) !== stableJson(rowOf(v.body))) return false;
  await write();
  return true;
});
const rowIsDraft = async (db: Db, planId: string) => { check(await db.from('weekly_plans').update({ status: 'draft' }).eq('id', planId).select('id').single()); revalidateWeeklyPlans(); };

/**
 * A publish that was cut after it wrote the plan row: runners see a week that is a draft again. The row goes back as in
 * undoWrite: to the week that stands, or to a draft when none does.
 */
async function rowGoesBack(db: Db, v: VersionRow) {
  const who = v.athlete_id ?? null;
  const planId = await legacyRowOf(db, v.week_start, who);
  if (!planId) return;
  await whileItsRow(db, v, planId, who, async () => {
    const vs = await versionsFor(db, v.week_start, who);
    // Being published right now (this one again, or a newer one): the row is that publish's.
    if (vs.some((x) => isTaken(x) && !isCut(x))) return;
    const stands = vs.find((x) => x.state === 'published' && !isTaken(x));
    // The trainee's row was newer than that version when this one was begun (new paces leave no version): the version would
    // bring old days back, and the next publish would send them. What was there is not kept, so the row stays as it is.
    if (stands && who && v.source?.seen !== versionOut(stands.body)) return;
    if (stands) await writeLegacyPlan(db, v.week_start, stands.body, 'pushed', who, stands.created_by ?? null);
    // The row was the same before this publish (a week with no version, put in by another door): it stays up. Also when what
    // was there is not known, as for the club's week: a week that is up is not hidden on a guess.
    else if (v.source?.seen !== undefined && v.source.seen !== versionOut(v.body)) await rowIsDraft(db, planId);
  });
}

/**
 * For a publish pressed again when there is no draft: the week it named was taken by an earlier press. 'running' = that one
 * may still be at it; the draft = it was cut, and this press publishes it. Null = there is no such week: it went out.
 */
export async function takenDraft(db: Db, week: string, who: Who, draftVersion: string | null): Promise<VersionRow | 'running' | null> {
  const v = live(await versionsFor(db, week, who));
  if (!v || !isTaken(v) || (draftVersion !== null && draftVersionOf(v) !== draftVersion)) return null;
  if (!isCut(v)) return 'running';
  // The clock may have put it back a moment before: then nothing matched here, and it is the draft all the same.
  await giveBackHand(db, v);
  return draftFor(db, week, who);
}

/**
 * Between taking the week and writing it into weekly_plans somebody took it back or published another one, so what was
 * written is not what stands. The row goes back: to the week that stands, or to a draft when none does.
 * A week saved in the web planner comes back from its version, without what only its row had (boards, three lists).
 */
async function undoWrite(db: Db, v: VersionRow, planId: string, who: Who) {
  const vs = await versionsFor(db, v.week_start, who);
  const mine = vs.find((x) => x.id === v.id);
  const stands = live(vs);
  // Another run has it by now: the row is that run's.
  if (!mine || mine.state === 'scheduled' || stands?.id === v.id) return;
  // Only while the row still holds what this run wrote: a week somebody saved since is theirs, and their version may not
  // be recorded yet. In its turn, so no save comes between the look and the write (a trainee's week).
  const over = async (write: () => Promise<unknown>) => {
    if (!await whileItsRow(db, v, planId, who, write)) console.warn('[plan-builder] a stopped timed week was already saved over, left as it is', v.id);
  };
  if (stands) {
    await over(() => writeLegacyPlan(db, v.week_start, stands.body, 'pushed', who, stands.created_by ?? null));
    await db.from('weekly_plan_versions').update({ state: 'superseded' }).eq('id', v.id).eq('state', 'published');
  } else {
    await over(() => rowIsDraft(db, planId));
  }
}

/** Weeks a publish took and did not finish (it was cut): nobody was told or sent anything. A timed one waits for its hour again, a person's is a draft again (switch `publish_cut_giveback`). */
async function giveBackUnfinished(db: Db, now: Date) {
  try {
    const rows = check(await db.from('weekly_plan_versions').select('*').eq('state', 'published').is('published_at', null)) as VersionRow[] | null;
    const cut = (rows ?? []).filter((v) => isCut(v, now.getTime()));
    // Off: a person's stays as it is, and the page says it was cut. Publishing it again puts it back by itself (takenDraft).
    const byClock = cut.length > 0 && await clubSwitchOn('publish_cut_giveback', db);
    for (const v of rows ?? []) {
      if (cut.includes(v)) {
        if (!byClock) continue;
        // One that can't be put back must not keep the others from it.
        await giveBackHand(db, v).catch((e) => console.error('[plan-builder] a cut publish was not put back', v.id, (e as { code?: string })?.code ?? (e as Error)?.name));
        continue;
      }
      const at = v.source?.clockAt;
      if (!at || now.getTime() - Date.parse(at) < TIMED_TAKE_SEC * 1000) continue;
      // Another week was published over it since: that one stays.
      if (await isLive(db, v)) check(await giveBack(db, v, at).select('id'));
      else check(await db.from('weekly_plan_versions').update({ state: 'superseded' }).eq('id', v.id).eq('state', 'published').is('published_at', null).select('id'));
    }
  } catch (e) { console.error('[plan-builder] unfinished weeks not looked at', (e as { code?: string })?.code ?? (e as Error)?.name); }
}

/** A write that must not be lost, tried once more: a week a person took and that did not go back is found by no later run. */
async function twice<R extends { error: { code?: string } | null }>(write: () => PromiseLike<R>): Promise<R> {
  const first = await write();
  return first.error ? write() : first;
}

/**
 * A trainee's week that is published: the draft, with the days it did not touch as they are now. A day somebody else
 * changed too stops it (WeekChanged). The caller holds the week, so nothing comes between this and the write.
 */
async function draftOnWeekNow(db: Db, v: VersionRow, who: string): Promise<VersionRow> {
  if (v.source?.seen === undefined) return v; // begun before this was kept: as it was
  const row = await traineeRowOf(db, v.week_start, who);
  const now = asWritten(row);
  // Also for a draft begun on the withdrawn week after it was put away, by a page that was open before.
  const vs = await versionsFor(db, v.week_start, who);
  const seen = withoutCleared(v.source.seen, now, vs.flatMap(({ source }) => (source?.cleared ? [{
    week: source.cleared.week,
    since: vs.filter((x) => Date.parse(x.published_at ?? '') >= Date.parse(source.cleared!.at)).map((x) => versionOut(x.body)),
  }] : [])));
  const { kept, changed } = joinDraft(begunOnCut(vs, seen, now) ?? seen, now, workoutsOf(normalizeParsedWorkouts(v.body)));
  if (changed.length) throw new WeekChanged({ athleteId: who, days: changed, weekVersion: storedWeekVersion(row?.parsed_workouts) }, toldOf(seen, now, changed));
  if (!kept.length) return v;
  return { ...v, body: { ...v.body, workouts: withDays(v.body.workouts, now, kept) } };
}
/**
 * A draft begun on a week whose publish was cut before it reached the plan row: that week's own changes are in the draft and
 * were never in the row, so they are the draft's, not days somebody put back. What the cut one was begun on, or undefined.
 */
function begunOnCut(vs: VersionRow[], seen: string, now: ParsedWorkout[]): string | undefined {
  const cut = vs.find((x) => x.state !== 'draft' && x.state !== 'scheduled' && !x.published_at && x.source?.takenAt && versionOut(x.body) === seen);
  return cut && weekVersionOf(now) !== seen ? cut.source?.seen : undefined;
}
/** A stored week as it would be written today. A row from before a repair rule was added is no change by somebody. */
const asWritten = (row: { parsed_workouts: unknown } | null): ParsedWorkout[] =>
  workoutsOf(row && normalizeParsedWorkouts({ workouts: workoutsOf(row.parsed_workouts) }));
/** `mine`, with these days as they are in `now`. */
const withDays = (mine: ParsedWorkout[], now: ParsedWorkout[], days: number[]): ParsedWorkout[] =>
  [...mine.filter((w) => !days.includes(w.dayOfWeek)), ...now.filter((w) => days.includes(w.dayOfWeek))].sort((a, b) => a.dayOfWeek - b.dayOfWeek);

/**
 * The club's week is up and was not sent to the watches (switch `week_watches_all_packs`): the first publish that adds them
 * is their first send, whatever it changed. Who of `everyone` that is for: each runner with no delivery of this week (one
 * who sent it to their own watch does not stop it for the others), and never an under-21. null = not so, the switch is
 * off, or something could not be read: only the packs that changed, as before.
 */
async function firstWatchSend<A extends { id: string; garmin_auth?: unknown }>(db: Db, week: string, prev: VersionRow, everyone: () => A[] | Promise<A[]>): Promise<{ to: A[]; youth: Set<string> } | null> {
  if (!(await clubSwitchOn('week_watches_all_packs', db))) return null;
  try {
    const out = (await versionsFor(db, week)).filter((x) => x.published_at);
    if (out.some((x) => x.publish_opts?.push)) return null;
    // Another door (the web planner, a send from the week) records no choice: its sends are here.
    const ids = [...new Set([prev.plan_id, ...out.map((x) => x.plan_id)].filter((id): id is string => !!id))];
    if (!ids.length) return null;
    const [sent, youth, all] = await Promise.all([
      fetchAllRows<{ athlete_id: string; status: string | null }>((from, to) => db.from('workout_deliveries').select('athlete_id, status').in('plan_id', ids).order('id').range(from, to)),
      youthAthleteIds(db), everyone(),
    ]);
    if (youth.failed) return null;
    // A send that failed left nothing on the watch.
    const has = new Set(sent.filter((r) => r.status !== 'failed').map((r) => r.athlete_id));
    const to = all.filter((a) => !has.has(a.id) && !youth.ids.has(a.id));
    // Whoever has no Garmin never has a delivery: they alone don't make it a first send.
    return to.some((a) => a.garmin_auth) ? { to, youth: youth.ids } : null;
  } catch { return null; }
}

/** The club's stored week was written by another door while this publish was on its way: the publish stops. */
class ClubWeekWritten extends DraftChanged {}

/** `draftVersion` (optional): publish only that save of the draft, else DraftChanged and nothing goes out. `until`: see pushToAthletes. */
export async function publishVersion(db: Db, draft: VersionRow, opts: PublishOpts, by: string | null, asked?: string | null, until?: number) {
  // The club's week as it is stored now: another door that writes it from here on stops a person's publish, under the lease below.
  // Never the clock's: it goes out at its hour, whatever is saved at that moment. A week with no plan is worse.
  const clubRow = async () => (draft.athlete_id || !by ? null : stableJson(await clubRowOf(db, draft.week_start)));
  const clubWas = await clubRow();
  // A trainee's draft can be deleted (deleteDraft). A publish that names no version takes the one it read, as if it was
  // named: otherwise the row could go between the write of the plan and the mark, and the week was out with no version.
  const draftVersion = asked ?? (draft.athlete_id && draft.state === 'draft' ? draftVersionOf(draft) : null);
  // This press's mark on the week it takes: whoever finds it without a date knows that it did not finish (giveBackHand).
  const takenAt = draftVersion == null ? null : new Date().toISOString();
  let v = draftVersion == null ? draft : await claimDraft(db, draft, draftVersion, { state: 'published', source: { ...untaken(draft.source), takenAt: takenAt! } });
  const who: Who = v.athlete_id ?? null;
  const drafted = v.body;
  const read = async () => {
    const others = (await versionsFor(db, v.week_start, who)).filter((x) => x.id !== v.id);
    // A week that was taken and not finished reached nobody: this one is no change of it.
    const taken = others.filter(isTaken);
    const prev = live(others.filter((x) => !isTaken(x)));
    return { prev, taken, changes: prev ? diffPlans(prev.body, v.body) : null };
  };
  const timed = draftVersion == null && draft.state === 'scheduled';
  let clockAt: string | null = null;
  // Taken but not published: it goes back to being the draft it was.
  const release = async (e: unknown): Promise<never> => {
    if (e instanceof WeekChanged) {
      // A draft with no hour: the clock would meet the same day again on every run. A coach who was told may publish it
      // again, and that is their choice; nobody was told by the clock, so the next publish says it first.
      const back = () => {
        const q = db.from('weekly_plan_versions').update({ state: 'draft', publish_at: null, source: { ...untaken(v.source), ...(by ? { seen: e.told, told: [...(v.source?.told ?? []), { by, days: e.week.days }], named: both(v.source?.named ?? [], e.week.days) } : {}) } }).eq('id', v.id);
        const rev = v.source?.rev;
        return clockAt ? q.eq('state', 'published').eq('source->>clockAt', clockAt)
          : draftVersion != null ? q.eq('state', 'published').is('published_at', null).eq('source->>takenAt', takenAt!)
            : rev ? q.in('state', ['draft', 'scheduled']).eq('source->>rev', rev) : q.in('state', ['draft', 'scheduled']).is('source->>rev', null);
      };
      const { error } = await twice(back);
      if (error) console.error('[plan-builder] a stopped week is not a draft again', v.id, error.code ?? '');
      throw e;
    }
    // As it was, with its hour. The other door may have recorded its week already, and marked this one, which looked
    // published, as replaced by it (recordPublishedVersion).
    const mine = clockAt ? ['source->>clockAt', clockAt] : ['source->>takenAt', takenAt];
    if (e instanceof ClubWeekWritten && mine[1]) {
      const { error } = await twice(() => db.from('weekly_plan_versions').update({ state: draft.state, source: untaken(v.source) })
        .eq('id', v.id).in('state', ['published', 'superseded']).is('published_at', null).eq(mine[0]!, mine[1]!));
      if (error) console.error('[plan-builder] a stopped week was not put back', v.id, error.code ?? '');
      throw e;
    }
    const at = clockAt;
    const kept = (error: { code?: string } | null | undefined) => { if (error) console.error('[plan-builder] a publish that stopped was not put back', v.id, error.code ?? ''); };
    if (at) kept((await twice(() => giveBack(db, v, at))).error);
    // Never one that did finish: its last write can be stored with only the answer lost.
    if (draftVersion != null) kept((await twice(() => db.from('weekly_plan_versions').update({ state: draft.state }).eq('id', v.id).eq('state', 'published').is('published_at', null).eq('source->>takenAt', takenAt!))).error);
    throw e;
  };
  const { prev, taken, changes: asDrafted } = await read().catch(release);
  let changes = asDrafted;
  const scope = who ? null : changes ? affectedGroups(changes, opts.scope ?? CHANGE_NOTICE_SCOPE) : null; // null = first publish, everyone

  // Who it goes to, read once and before anything is written: without the groups there is no saying who
  // that is. Read again after the write, a failure left a week published and sent to nobody.
  const everyone = await athletesForPush(db, null, who).catch(release);
  const targets = everyone.filter((a) => !scope || (a.groupNo && scope.includes(a.groupNo)));
  // Who hears of it stays whoever it changed; the watches may be everybody's.
  const firstOnWatch = !who && prev && opts.push && !opts.packAlone ? await firstWatchSend(db, v.week_start, prev, () => everyone) : null;
  const watches = !firstOnWatch ? targets
    : [...firstOnWatch.to, ...targets.filter((a) => !firstOnWatch.to.includes(a) && !firstOnWatch.youth.has(a.id))];

  if (timed) clockAt = await takeTimed(db, draft);
  // 'pushed', not 'published': weekly_plans.status is the enum draft|pushed|partial, and
  // 'published' failed the write outright in Postgres (R16, lib/plans/plan-status.ts).
  const write = async () => {
    if (await clubRow() !== clubWas) throw new ClubWeekWritten();
    if (!who) v = { ...v, body: onePracticeWeek(v.body, prev?.body) };
    if (!who && prev) v = { ...v, body: withOwnPacks(v.body, prev.body) };
    v = await withRowMarks(db, v, who); // first: a mark that is kept is no change of the week
    v = await withRowKeys(db, v, who);
    if (who) v = await draftOnWeekNow(db, v, who);
    else await keepReplaced(db, v); // by hand too: the page that publishes was not always asked about it
    return writeLegacyPlan(db, v.week_start, v.body, 'pushed', who, by ?? v.created_by ?? null);
  };
  // The club's waits its turn and always goes: a run that died with the lease would keep the week from every run after it.
  // The clock waits too: written between a planner's look and its write, the week that went out was a draft again.
  const held = await (who ? holdWeeks(db, [who], v.week_start, write) : inWeekTurn(db, CLUB, v.week_start, write).then((value) => ({ busy: false as const, value }))).catch(release);
  if (held.busy) return release(new WeekBusy());
  const planId = held.value;
  // Off: a week is told of as it always was, and no choice is kept on it.
  const tellsSince = await planTellSince(db), tells = tellsSince !== null;
  if (opts.announce && (!tells || timed || !opts.notify)) opts = { ...opts, announce: undefined };
  const joined = v.body !== drafted;
  if (joined && prev) changes = diffPlans(prev.body, v.body);
  // DEFAULT_OVERWRITE_WATCH: a change reaches watches only when the coach asks for it.
  const push = opts.push && (!prev || opts.overwriteWatch || !!firstOnWatch);
  const waitingLine = () => ({ state: 'pending', retry_at: new Date((until ?? Date.now() + NOW_SEND_BUDGET_SEC * 1000) + 60_000).toISOString() });
  // Who it goes to, on record before it is marked published: a run cut after the mark leaves the list to the clock.
  // A week a person took (claimDraft) reads published already, with no plan to send by yet: theirs is written below.
  if (push && draftVersion == null) await writeLines(db, v.id, watches, waitingLine());

  // Before anybody is told. A failure passed for done, and the clock published the week again on every run, with its
  // messages. A timed week is finished only while it is still this run's, and still the week that stands.
  // Not read or not written here: it stays taken, for the runners may see it by now. The next run finishes it (giveBackUnfinished).
  const stands = !timed || await isLive(db, v);
  const publishedAt = new Date().toISOString();
  const mark = db.from('weekly_plan_versions').update({
    state: 'published', plan_id: planId, published_at: publishedAt, published_by: by, publish_opts: opts,
    ...(joined ? { body: v.body } : {}),
  }).eq('id', v.id);
  const finish = async () => {
    const answer = await (clockAt ? mark.eq('state', 'published').eq('source->>clockAt', clockAt)
      : takenAt ? mark.eq('state', 'published').is('published_at', null).eq('source->>takenAt', takenAt) : mark).select('id');
    if (answer.error) {
      // It may have been written with only its answer lost: no run would meet this version again, and nobody would be told.
      const { data, error } = await twice(() => db.from('weekly_plan_versions').select('id').eq('id', v.id).eq('state', 'published').eq('published_at', publishedAt));
      if (data?.length) return data as Array<{ id: string }>;
      // Neither came back, so nobody is told by a week that may be up: the coach is, and looks.
      if (error) throw new Error('החיבור נקטע באמצע הפרסום. כדאי לפתוח את השבוע מחדש: אם הוא מופיע כמפורסם, ההודעות והשליחה לשעונים עוד לא יצאו.');
    }
    return check(answer) as Array<{ id: string }> | null;
  };
  const marked = !stands ? [] : await (timed ? finish() : finish().catch(release));
  // The same for a person's publish that was slow enough to be taken for cut: another press has the week by now.
  if ((timed || takenAt) && !marked?.length) {
    try { await undoWrite(db, v, planId, who); }
    catch (e) { console.error('[plan-builder] a stopped week is still shown', v.id, (e as { code?: string })?.code ?? (e as Error)?.name); }
    throw new DraftChanged();
  }
  // Not from the clock (cron/tick): it has 60 s for everything it does. Those runs are matched at their next sync.
  if (!timed || by) matchAtPublish(db, { weekStart: v.week_start, athleteId: who }, PUBLISH_MATCH_LONG_MS);
  // After the mark: the other way round, a failure between the two made this change a week's first, sent to every watch.
  if (prev && prev.id !== v.id) await db.from('weekly_plan_versions').update({ state: 'superseded' }).eq('id', prev.id);
  // Also when it finished since: the run that has it stops (weekGone, undoWrite).
  for (const x of taken) await db.from('weekly_plan_versions').update({ state: 'superseded' }).eq('id', x.id).eq('state', 'published');

  // Whoever was still waiting for the week this one replaces has nothing of it to overwrite: they get this one,
  // also without `overwriteWatch`.
  const waited: string[] = [];
  for (const x of taken) waited.push(...await closeWaiting(db, x.id));
  const ofPrev = prev ? await closeWaiting(db, prev.id) : [];
  waited.push(...ofPrev);
  // Only marks: it is still the week they are waiting for, so nobody loses their turn, also with nothing sent to watches.
  // So is a pack's own week without the watches: the others still wait for theirs.
  const marks = !!prev && (sameWorkouts(prev, v) || (!!opts.packAlone && !opts.push));
  // A real change that goes to watches: who waits to be tried again waits for this week instead. Without the watch: as before.
  const carries = marks || (!!prev && !!opts.push);
  const carried = !carries ? [] : await carryRetries(db, prev!.id, v.id, marks ? undefined : new Set(everyone.map((a) => a.id as string)));
  const missed = everyone.filter((a) => waited.includes(a.id));
  const sendTo = (push ? [...watches, ...missed.filter((a) => !watches.includes(a))] : opts.push ? missed : []).filter((a) => !carried.includes(a.id));
  // Before the messages and the first send: if this run is cut, the tick finds who is left.
  const listed = await writeLines(db, v.id, sendTo, waitingLine());
  await dropOtherWaiting(db, v.id, [...sendTo, ...carried.map((id) => ({ id }))], publishedAt);
  // Published without the watch: nobody will send it to them by itself, so the coach sees them as not sent.
  let waitingNotSent = 0;
  if (!opts.push) {
    const still = marks ? missed.filter((a) => ofPrev.includes(a.id)) : [];
    await writeLines(db, v.id, still, { state: 'pending', retry_at: new Date().toISOString() });
    const none = missed.filter((a) => !still.includes(a));
    await writeLines(db, v.id, none, { state: 'failed', error_code: 'newer_version' });
    // Who waited to be tried again too: the week they waited for is not sent any more, and this one is not sent to them.
    const stopped = marks || !prev ? [] : await carryRetries(db, prev.id, v.id, new Set(everyone.map((a) => a.id as string)), { state: 'failed', error_code: 'newer_version', error: null, retry_at: null });
    waitingNotSent = new Set([...none.map((a) => a.id as string), ...stopped]).size;
  }
  const stillWaiting = carries ? await waitingBeside(db, v.id, sendTo) : 0;
  // "There is a plan for the week", once per runner (./week-told). Also for a change of a week that waits for its hour:
  // nobody heard of it yet, so this is no update to them.
  let announceAt: string | null = null, toldNow = 0, notTold = false;
  const soFar = tells ? await versionsFor(db, v.week_start, who).catch(() => []) : [];
  const waits = tellAt(soFar, israelToday()), waiting = !!waits && waits.getTime() > Date.now();
  // The club's first message still waits for its hour: the pack hears of its week then, with everybody.
  if (opts.packAlone && waiting) opts = { ...opts, notify: false };
  let first = tells && (!changes || firstTelling(soFar)?.id === v.id || waiting);
  // Without a message of its own it may still wait: the coach only marked workouts, and the first message stands.
  let later = first && (opts.announce === 'hour' || (!opts.notify && waiting));
  const back = standing(soFar)?.back ?? 0;
  // Of a change that waits for the hour: who was told already hears of it now, the others at the hour.
  let updateNow = new Set<string>();
  if (later) {
    // An hour is promised only when somebody hears at it. Not read = it is: the clock looks again by itself.
    const p = tellsSince === null || !soFar.length ? undefined : await hourPeople(db, v.week_start, who, soFar, tellsSince, new Date()).catch(() => undefined);
    if (!p || p.to.length || p.again.length) {
      announceAt = (waits ?? nextRoundHour(new Date(publishedAt))).toISOString();
      if (changes && opts.notify) updateNow = new Set(p?.heard);
    }
    // They heard of the week since it went up, by "send now" or by the watch: this is a change they hear of at once.
    else if (changes && p.heard.length) first = later = false;
    else notTold = opts.notify;
  }
  // The club's week, new or changed, is not the plan of whoever has one of their own.
  const own = !tells || who || later ? null : await ownWeeks(db, v.week_start).catch(() => undefined);
  // Not read: whoever is in the academy may have one, and hears nothing of the club's.
  const mayHave = new Set(own === undefined ? everyone.filter((a) => a.is_academy).map((a) => a.id as string) : []);
  const theirs = (id: string) => !own?.given.has(id) && !own?.unread.has(id) && !mayHave.has(id);
  // It waits for the owner's yes: who was told is recorded as it goes out (./week-told).
  const asks = tells && opts.notify && !!(await heldAs([changes ? 'plan_changed' : 'plan_published']));
  const toldMarks = [{ week: v.week_start, whose: who ? 'own' as const : 'club' as const }, ...(back ? [{ week: v.week_start, whose: who ? 'own' as const : 'club' as const, back }] : [])];
  if (first) {
    if (!later) {
      // Not read = nobody now, and Saturday 18:00 does it.
      const people = own === undefined ? [] : everyone.map((a) => a.id as string).filter(theirs);
      // Without the coach's message: only whoever asked to hear of a plan that is up, as before.
      const to = opts.notify ? people : changes ? [] : await askedForPlanReady(db, people);
      const r = await tellWeek(db, { week: v.week_start, who, workouts: workoutsOf(v.body), message: opts.message, prepWeek: opts.prepWeek, door: 'publish', again: opts.notify && (!timed || !!changes || !!back), back }, to);
      toldNow = r.told.length + r.updated.length;
      notTold = r.failed || own === undefined;
    }
  } else if (tells && opts.notify) {
    const to = targets.map((a) => a.id as string).filter(theirs);
    if (!asks) await claimTold(db, v.week_start, who ? 'own' : 'club', to, 'changed');
    if (back && !asks) await claimTold(db, v.week_start, who ? 'own' : 'club', to, 'changed', back);
    notTold = to.length < targets.length && own === undefined;
  }
  // Who the coach's message told, for "tell me when the plan is up" below.
  let justTold = new Set<string>(), inInbox = new Set<string>();
  if (opts.notify) {
    // The coach's message and the change list are sent as written (changeMessage is Hebrew,
    // docs/notifications-copy.md); only the default line and the titles follow the reader.
    const own = opts.message || (changes ? changeMessage(changes) : null);
    const hear = targets.filter((a) => (first ? updateNow.has(a.id) : theirs(a.id)));
    if (first) toldNow += hear.length;
    const went = !hear.length ? [] : await notifyAthletes(hear.map((a): NotifyAthleteOptions => ({
      athleteId: a.id, kind: changes ? 'plan_changed' : 'plan_published', category: 'program', url: changes ? PLAN_RUNNER_URL : planOutUrl(v.week_start), ...(who ? {} : { about: v.week_start.slice(0, 10) }), ...(asks ? { tells: { marks: toldMarks } } : {}),
      copy: (locale) => planPublishedCopy(locale, { changed: !!changes, body: own, week: v.week_start.slice(0, 10) }),
    })));
    justTold = new Set(hear.filter((_, i) => heardIt(went?.[i])).map((a) => a.id as string));
    // No phone took it, and it is in their inbox: the second message is then for the phone alone.
    inInbox = new Set(hear.filter((a, i) => { const r = went?.[i]; return !justTold.has(a.id) && r?.status === 'fulfilled' && !r.value.lost && !r.value.suppressed && !r.value.held; }).map((a) => a.id as string));
    // The switch went off meanwhile: it is out.
    const gone = !asks ? [] : hear.filter((_, i) => { const r = went?.[i]; return r?.status === 'fulfilled' && !!r.value && !r.value.held && !r.value.lost && !r.value.suppressed; }).map((a) => a.id as string);
    if (gone.length) for (const m of toldMarks) await claimTold(db, m.week, m.whose, gone, 'changed', m.back);
    // The staff copy is about the club's week; a trainee's own week is their coach's business.
    if (changes && !who) {
      const staff = (await recipientsForKind('plan_changed', db)) ?? [];
      await notifyAthletes(staff.filter((id) => id !== by).map((id): NotifyAthleteOptions => ({
        athleteId: id, kind: 'plan_changed', category: 'management', url: PLAN_STAFF_URL, copy: (locale) => planChangedStaffCopy(locale, { body: own, week: v.week_start.slice(0, 10) }),
      })));
    }
  }
  // "Notify me when the plan is published" (opt-in category plan_ready): every first publish of a week,
  // whether or not the coach ticked notify, but for whoever that message has just told. Category prefs and quiet hours apply in notifyAthlete's send path.
  // With the switch on tellWeek has done it, in the same single message.
  if (!tells) {
    if (!changes) await notifyPlanReady(db, v.week_start, targets.map((a) => a.id), justTold, inInbox);
  }
  if (sendTo.length) await pushToAthletes(db, { ...v, plan_id: planId, publish_opts: opts }, sendTo, listed ? new Map(sendTo.map((a) => [a.id, WAITING])) : undefined, { until });
  // `garmin`: of the people it is for, how many have a Garmin linked. Beside `pushed: 0` it says what was not sent to a watch.
  return {
    planId, scope, notified: first ? toldNow : opts.notify ? targets.filter((a) => theirs(a.id)).length : 0, pushed: sendTo.length, garmin: watches.filter((a) => !!a.garmin_auth).length,
    // Beside `pushed`: who gets this week by itself, when their turn to be tried again comes. Absent = nobody, or not read.
    ...(stillWaiting ? { stillWaiting } : {}),
    // Published without the watch: who waited for the week before and now gets neither. They are `failed` in `push` of the week too.
    ...(waitingNotSent ? { waitingNotSent } : {}),
    ...(who ? { weekVersion: versionOut(v.body) } : {}),
    // `announceAt`: they are told by themselves at that time. `notTold`: some could not be told now; Saturday 18:00 tries again.
    ...(tells ? { announceAt, ...(notTold ? { notTold } : {}) } : {}),
  };
}

interface PushRow { athlete_id: string; state: string; attempts: number; retry_at: string | null; error_code?: string | null; error?: string | null }
type SeenLine = Pick<PushRow, 'state' | 'attempts' | 'error'>;

/**
 * A line nobody has taken yet: the week goes to this runner and their turn has not come. Any list may
 * take it (claimPush); its `retry_at` only says when the tick starts looking for it.
 */
const WAITING: SeenLine = { state: 'pending', attempts: 0 };
const isWaiting = (l?: SeenLine) => l?.state === WAITING.state && l.attempts === WAITING.attempts;

/** One line per runner, never over a line that is there. False when it did not work: the send goes on without them, as it did before. */
async function writeLines(db: Db, versionId: string, athletes: Array<{ id: string }>, line: { state: string; error_code?: string; retry_at?: string }): Promise<boolean> {
  if (!athletes.length) return true;
  try {
    const { error } = await db.from('plan_push_status').upsert(
      athletes.map((a) => ({ athlete_id: a.id, version_id: versionId, error_code: null, error: null, retry_at: null, ...line, attempts: 0, updated_at: new Date().toISOString() })),
      { onConflict: 'athlete_id,version_id', ignoreDuplicates: true });
    if (!error) return true;
    console.error('[plan-builder] push lines not written', versionId, error.code ?? '');
  } catch (e) { console.error('[plan-builder] push lines not written', versionId, (e as Error)?.name); }
  return false;
}

/**
 * Lines left by an earlier try at publishing this version that stopped, for people it does not go to now. Only those from
 * before it was published (`before`): the clock may carry a waiting runner to it from then on (carryRetries), and they stay.
 */
async function dropOtherWaiting(db: Db, versionId: string, sendTo: Array<{ id: string }>, before: string) {
  const table = () => db.from('plan_push_status');
  const { data, error } = await table().select('athlete_id').eq('version_id', versionId).eq('state', WAITING.state).eq('attempts', WAITING.attempts);
  const ids = ((data as Array<{ athlete_id: string }> | null) ?? []).map((r) => r.athlete_id).filter((id) => !sendTo.some((a) => a.id === id));
  const gone = ids.length ? await table().delete().eq('version_id', versionId).in('athlete_id', ids).eq('state', WAITING.state).eq('attempts', WAITING.attempts).lt('updated_at', before) : null;
  if (error || gone?.error) console.error('[plan-builder] old waiting lines not dropped', versionId, (error ?? gone?.error)?.code ?? '');
}

/** How many wait for their turn on this version, beside those it goes to now. */
async function waitingBeside(db: Db, versionId: string, sendTo: Array<{ id: string }>): Promise<number> {
  const { data, error } = await db.from('plan_push_status').select('athlete_id').eq('version_id', versionId).in('state', ['backoff', 'pending']);
  if (error) console.error('[plan-builder] waiting lines not counted', versionId, error.code ?? '');
  return ((data as Array<{ athlete_id: string }> | null) ?? []).filter((r) => !sendTo.some((a) => a.id === r.athlete_id)).length;
}

/**
 * The week was replaced or withdrawn: who is still waiting for it will not get it. Returns them, with
 * those whose line a tick closed for the same reason a moment earlier (runScheduledPlanPublishes).
 */
async function closeWaiting(db: Db, versionId: string): Promise<string[]> {
  const { data, error } = await db.from('plan_push_status').update({ state: 'skipped', error_code: 'stale_version', retry_at: null, updated_at: new Date().toISOString() })
    .eq('version_id', versionId).eq('state', WAITING.state).eq('attempts', WAITING.attempts).select('athlete_id');
  if (error) console.error('[plan-builder] waiting lines not closed', versionId, error.code ?? '');
  const closed = await db.from('plan_push_status').select('athlete_id').eq('version_id', versionId).eq('state', 'skipped').eq('error_code', 'stale_version').eq('attempts', WAITING.attempts);
  return [...new Set([data, closed.data].flatMap((d) => (d as Array<{ athlete_id: string }> | null) ?? []).map((r) => r.athlete_id))];
}

/** The same workouts, whatever the coach marked. An empty week is the same as none. */
const sameWorkouts = (a: VersionRow, b: VersionRow) => onlyMarks(a, b) && !diffPlans(a.body, b.body).length;

/**
 * The week that stands now, when whoever waits to be tried again for version `id` waits for it instead; else null: every
 * publish since only marked workouts, or went to watches. It may still be on its way (no `published_at`, and then what it
 * is told to do may not be known yet: the next run looks again). A version another door recorded (no `publish_opts`) does
 * its own sending, so nothing is carried to it.
 */
function carriesOn(vs: VersionRow[], id: string): VersionRow | null {
  const since = standing(vs)?.since ?? [], now = live(vs), i = since.findIndex((x) => x.id === id);
  if (i < 0 || !now || now.id === id) return null;
  const after = [...since.slice(i + 1), ...(now.published_at ? [] : [now])];
  const on = after.at(-1)?.id === now.id && after.every((x, k) => !x.published_at || (x.publish_opts && (x.publish_opts.push || sameWorkouts(after[k - 1] ?? since[i], x))));
  return on ? now : null;
}

/**
 * Whoever waits to be tried again for `from` waits for `to` instead, with the same turn, tries and reason (GARMIN_DOWN:
 * no second copy beside the first). Each line is closed only as it was read, and before the new one is written: a send
 * that has it right now keeps it, and what comes of it is the clock's to carry. Returns whom it closed.
 * `only`: nobody else is carried (a runner the week no longer goes to is no one who waits for it).
 * `as`: what they are on the new list instead of waiting. The tries stay on the line either way: the next send, also by a
 * press, must know that something of the first may be on the watch.
 */
async function carryRetries(db: Db, from: string, to: string, only?: Set<string>, as?: Pick<PushRow, 'state' | 'retry_at'> & { error_code: string; error: null }): Promise<string[]> {
  const table = () => db.from('plan_push_status');
  const { data, error } = await table().select('athlete_id, state, attempts, retry_at, error_code, error').eq('version_id', from).in('state', ['backoff', 'pending']);
  if (error) console.error('[plan-builder] retries not read', from, error.code ?? '');
  const now = Date.now();
  const lines = ((data as Array<PushRow & { error: string | null }> | null) ?? [])
    .filter((l) => !only || only.has(l.athlete_id))
    .filter((l) => l.state === 'backoff' || isWaiting(l) || (l.retry_at && Date.parse(l.retry_at) <= now));
  const moved: string[] = [];
  const carry = async ({ athlete_id, ...line }: (typeof lines)[number]) => {
    // A person published again since: what the earlier send did is not taken for done.
    const theirs = { ...line, error: withoutSince(line.error) };
    const at = () => ({ updated_at: new Date().toISOString() });
    const mine = table().update({ state: 'skipped', error_code: 'stale_version', error: null, retry_at: null, ...at() })
      .eq('version_id', from).eq('athlete_id', athlete_id).eq('state', line.state).eq('attempts', line.attempts);
    const closed = await (line.retry_at ? mine.eq('retry_at', line.retry_at) : mine.is('retry_at', null)).select('athlete_id');
    // An error can also be only the answer lost, with the line closed: it is put back below too.
    let bad: { code?: string } | null = closed.error;
    if (!bad && !closed.data?.length) return;
    if (!bad) try {
      const put = await table().upsert({ athlete_id, version_id: to, ...theirs, ...as, ...at() }, { onConflict: 'athlete_id,version_id', ignoreDuplicates: true }).select('athlete_id');
      bad = put.error;
      // Already on the new list with its turn not come: it waits as it did. A line somebody took is left alone.
      if (!bad && !put.data?.length) bad = (await table().update({ ...theirs, ...as, ...at() }).eq('version_id', to).eq('athlete_id', athlete_id).eq('state', WAITING.state).eq('attempts', WAITING.attempts)).error;
    } catch (e) { bad = { code: (e as Error)?.name }; }
    if (!bad) { moved.push(athlete_id); return; }
    console.error('[plan-builder] a retry was not carried', to, bad.code ?? '');
    // Back as it was: the clock finds it there and carries it.
    const back = await table().update({ ...line, ...at() }).eq('version_id', from).eq('athlete_id', athlete_id).eq('state', 'skipped').eq('error_code', 'stale_version').eq('attempts', line.attempts);
    if (back.error) console.error('[plan-builder] a retry was lost', from, back.error.code ?? '');
  };
  for (let i = 0; i < lines.length; i += 10) await Promise.all(lines.slice(i, i + 10).map(carry));
  return moved;
}

/**
 * Take this runner's send of this version, or null when somebody else has it: the row is written
 * 'pending' only if it is still as it was read, and `retry_at` says when a claim nobody finished
 * stops counting (then the tick sends it). `seen`: the line the caller's list was built on; another
 * one since then means another list has already sent it, or the week stopped going to them.
 */
async function claimPush(db: Db, versionId: string, athleteId: string, seen?: SeenLine): Promise<number | null> {
  const prior = check(await db.from('plan_push_status').select('attempts, state, retry_at, error_code').eq('athlete_id', athleteId).eq('version_id', versionId).maybeSingle()) as Omit<PushRow, 'athlete_id'> | null;
  const now = Date.now();
  const attempts = (prior?.attempts ?? 0) + 1;
  const claim = { state: 'pending', error_code: prior?.error_code === GARMIN_DOWN ? GARMIN_DOWN : null, error: null, attempts, retry_at: new Date(now + SEND_LOCK_TTL_SEC * 1000).toISOString(), updated_at: new Date(now).toISOString() };
  if (!prior) {
    const { error } = await db.from('plan_push_status').insert({ athlete_id: athleteId, version_id: versionId, ...claim });
    if (error && error.code !== '23505') throw new Error(error.message);
    return error ? null : attempts;
  }
  if (prior.state === 'pending' && prior.attempts > 0 && prior.retry_at && Date.parse(prior.retry_at) > now) return null;
  if (seen && (prior.attempts !== seen.attempts || prior.state !== seen.state)) return null;
  const mine = check(await db.from('plan_push_status').update(claim).eq('athlete_id', athleteId).eq('version_id', versionId).eq('attempts', prior.attempts).eq('state', prior.state).select('attempts').maybeSingle());
  return mine ? attempts : null;
}

/** plan_push_status.error_code beside state 'sent'; `error` holds the days. */
const OLD_NOT_REMOVED = 'old_not_removed';
/** In a sent line's `error`: the days a cancelled workout was taken off. */
const TAKEN_OFF = 'taken off: ';
/** At the end of a line's `error`: the days with a workout that did not go, for one of the day was run (push-week `ranUnclear`). */
const LEFT_AS_IS = 'ran, not known which: ';
/** After those days: the ones of them where another workout did go. */
const PARTLY = '; partly sent: ';
const daysIn = (text: string | undefined) => text?.match(/\d{4}-\d\d-\d\d/g) ?? [];
/** What a sent line says beside "sent": what stayed on the watch, and what was cancelled and went. */
function besideSent(code: string | null, error: string | null) {
  const [line, unclear] = String(error ?? '').split(LEFT_AS_IS);
  const [still, went] = line.split(TAKEN_OFF);
  const stayed = still.replace(/; $/, '');
  const old = code === OLD_NOT_REMOVED ? daysIn(stayed) : [];
  return {
    ...(unclear ? stayedAnswer({ oldStays: old, ranUnclear: daysIn(unclear.split(PARTLY)[0]), sentDates: daysIn(unclear.split(PARTLY)[1]), workoutIds: stayed.endsWith(NOTHING_NEW) ? [] : ['new'] })
      : code === OLD_NOT_REMOVED ? oldStaysAnswer({ days: old, arrived: !stayed.endsWith(NOTHING_NEW) }, 'coach') : {}),
    ...takenOffAnswer(daysIn(went)),
  };
}

/** The week was replaced or withdrawn since the list was built. A read that fails is not an answer: the send goes on. */
async function weekGone(db: Db, versionId: string): Promise<boolean> {
  try {
    const { data } = await db.from('weekly_plan_versions').select('state').eq('id', versionId).maybeSingle();
    return ['superseded', 'unpublished'].includes((data as { state?: string } | null)?.state ?? '');
  } catch { return false; }
}

/** Is "there is a plan for the week" still to go out for it at a round hour? Not read = no: the watch says it itself, as before. */
async function messageWaits(db: Db, v: VersionRow): Promise<boolean> {
  try {
    if ((await planTellSince(db)) === null) return false;
    const at = tellAt(await versionsFor(db, v.week_start, v.athlete_id ?? null), israelToday());
    return !!at && at.getTime() > Date.now();
  } catch { return false; }
}

/**
 * `watch_changed_days_only`: the days of a trainee's week that are the same as in the last version that was sent to their watch, so a
 * fix sends only what it changed (push-week `unchanged`). undefined = the whole week goes, as before: the switch is off, no earlier
 * version was sent, the week was taken back since, another door saved it since (it leaves no line here), or it was not read.
 */
async function sameAsSent(db: Db, v: VersionRow): Promise<Set<number> | undefined> {
  if (!v.athlete_id) return undefined;
  try {
    if (!(await isFeatureEnabled('watch_changed_days_only', v.athlete_id, db))) return undefined;
    // Newest first.
    const older = (await storedVersions(db, v.week_start, v.athlete_id)).filter((x) => x.version < v.version && x.state !== 'draft' && x.state !== 'scheduled' && !isTaken(x));
    if (!older.length) return undefined;
    const rows = check(await db.from('plan_push_status').select('version_id').eq('athlete_id', v.athlete_id).eq('state', 'sent').in('version_id', older.map((x) => x.id))) as Array<{ version_id: string }> | null;
    const sent = new Set((rows ?? []).map((r) => r.version_id));
    for (const x of older) {
      if (x.state === 'unpublished' || recordedFrom(x)) return undefined;
      if (sent.has(x.id)) return new Set(daysAlike(workoutsOf(normalizeWorkoutParts(x.body)), workoutsOf(normalizeWorkoutParts(v.body))));
    }
  } catch (e) {
    console.error('[plan-builder] what was sent before was not read, the whole week goes', v.id, errorCode(e));
  }
  return undefined;
}

/**
 * `watch_changed_days_only`, before the press: the days (0-6) of a trainee's week that a publish to their Garmin would send now, for the
 * draft that stands, or with none the week that is out. Built the way the publish and the send build it, by our own records alone:
 * what the runner did in Garmin is seen only by the send itself, which then sends that day too. undefined = every day still ahead, as
 * always: the switch is off, nothing was sent before, the week is on the watch already (a press sends it whole), or it is not known.
 */
export async function watchSendDays(db: Db, week: string, who: Who): Promise<number[] | undefined> {
  if (!who) return undefined;
  try {
    if (!(await isFeatureEnabled('watch_changed_days_only', who, db))) return undefined;
    const vs = await storedVersions(db, week, who);
    const asks = draftOf(vs) ?? live(vs);
    if (!asks) return undefined;
    const line = check(await db.from('plan_push_status').select('state').eq('athlete_id', who).eq('version_id', asks.id).maybeSingle()) as { state: string } | null;
    if (line?.state === 'sent') return undefined;
    const v = asks.state === 'published' ? asks : await draftOnWeekNow(db, await withRowKeys(db, asks, who), who);
    const [unchanged, [athlete], planId] = await Promise.all([sameAsSent(db, v), athletesForPush(db, null, who), legacyRowOf(db, week, who)]);
    if (!unchanged || !athlete?.garmin_auth || !planId) return undefined;
    return await daysToSend({ supabase: db, athlete, plannedWorkouts: normalizeWorkoutParts(v.body).workouts, weekStartDate: week, planId, paceTarget: await paceAlertsFor(athlete, db as any), unchanged }) ?? undefined;
  } catch (e) {
    if (!(e instanceof WeekChanged)) console.error('[plan-builder] which days a send would write was not read', errorCode(e));
    return undefined;
  }
}

/**
 * `seen`: per runner, the line the list was built on (none = no line yet).
 * `onlyLive`: the tick's own retry. A week published while the list runs stops it for whoever is left: the old week
 * would land on top of the new one. A send already under way holds the runner's days (lib/watch/send-lock.ts), so the
 * new week's send is refused meanwhile and tried again after it.
 * `down`: who is tried again because Garmin was down. Their new workout never goes beside an earlier copy.
 * `half`: who was tried for an earlier version of the week, and may have some of it. The same rule.
 * `until`: no runner is taken from this time on; whoever is left keeps their line.
 * `toOne`: a person sends it to this one runner, so it is no group message (item 142).
 */
export async function pushToAthletes(db: Db, v: VersionRow, athletes: any[], seen?: Map<string, SeenLine>, opts: { onlyLive?: boolean; down?: Set<string>; half?: Set<string>; until?: number; toOne?: boolean } = {}) {
  const until = opts.until ?? Infinity;
  // Its message waits for the round hour, and says it to those with a watch too. Also when this publish only marked workouts.
  const quiet = v.publish_opts?.announce === 'hour' || (v.publish_opts?.notify === false && await messageWaits(db, v))
    || (!v.athlete_id && !opts.toOne && await watchMessageHeld());
  const workouts = normalizeWorkoutParts(v.body).workouts;
  const own = v.athlete_id ? undefined : normalizeParsedWorkouts(v.body).packWeeks;
  // The club week: each runner their own pack's paces, all three in the step's text, as every other
  // sender of it (lib/plans/watch-paces). A trainee's week is one person's and goes as written.
  const packs = v.athlete_id ? null : splitIntoGroups({ workouts });
  // A pack with a week of its own (./pack-weeks): that one, with no other pack's paces.
  const alone = own ? splitIntoGroups({ workouts, packWeeks: own }) : null;
  const weekOf = (a: { pack?: PaceGroupKey | null }) => {
    const pack = a.pack ?? 'group2';
    return !packs ? workouts : own?.[Number(pack.slice(-1)) as GroupNo] ? markWaits(alone![pack].workouts) : withGroupPaces(packs[pack].workouts, packs);
  };
  const queue = [...athletes];
  let gone = false;
  const work = async () => {
    for (let a = queue.shift(); a && Date.now() < until; a = queue.shift()) {
      const waiting = isWaiting(seen?.get(a.id));
      // Only whoever has nothing of it yet: a line that was tried before is looked at below, or was asked for by a person.
      if (waiting && (gone ||= await weekGone(db, v.id))) continue;
      let attempts = await claimPush(db, v.id, a.id, seen?.get(a.id));
      if (attempts === null) continue;
      if (!a.garmin_auth) {
        await db.from('plan_push_status').upsert({ athlete_id: a.id, version_id: v.id, state: 'skipped', error_code: 'no_garmin', attempts, retry_at: null, updated_at: new Date().toISOString() }, { onConflict: 'athlete_id,version_id' });
        continue;
      }
      let state = 'sent', code: string | null = null, error: string | null = null, retry: string | null = null;
      // Only the clock goes on from where a send stopped. A person's press begins again: it may be there to put a day back.
      // This version is there already and is sent again by a person: the whole week, it may be there to put a day back.
      const unchanged = seen?.get(a.id)?.state === 'sent' ? undefined : await sameAsSent(db, v);
      let since = opts.onlyLive ? sinceOf(seen?.get(a.id)?.error) : null;
      try {
        const current = opts.onlyLive ? await isLive(db, v).catch(() => null) : true; // null = not read
        // Pace alarms are for a trainee's own week, never the club's (Ofer, 2026-10-11; push-workouts).
        const r: Partial<PushResult> = current === false ? {} : current === null ? { notReadOnly: true, error: 'Not sent: whether this week is still the published one could not be read' }
          : await pushWeekToAthlete({ supabase: db, athlete: a, plannedWorkouts: weekOf(a), weekStartDate: v.week_start, planId: v.plan_id, paceTarget: !!v.athlete_id && await paceAlertsFor(a, db as any), cleanDayOnce: true, sayHeld: true, from: 'plan-builder',
            // What was cancelled goes once, by a coach's publish or press. The clock's retry only says that it is still there.
            cancelled: opts.onlyLive ? 'say' : 'take',
            ...(quiet ? { notify: false } : {}), mayTell: () => mayTellOfVersion(db, v.id, a.id, !!opts.onlyLive),
            repeatable: () => isFeatureEnabled('plan_push_down_retry', a.id, db), neverBeside: !!opts.down?.has(a.id) || !!opts.half?.has(a.id),
            ...(since ? { since } : {}), ...(unchanged?.size ? { unchanged } : {}) });
        since = r.began ?? since;
        const left = leftBehind(r);
        if (current === false) {
          (state = 'skipped'), (code = 'stale_version');
          // Nothing was sent: the new week finds them by it (closeWaiting). Not when it looked while this line was
          // taken, a few milliseconds: then a change without "overwrite" doesn't reach this runner.
          if (waiting) attempts = 0;
          // The new week is theirs to wait for: the line goes back as it was, and the next run carries it to the new version.
          const was = seen?.get(a.id) as PushRow | undefined;
          if (was && await versionsFor(db, v.week_start, v.athlete_id ?? null).then((vs) => !!carriesOn(vs, v.id), () => false)) {
            await db.from('plan_push_status').update({ state: was.state, attempts: was.attempts, error_code: was.error_code ?? null, error: null, retry_at: was.retry_at ?? new Date().toISOString(), updated_at: new Date().toISOString() })
              .eq('athlete_id', a.id).eq('version_id', v.id).eq('state', 'pending').eq('attempts', (was.attempts ?? 0) + 1);
            continue;
          }
        }
        else if (r.nothingSent) (state = 'skipped'), (code = 'nothing_to_send');
        // On an easy week (lib/watch/easy-hold.ts): closed too, in the words of a week with nothing for them.
        else if (r.easyWeek) (state = 'skipped'), (code = 'nothing_to_send');
        // Marked "monitoring only": closed, so the clock does not try again and taking the mark off sends nothing by itself.
        else if (r.monitorOnly) (state = 'skipped'), (code = 'monitor_only'), (error = r.error ?? null);
        // Our own read failed and the watch was not touched: tried again by itself, a few times.
        else if (r.notReadOnly) (state = attempts < (opts.down?.has(a.id) ? PUSH_DOWN_MAX_ATTEMPTS : PUSH_READ_TRIES) ? 'backoff' : 'failed'), (code = 'not_read'), (error = r.error ?? null);
        else if (r.status !== 'success') ({ state, code } = classifyPushError(r.error)), (error = r.error ?? null);
        // It arrived, and Garmin would not take the earlier workout off: still "sent", and the list says it.
        else if (left) (code = OLD_NOT_REMOVED), (error = `still on Garmin: ${left.days.join(', ')}${left.arrived || r.oldStays?.length ? '' : NOTHING_NEW}`);
        // What was cancelled and went, for the list: kept in the same line, for it has no column of its own.
        if (state === 'sent' && r.cancelledOff?.length) error = [error, `${TAKEN_OFF}${r.cancelledOff.join(', ')}`].filter(Boolean).join('; ');
        const partly = r.ranUnclear?.filter((d) => r.sentDates?.includes(d)) ?? [];
        if ((state === 'sent' || code === 'nothing_to_send') && r.ranUnclear?.length) error = [error, `${LEFT_AS_IS}${r.ranUnclear.join(', ')}${partly.length ? `${PARTLY}${partly.join(', ')}` : ''}`].filter(Boolean).join('; ');
        if (state === 'sent' && nothingNew(r)) error = withNoWorkout(error);
        if (r.again) (state = attempts < PUSH_DOWN_MAX_ATTEMPTS ? 'backoff' : 'failed'), (code = GARMIN_DOWN);
      } catch (e: any) { ({ state, code } = classifyPushError(e?.message)); error = String(e?.message || e); }
      if (state === 'backoff') retry = nextRetryAt(attempts);
      // Until it is sent, whatever stopped it this time: the next press or tick must know not to put a second copy beside the first.
      if (opts.down?.has(a.id) && state !== 'sent' && state !== 'skipped') code = GARMIN_DOWN;
      // Written once more when it is refused: a line that stays "pending" is sent again by the clock, and this one was.
      const line = { athlete_id: a.id, version_id: v.id, state, error_code: code, error: state === 'backoff' && since ? withSince(error, since) : error, attempts, retry_at: retry, updated_at: new Date().toISOString() };
      const { error: unsaid } = await twice(() => db.from('plan_push_status').upsert(line, { onConflict: 'athlete_id,version_id' }));
      if (unsaid) console.error('[plan-builder] a send is not on record', v.id, unsaid.message);
    }
  };
  await Promise.all([work(), work(), work()]);
}

export async function pushSummary(db: Db, versionId: string) {
  // No embed: plan_push_status.athlete_id has no foreign key (migration 187), so `athletes!athlete_id(...)` cannot resolve and the
  // week answered 503 "migration pending". The names are read on their own; a failed read leaves them blank, never the summary.
  const rows = (check(await db.from('plan_push_status').select('athlete_id, state, error_code, error, attempts, retry_at, updated_at').eq('version_id', versionId)) as any[]) || [];
  const who = new Map<string, { name?: string; is_academy?: boolean }>();
  if (rows.length) {
    try {
      const { data } = await db.from('athletes').select('id, name, is_academy').in('id', rows.map((r) => r.athlete_id));
      for (const a of (data || []) as Array<{ id: string; name?: string; is_academy?: boolean }>) who.set(a.id, a);
    } catch { /* names stay blank */ }
  }
  const athletes = rows.map((r) => ({ athleteId: r.athlete_id, name: who.get(r.athlete_id)?.name ?? '', academy: !!who.get(r.athlete_id)?.is_academy, state: r.state, errorCode: reasonCode(r.state, r.error_code), attempts: r.attempts, retryAt: r.retry_at,
    ...(r.state === 'sent' || r.error_code === 'nothing_to_send' ? besideSent(r.error_code, r.error) : {}), ...(sentNoWorkout(r.state, r.error) ? { nothingNew: true as const } : {}) }));
  const count = (s: string) => athletes.filter((a) => a.state === s).length;
  // Of those counted as sent: whose send put no workout on the watch. Not there when there is nobody.
  const none = athletes.filter((a) => a.nothingNew).length;
  return { versionId, sent: count('sent'), failed: count('failed'), reconnect: count('reconnect'), backoff: count('backoff'), pending: count('pending'), ...(none ? { nothingNew: none } : {}), athletes };
}

/**
 * A change published without "update the watches" has no lines, and its summary was 0 / 0 / 0 over watches that hold the
 * week. `before`: how many runners hold an earlier version that is not this one for them, which one last, and when. Each
 * is compared from the last version sent to them, and counted only when their own pack's week is different (a mark is
 * no difference) and the week still goes to them. A version that was taken back ends the search. Not there when there is
 * nobody, when it could not be read or compared (a version another door recorded came after their last send: it may
 * hold pack 1's list alone), or when the week went to a watch by another door since: those doors leave no line here.
 */
export async function withSentBefore<S extends { athletes: Array<{ athleteId: string }> }>(db: Db, v: VersionRow, summary: S, stored?: VersionRow[]): Promise<S & { before?: { runners: number; version: number; at: string } }> {
  if (recordedFrom(v) || !v.published_at) return summary;
  try {
    const who: Who = v.athlete_id ?? null;
    const older = (stored ?? await storedVersions(db, v.week_start, who)).filter((x) => x.version < v.version && x.state !== 'draft' && x.state !== 'scheduled');
    const back = older.findIndex((x) => x.state === 'unpublished');
    // Newest first.
    const out = (back < 0 ? older : older.slice(0, back)).filter((x) => x.published_at);
    if (!out.length) return summary;
    const here = new Set(summary.athletes.map((a) => a.athleteId));
    const rows = (await fetchAllRows<{ athlete_id: string; version_id: string; state: string; error: string | null; updated_at: string }>((from, to) => db.from('plan_push_status')
      .select('athlete_id, version_id, state, error, updated_at').in('version_id', out.map((x) => x.id)).eq('state', 'sent').order('athlete_id').order('version_id').range(from, to)))
      .filter((r) => !here.has(r.athlete_id));
    if (!rows.length) return summary;
    if (v.plan_id) {
      const since = check(await db.from('workout_deliveries').select('id').eq('plan_id', v.plan_id).gte('created_at', v.published_at).limit(1)) as unknown[] | null;
      if (since?.length) return summary;
    }
    const recorded = out.findIndex((x) => recordedFrom(x));
    const changed = out.map((x, i) => (recorded >= 0 && i >= recorded ? null : diffPlans(x.body, v.body)));
    const place = new Map(out.map((x, i) => [x.id, i]));
    const behind: Array<{ i: number; at: string }> = [];
    for (const a of await athletesForPush(db, null, who)) {
      const sent = rows.filter((r) => r.athlete_id === a.id).sort((x, y) => place.get(x.version_id)! - place.get(y.version_id)!);
      // A send that had nothing for the watch: the week on it is from the one before, and up to date with this one.
      const held = sent.find((r) => !sentNoWorkout(r.state, r.error));
      if (!held) continue;
      const changes = changed[place.get(sent[0].version_id)!];
      if (!changes) return summary;
      const theirs = who ? changes.length > 0 : !!a.groupNo && affectedGroups(changes, 'affected').includes(a.groupNo);
      if (theirs) behind.push({ i: place.get(held.version_id)!, at: held.updated_at });
    }
    if (!behind.length) return summary;
    const last = Math.min(...behind.map((b) => b.i));
    const at = behind.filter((b) => b.i === last).map((b) => b.at).sort().at(-1)!;
    return { ...summary, before: { runners: behind.length, version: out[last].version, at } };
  } catch (e) {
    console.error('[plan-builder] what the watches had before was not read', v.id, (e as { code?: string })?.code ?? (e as Error)?.name);
    return summary;
  }
}

/** Of these, whose line was carried from an earlier version of the week after a try (carryRetries). Not read = all of them. */
async function triedBefore(db: Db, v: VersionRow, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  try {
    const older = (await versionsFor(db, v.week_start, v.athlete_id ?? null)).filter((x) => x.id !== v.id).map((x) => x.id);
    if (!older.length) return new Set();
    const rows = check(await db.from('plan_push_status').select('athlete_id, attempts').in('version_id', older).in('athlete_id', ids).eq('state', 'skipped').eq('error_code', 'stale_version')) as Array<Pick<PushRow, 'athlete_id' | 'attempts'>> | null;
    return new Set((rows ?? []).filter((r) => r.attempts > 0).map((r) => r.athlete_id));
  } catch { return new Set(ids); }
}

/**
 * `onlyLive`, `until`: see pushToAthletes. A coach's own "send again" goes without `onlyLive`, as before.
 * A version without `published_at` is sent to nobody.
 * `due`: the tick's own list. Only lines that are still due, and also lines still waiting are closed when the week no longer goes to that runner.
 */
export async function retryPush(db: Db, versionId: string, athleteIds: string[] | null, { due = false, ...opts }: { onlyLive?: boolean; until?: number; due?: boolean } = {}) {
  const v = await everyPack(db, check(await db.from('weekly_plan_versions').select('*').eq('id', versionId).single()) as VersionRow);
  // Taken and not finished: its lines are written, its plan may not be on the version yet. Sent now, the workouts would
  // be on the watches with no delivery on record, and nothing could replace or remove them. The clock finishes it.
  if (!v.published_at) return pushSummary(db, versionId);
  let targets = await athletesForPush(db, null, v.athlete_id ?? null);
  const rows = ((check(await db.from('plan_push_status').select('athlete_id, state, attempts, retry_at, error_code, error').eq('version_id', versionId)) as PushRow[]) || []);
  const open = rows.filter((r) => r.state !== 'sent' && r.state !== 'skipped').map((r) => r.athlete_id);
  // Read again here: between the tick's list and this line, another run may have sent it.
  const taken = new Set(due ? rows.filter((r) => !['backoff', 'pending'].includes(r.state) || (r.retry_at && Date.parse(r.retry_at) > Date.now())).map((r) => r.athlete_id) : []);
  const ids = (athleteIds ?? open).filter((id) => !taken.has(id));
  // A line waiting for someone the week no longer goes to is closed: it stayed due on every tick, or asked the coach to send again.
  const out = v.athlete_id && !due ? [] : [...new Set(due ? ids : [...open, ...ids])].filter((id) => !targets.some((a) => a.id === id));
  targets = targets.filter((a) => ids.includes(a.id));
  if (out.length) {
    await db.from('plan_push_status').update({ state: 'skipped', error_code: NOT_IN_PACE_GROUP, retry_at: null, updated_at: new Date().toISOString() })
      .eq('version_id', versionId).in('athlete_id', out).in('state', due ? ['backoff', 'pending'] : ['backoff', 'failed', 'reconnect']);
  }
  const down = new Set(rows.filter((r) => r.error_code === GARMIN_DOWN).map((r) => r.athlete_id));
  await pushToAthletes(db, v, targets, new Map(rows.map((r) => [r.athlete_id, r])), { ...opts, toOne: !due && athleteIds?.length === 1, down, half: await triedBefore(db, v, rows.filter((r) => r.attempts > 0 && ids.includes(r.athlete_id)).map((r) => r.athlete_id)) });
  return pushSummary(db, versionId);
}

export async function unpublish(db: Db, week: string, who: Who = null) {
  const vs = await versionsFor(db, week, who);
  const p = live(vs);
  if (!p) return false;
  // Only the status: rewriting the workouts from the version would drop what only the row has
  // (a web-planner week's three lists and boards).
  const own = who ? await traineeRowOf(db, week, who) : null;
  const row = who ? own?.id ?? null : await legacyRowOf(db, week, who);
  // What is taken back (takenBackIds): the week they have, also a day with no version. A row that is a draft already holds
  // a coach's edit that was not sent, and that is not it.
  const takenBackWeek = own && own.status !== 'draft' ? storedWeekVersion(own.parsed_workouts) : versionOut(p.body);
  if (row) {
    check(await db.from('weekly_plans').update({ status: 'draft' }).eq('id', row).select('id').single());
    revalidateWeeklyPlans();
  } else await inTurn(db, who, week, () => writeLegacyPlan(db, week, p.body, 'draft', who, p.created_by ?? null));
  // When: only a send recorded later gives the week back to its runners (lib/plans/given-plan.ts). Every live version,
  // not the newest alone: one that stayed live by mistake would keep the week theirs. Checked: the coach has to know.
  const takenBackAt = new Date().toISOString();
  for (const v of vs.filter((x) => x.state === 'published')) {
    check(await db.from('weekly_plan_versions').update({ state: 'unpublished', source: { ...v.source, takenBackAt, ...(who ? { takenBackWeek } : {}) } }).eq('id', v.id).select('id').single());
    await closeWaiting(db, v.id);
  }
  // A send that finished between the writes above wrote its status and did not see the take-back yet.
  if (row) check(await db.from('weekly_plans').update({ status: 'draft' }).eq('id', row).select('id').single());
  return true;
}

/** Adds to what the last take-back of a trainee's week keeps. Throws when it was not written. */
async function noteTakenBack(db: Db, week: string, who: string, note: Pick<NonNullable<VersionRow['source']>, 'takenBackWeek' | 'cleared'>) {
  for (const v of lastTakenBack(await versionsFor(db, week, who))) {
    check(await db.from('weekly_plan_versions').update({ source: { ...v.source, ...note } }).eq('id', v.id).eq('state', 'unpublished').select('id'));
  }
}

export function defaultOpts(o: Partial<PublishOpts> = {}): PublishOpts {
  return { notify: o.notify ?? true, push: o.push ?? true, overwriteWatch: o.overwriteWatch ?? DEFAULT_OVERWRITE_WATCH, message: o.message ?? null,
    scope: o.scope === 'everyone' || o.scope === 'affected' ? o.scope : CHANGE_NOTICE_SCOPE,
    ...(o.announce === 'now' || o.announce === 'hour' ? { announce: o.announce } : {}),
    ...(Number.isInteger(o.prepWeek) && o.prepWeek! >= 1 && o.prepWeek! <= 60 ? { prepWeek: o.prepWeek } : {}) };
}

/** A scheduled version whose time passed more than LATE_PUBLISH_HOURS ago: only a person publishes it now. */
export function isLatePublish(v: Pick<VersionRow, 'state' | 'publish_at'>, now = new Date()): boolean {
  const at = v.state === 'scheduled' ? Date.parse(v.publish_at ?? '') : NaN;
  return Number.isFinite(at) && now.getTime() - at > LATE_PUBLISH_HOURS * 3_600_000;
}

/**
 * cron/tick: publish every scheduled version whose time has come. Never throws. A late one
 * (isLatePublish) is left exactly as it is and handed to `onLate` on every run; the caller reports it once.
 * `until`: no runner is sent to from this time on; the next ticks go on with the list.
 */
export async function runScheduledPlanPublishes(db: Db, now = new Date(), onLate?: (v: VersionRow) => Promise<void>, until?: number): Promise<string[]> {
  // Group and trainee versions alike: each carries its own athlete_id into publishVersion,
  // which scopes the supersede and the weekly_plans write by it.
  await giveBackUnfinished(db, now);
  await (await import('./timed-approval')).askTimedWeeks(db, now.getTime());
  const { data, error } = await db.from('weekly_plan_versions').select('*').eq('state', 'scheduled').lte('publish_at', now.toISOString());
  const fired: string[] = [];
  // No early return: a tick with nothing due to publish must still run the expired retries below.
  for (const v of (error ? [] : (data as VersionRow[] | null) ?? [])) {
    if (isLatePublish(v, now)) {
      try { await onLate?.(v); } catch (e) { console.error('[plan-builder] late publish not reported', v.id, errorCode(e)); }
      continue;
    }
    // No time left: a run cut between 'published' and the lines leaves a week no tick finds again. The next one takes it.
    if (until !== undefined && Date.now() >= until) {
      fired.push('planPublishDeferred');
      // Several runs in a row had no time for it: said while it can still go out, not only when it is too late (onLate).
      if (now.getTime() - Date.parse(v.publish_at ?? '') >= PUBLISH_DEFERRED_WARN_MIN * 60_000) noteSwallowed('plan-builder.publishDeferred', new Error(`The timed week ${v.week_start} was put off: no time left in the run`));
      continue;
    }
    // The list was read before the weeks ahead of it were sent. Moved, cancelled, saved again or already
    // published since then: not this one. If the read fails it stays scheduled for the next tick.
    const q = db.from('weekly_plan_versions').select('id').eq('id', v.id).eq('state', 'scheduled').lte('publish_at', now.toISOString());
    const rev = v.source?.rev;
    const { data: still, error: stillErr } = await (rev ? q.eq('source->>rev', rev) : q.is('source->>rev', null)).maybeSingle();
    if (stillErr) console.error('[plan-builder] scheduled week not read again', v.id, stillErr.code ?? '');
    if (!still) continue;
    // A trainee's week, only while they are in the academy; item 145: and whoever timed it is still their coach (./timed-may.ts).
    const goes = await (await import('./timed-may')).timedStillGoes(db, v);
    if (goes === 'unread') { fired.push('planPublishDeferred'); continue; }
    if (goes === 'no' || goes === 'left') {
      const back = db.from('weekly_plan_versions').update({ state: 'draft', publish_at: null, source: { ...untimed(v.source), ...(v.publish_at ? { lostHour: v.publish_at, ...(goes === 'left' ? { left: { at: v.publish_at, ...(v.source?.timedBy ? { by: v.source.timedBy } : {}) } } : {}) } : {}) } }).eq('id', v.id).eq('state', 'scheduled')
        .eq('publish_at', v.publish_at); // timed anew since it was read: that hour stands
      const { error: notBack } = await (rev ? back.eq('source->>rev', rev) : back.is('source->>rev', null));
      if (notBack) console.error('[plan-builder] a timed week that may not go is not a draft again', v.id, notBack.code ?? '');
      fired.push('planPublishStopped');
      continue;
    }
    try {
      // Item 142 (switch send_approval_gate): the week and the watches go at the hour; its message only as the owner answered.
      const { publishAsAnswered } = await import('./timed-approval');
      if (!(await publishAsAnswered(db, v, now.getTime(), () => publishVersion(db, v, defaultOpts(v.publish_opts ?? {}), null, null, until)))) { fired.push('planPublishDeferred'); continue; }
      fired.push(`planPublish ${v.week_start}${v.athlete_id ? ` athlete ${v.athlete_id}` : ''} v${v.version}`);
    } catch (e) {
      console.error('[plan-builder] scheduled publish failed', v.id, errorCode(e));
      // Who changed the day is not known here. It is a draft by now, so no later run meets it.
      if (e instanceof WeekChanged) await (await stoppedTimed(db, v, null))?.();
    }
  }
  // Retries whose backoff expired.
  // And who is still waiting for their first send: the run that published ended before their turn.
  // And claims whose time ended with no answer: the server that took them stopped half way (claimPush).
  // In that order: a few retries don't stand behind a long list, and a send that cuts every run doesn't hold it up.
  const due = await Promise.all(['backoff', 'pending'].map((state) => db.from('plan_push_status').select('version_id, athlete_id, state, attempts, retry_at').eq('state', state).lte('retry_at', now.toISOString())));
  type DueLine = PushRow & { version_id: string };
  const lines = new Map(due.flatMap((d) => (d.data as DueLine[] | null) ?? []).map((r) => [`${r.version_id} ${r.athlete_id}`, r]));
  const turnOf = (r: DueLine) => (r.state === 'backoff' ? 0 : r.attempts === 0 ? 1 : 2);
  const groups = [0, 1, 2].flatMap((turn) => {
    const byVersion = new Map<string, string[]>();
    for (const r of lines.values()) if (turnOf(r) === turn) byVersion.set(r.version_id, [...(byVersion.get(r.version_id) ?? []), r.athlete_id]);
    return [...byVersion];
  });
  for (const [vid, ids] of groups) {
    if (until !== undefined && Date.now() >= until) { fired.push(`planPushWaiting ${ids.length}`); continue; }
    try {
      // Automatic retries only push the week's CURRENT published version (2026-11-22). A backoff
      // row can point at a version since superseded or unpublished; pushing that body would
      // replace the athlete's same-day workouts with a plan the coach withdrew. Such rows are
      // closed as skipped/stale_version so they stop retrying. Manual retryPush is unchanged.
      const { data: v, error: vErr } = await db.from('weekly_plan_versions').select('*').eq('id', vid).maybeSingle();
      // A failed lookup is not evidence of staleness: no push and no row update, so the
      // pending retry survives to the next tick. (versionsFor throws on its own errors,
      // which the catch below turns into the same "leave it alone".)
      if (vErr) { fired.push(`planPushRetryDeferred ${ids.length}`); continue; }
      const row = v as VersionRow | null;
      // Not published yet, or taken and not finished (no `published_at`): a try at it stopped after the lines were written.
      // They wait for the publish.
      if (row && (row.state === 'scheduled' || row.state === 'draft' || (row.state === 'published' && !row.published_at))) continue;
      const vs = row ? await versionsFor(db, row.week_start, row.athlete_id ?? null) : [];
      const current = live(vs);
      // Replaced by the same workouts with other marks, or by a week that went to watches: they wait for that one. Still on its way = the next run, for an
      // hour from when it was taken: a publish that was cut for good does not keep them due for ever.
      const marked = carriesOn(vs, vid);
      const taken = Math.max(...[marked?.source?.clockAt, marked?.source?.takenAt].map((t) => Date.parse(t ?? '') || 0))
        // Taken before this was kept: by when they were due.
        || Math.max(...ids.map((id) => Date.parse(lines.get(`${vid} ${id}`)?.retry_at ?? '') || 0));
      const fresh = taken > now.getTime() - 3_600_000;
      if (marked && (marked.published_at || fresh)) {
        fired.push(marked.published_at ? `planPushRetryCarried ${(await carryRetries(db, vid, marked.id)).length}` : `planPushRetryDeferred ${ids.length}`);
        continue;
      }
      if (!current || current.id !== vid) {
        await db.from('plan_push_status').update({ state: 'skipped', error_code: 'stale_version', retry_at: null, updated_at: new Date().toISOString() })
          .eq('version_id', vid).in('athlete_id', ids).in('state', ['backoff', 'pending']);
        fired.push(`planPushRetrySkippedStale ${ids.length}`);
        continue;
      }
      await retryPush(db, vid, ids, { onlyLive: true, until, due: true });
      fired.push(`planPushRetry ${ids.length}`);
    } catch (err) {
      // One version failing must not stop the others; but say so, in the log and in
      // the tick's `fired` list, instead of leaving it to retry silently forever.
      noteSwallowed('plan-builder.retryPushes', err);
      fired.push(`planPushRetryFailed ${vid}`);
    }
  }
  return fired;
}

// ── Academy writers (day-plan, copy-week, pace re-resolve) ──────────────────
//
// The academy's per-day and per-week tools write a trainee's week through here, so the
// builder stays the ONLY plan writer (owner decision 2026-11-22). Each write is recorded as
// a published version of that trainee's stream, so the builder's view of the week is the
// week the trainee actually has. The delivery-status updates after a Garmin push go through
// `setIndividualPlanStatus` for the same reason.

export interface IndividualWrite {
  athleteId: string;
  weekStart: string;
  /** Already normalized (`normalizeParsedWorkouts`). */
  parsed: ParsedWeeklyPlan;
  status: string;
  /** false: an existing row keeps its status (a re-price with nothing sent). */
  setStatusOnUpdate?: boolean;
  by?: string | null;
  /** Who is saving, for the workout library's switch only: unlike `by` it is not recorded as the plan's publisher. */
  enteredBy?: string | null;
  /** The trainee's row the caller already read (day-plan); else the newest row is looked up. */
  planId?: string | null;
  /**
   * The week `parsed` was built from. A day the caller left as it was there is written as it is by now: another save
   * may have come between the caller's read and this write. Absent = written whole.
   */
  from?: ParsedWorkout[];
  /**
   * 'stop': a day that both changed = nothing is written, and it comes back in `changed`; else the caller's day is written.
   * 'stopAny': the same for any day somebody changed (a re-price works on all of them).
   */
  ifChanged?: 'stop' | 'stopAny';
  /**
   * B-04. A week that was taken back is an empty one for this write: none of its days is kept, and the row becomes the
   * trainee's week again, with this write's status. `hadWeek`: whether the caller read a week of theirs, so one that was
   * taken back since loses its days here too. Absent (a re-price): it is written like any other and stays taken back.
   * A row that holds other workouts than those taken back is not one (takenBackIds): its days are kept.
   */
  takenBackIsEmpty?: { hadWeek: boolean };
  /**
   * A first week: any week they have by now stops it (`changed`), also one with the very same days. One that was taken back is none (needs
   * `takenBackIsEmpty`). This id of whoever writes it is kept on the row (lib/plans/first-by), so they know their own week when the answer was lost.
   */
  firstBy?: string;
}
export interface IndividualWritten {
  planId: string | null; error: string | null;
  /** The week as it was stored: `parsed`, with the days that were kept. */
  stored: ParsedWeeklyPlan;
  changed?: number[]; weekVersion?: string;
  /** With `error`: the save got no answer, so the week may be stored all the same. */
  unclear?: true;
}

export async function writeIndividualWeek(db: Db, w: IndividualWrite): Promise<IndividualWritten> {
  const not = (error: string, more: Partial<IndividualWritten> = {}): IndividualWritten => ({ planId: null, error, stored: w.parsed, ...more });
  if (!w.athleteId) return not('athleteId required'); // never the group row
  // Never between another save's check of this week and its write (week-guard.ts), and read again in there: what was
  // read before the wait may be the week that save has just replaced.
  const turn = await inWeekTurn(db, w.athleteId, w.weekStart, async () => {
    let row: Awaited<ReturnType<typeof traineeRowOf>> = null, back = false, staysBack = false;
    try {
      if (w.from || !w.planId || w.takenBackIsEmpty || w.firstBy) row = await traineeRowOf(db, w.weekStart, w.athleteId);
      const isBack = async () => row?.status === 'draft' && (await takenBackIds(db, [{ ...row, week_start_date: w.weekStart, athlete_id: w.athleteId }])).size > 0;
      if (w.takenBackIsEmpty) back = await isBack();
      // A re-price: the withdrawn week in new paces is still the withdrawn week. Not known: it counts as a coach's.
      else if (w.setStatusOnUpdate === false) staysBack = await isBack().catch(() => false);
    }
    catch (e) { return { stop: not((e as Error)?.message ?? 'read failed') }; }
    const existing = w.planId ?? row?.id ?? null;
    let parsed = w.parsed;
    if (w.firstBy && row && !back) return { stop: not('week_changed', { changed: asWritten(row).map((x) => x.dayOfWeek), weekVersion: storedWeekVersion(row.parsed_workouts) }) };
    // First: a mark that is kept is no change of the week.
    if (row && row.id === existing && !back) parsed = carryMark(row.parsed_workouts, parsed);
    if (w.from && row && row.id === existing && !(back && !w.takenBackIsEmpty?.hadWeek)) {
      const now = back ? [] : asWritten(row);
      const { kept, changed } = joinDraft(storedWeekVersion(normalizeParsedWorkouts({ workouts: w.from })), now, parsed.workouts);
      const stop = w.ifChanged === 'stopAny' ? [...kept, ...changed].sort() : w.ifChanged === 'stop' ? changed : [];
      if (stop.length) return { stop: not('week_changed', { changed: stop, weekVersion: back ? '' : storedWeekVersion(row.parsed_workouts) }) };
      if (kept.length) parsed = normalizeParsedWorkouts({ ...parsed, workouts: withDays(parsed.workouts, now, kept) });
    }
    let note: string | null = null;
    if (w.firstBy) {
      const was = existing ? await db.from('weekly_plans').select('original_input').eq('id', existing).single() : { data: { original_input: '[built in-app]' }, error: null };
      if (was.error) return { stop: not('read failed') };
      note = withFirstBy((was.data as { original_input: string | null }).original_input, w.firstBy);
    }
    // Before its days go: a draft begun on them must know why they are gone (draftOnWeekNow). Not written = nothing is saved.
    if (back && row) {
      try { await noteTakenBack(db, w.weekStart, w.athleteId, { cleared: { week: storedWeekVersion(row.parsed_workouts), at: new Date().toISOString() } }); }
      catch (e) { return { stop: not((e as Error)?.message ?? 'save failed') }; }
    }
    const saved = existing
      ? await db.from('weekly_plans').update({ parsed_workouts: parsed, ...(w.setStatusOnUpdate === false && !back ? {} : { status: w.status }), ...(note ? { original_input: note } : {}) }).eq('athlete_id', w.athleteId).eq('id', existing).select('id').single()
      : await db.from('weekly_plans').insert({
        coach_id: COACH_ID, week_start_date: w.weekStart, original_input: note ?? '[built in-app]',
        parsed_workouts: parsed, status: w.status, athlete_id: w.athleteId,
      }).select('id').single();
    if (staysBack && !saved.error) {
      await noteTakenBack(db, w.weekStart, w.athleteId, { takenBackWeek: storedWeekVersion(parsed) })
        .catch((e) => console.error('[plan-builder] a re-priced week that was taken back is not marked', (e as { code?: string })?.code ?? (e as Error)?.name));
    }
    return { saved, existing, parsed, back };
  });
  if (turn.stop) return turn.stop;
  const { saved, existing, parsed, back } = turn;
  if (saved.error || !saved.data) return not(saved.error?.message ?? 'save failed', writeUnanswered(saved.error) ? { unclear: true } : {});
  const planId = String((saved.data as { id: unknown }).id);
  // T122 (flag workout_library): the trainee's workouts into the library. Best effort, never throws.
  await saveWorkoutsToLibrary(db, { planId, parsed, by: w.by ?? w.enteredBy ?? null, personal: true });
  // A re-price that kept the row's status (setStatusOnUpdate:false, nothing sent) is not a
  // publish: recording one would supersede the live version and cancel a SCHEDULED trainee
  // publish back to draft (QA 23.11 #5). The row is updated; the version stream is left alone.
  if (existing && w.setStatusOnUpdate === false && !back) return { planId, error: null, stored: parsed };
  if (SENT_STATUSES.has(w.status)) matchAtPublish(db, w);
  await recordIndividualVersion(db, w.athleteId, w.weekStart, parsed, planId, w.by ?? null, w.by ?? w.enteredBy ?? null);
  return { planId, error: null, stored: parsed };
}

/**
 * A write made outside the builder, recorded as the published version of its stream
 * (`who` null = the group week, a uuid = that trainee's week). A builder draft in progress
 * is left as a draft (it is newer intent); a previous published version is superseded; a
 * SCHEDULED version has its schedule cancelled (kept as the draft) so it cannot publish
 * later and silently wipe this write; `keepSchedule` leaves it (a send of the row as it is
 * writes no workouts the schedule could wipe). `startedAt`: when that send began. A concurrent version insert (23505) re-reads and
 * retries once. Best effort before migration 198: a missing column skips the record, never
 * the write — and a trainee record never touches the group stream.
 */
/** JSON with object keys sorted at every level: jsonb does not keep key order, so a plain
 *  JSON.stringify of a stored body and an identical incoming one can differ. */
export function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x));
}

/** Answers whether a timed version was cancelled by it. */
async function recordPublishedVersion(db: Db, who: Who, week: string, body: ParsedWeeklyPlan, planId: string, by: string | null, kind: string, keepSchedule = false, startedAt?: string, quiet = false, savedBy = by): Promise<boolean> {
  let cancelled = false;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const vs = await versionsFor(db, week, who);
      const since = (at: string | null | undefined) => !!startedAt && Date.parse(at ?? '') > Date.parse(startedAt);
      // The week was taken back after this send began: it stays so.
      if (vs.some((v) => v.state === 'unpublished' && since(v.source?.takenBackAt))) return false;
      const prev = live(vs);
      const pending = draftOf(vs);
      const scheduled = pending?.state === 'scheduled';
      // A publish the coach scheduled keeps its meaning too: with no live version before it, it is the
      // week's FIRST publish (everyone is told, the watches get it), so this send is recorded as one
      // already replaced instead of becoming the live one.
      const past = keepSchedule && scheduled && !prev;
      const before = past ? vs.find((v) => v.state === 'superseded' || v.state === 'unpublished') : null;
      const same = prev ?? (before?.state === 'superseded' ? before : null);
      // A status-only save (same workouts) is not a new version. The week deleted and written again
      // with the same workouts is the same version, of the new row.
      // A send of the row as it is: the row holds the builder's body normalized, so only the sessions are compared.
      const sessions = (b: ParsedWeeklyPlan) => normalizeParsedWorkouts(b)?.workouts ?? [];
      if (same && (stableJson(same.body) === stableJson(body) || (keepSchedule && sameWeek(sessions(same.body), sessions(body))))) {
        const more = { ...(same.plan_id !== planId ? { plan_id: planId } : {}), ...(quiet && !same.publish_opts ? { source: { ...same.source, quiet } } : {}) };
        if (Object.keys(more).length) check(await db.from('weekly_plan_versions').update(more).eq('id', same.id).select('id').maybeSingle());
        return false;
      }
      // Published after this send began, or being published right now (taken, no date yet): that week is the newer one.
      if (startedAt && prev && (!prev.published_at || since(prev.published_at))) return false;
      const now = startedAt ?? new Date().toISOString();
      const ins = await db.from('weekly_plan_versions').insert({
        week_start: week, ...(who ? { athlete_id: who } : {}), version: (vs[0]?.version ?? 0) + 1, body, state: past ? 'superseded' : 'published',
        plan_id: planId, published_at: now, published_by: by, created_by: by, source: { kind, ...(quiet ? { quiet } : {}) },
      }).select('id').single();
      if (ins.error) {
        if (attempt === 0 && (ins.error.code === '23505' || /duplicate key/.test(ins.error.message || ''))) continue;
        throw new Error(ins.error.message);
      }
      if (prev) {
        const { data: replaced, error } = await db.from('weekly_plan_versions').update({ state: 'superseded' }).eq('id', prev.id).eq('state', 'published').select('id');
        // Taken back or replaced since it was read: this older send is not the live week either.
        if (startedAt && !error && !replaced?.length) await db.from('weekly_plan_versions').update({ state: 'superseded' }).eq('id', (ins.data as { id: string }).id);
      }
      // `prev` was only being published: the week that was out before it is replaced too.
      const under = !who && prev && isTaken(prev) && !prev.source?.clockAt ? live(vs.filter((v) => !isTaken(v))) : null;
      if (under) await db.from('weekly_plan_versions').update({ state: 'superseded' }).eq('id', under.id).eq('state', 'published');
      if (pending && scheduled && !keepSchedule) {
        const { data: stopped } = await db.from('weekly_plan_versions').update({ state: 'draft', publish_at: null }).eq('id', pending.id).eq('state', 'scheduled').select('id');
        cancelled = !!stopped?.length;
        if (cancelled) await (await stoppedTimed(db, pending, savedBy))?.();
      }
      return cancelled;
    }
  } catch (e) {
    if (!(e instanceof MigrationPending)) console.error('[plan-builder] version record failed', kind, who, week, errorCode(e));
  }
  return cancelled;
}
const recordIndividualVersion = (db: Db, who: string, week: string, body: ParsedWeeklyPlan, planId: string, by: string | null, savedBy: string | null) =>
  recordPublishedVersion(db, who, week, body, planId, by, 'academy', false, undefined, false, savedBy);

/** weekly_plans statuses that mean "the athletes have this plan" (a draft is not recorded). */
const SENT_STATUSES = new Set(['published', 'pushed', 'partial']);

/**
 * Option C (owner decision 2026-11-22): the PWA's plan routes (`/api/plans` POST/PUT,
 * `plans/import-program`, `plans/reimport`) keep writing weekly_plans as before, and each
 * sent write is ALSO recorded as a builder version — so the builder's history is complete
 * and a builder publish diffs against what athletes actually have. Never throws: the
 * route's own write already succeeded and is the plan athletes follow.
 * Answers true when the week was timed for a later hour and this write cancelled that: whoever saves is told.
 */
export async function recordLegacyPlanWrite(db: Db, w: { weekStart: string; athleteId?: string | null; parsed: any; status: string | null | undefined; planId: string; by?: string | null; kind: string; keepSchedule?: boolean; startedAt?: string; /** The sender asked to tell nobody (./week-told). */ quiet?: boolean }): Promise<boolean> {
  try {
    if (!w.status || !SENT_STATUSES.has(w.status)) return false;
    matchAtPublish(db, w);
    // The builder's body is one { workouts } with every pack's pace on its steps. Packs one list
    // can't hold are recorded as pack 1's, for the history only: the builder refuses to save over them.
    const one = unifyPacks(w.parsed);
    const body = one === 'differ' ? legacyBody(w.parsed) : one;
    if (!body || !Array.isArray(body.workouts)) return false;
    return await recordPublishedVersion(db, w.athleteId || null, String(w.weekStart).slice(0, 10), body, w.planId, w.by ?? null, w.kind, w.keepSchedule, w.startedAt, w.quiet);
  } catch (e) { console.error('[plan-builder] legacy record failed', errorCode(e)); return false; }
}

/** Delivery status of a trainee's weekly_plans row after a push (`pushed` / `partial` / …). */
export async function setIndividualPlanStatus(db: Db, planId: string, status: string) {
  // planId only ever comes from writeIndividualWeek, which writes trainee rows only.
  // Only while the week is up: a send that finishes after the coach took the week back does not put it up again.
  // PLAN_STATUSES, not SENT_STATUSES: 'published' is no value of the column's enum, and Postgres refuses the whole update.
  const { error } = await db.from('weekly_plans').update({ status }).eq('id', planId).in('status', [...PLAN_STATUSES]);
  if (error) console.error('[plan-builder] the status of a sent week was not written', errorCode(error));
}

/**
 * Did this message tell them? With a device, when one took it: over quiet hours none does, and `plan_ready` may be held to
 * the morning. With no device it is in their inbox. No clear answer = told: it may have arrived.
 */
function heardIt(r: PromiseSettledResult<NotifyResult> | undefined): boolean {
  if (!r) return true;
  if (r.status === 'rejected' || r.value.lost) return false;
  return !(r.value.subscriptions > 0 && r.value.delivered === 0 && !r.value.unsure);
}

/** Of these, who asked to be told when a plan is up (opt-in `plan_ready`). `told`: heard of it already, unless they closed the plan messages. */
async function askedForPlanReady(db: Db, ids: string[], told?: Set<string>): Promise<string[]> {
  return (await whoAsked(db, ids, told)).map((a) => a.id);
}
async function whoAsked(db: Db, ids: string[], told?: Set<string>) {
  if (!ids.length) return [];
  const { data, error } = await db.from('athletes').select('id, notification_prefs').in('id', ids);
  if (error) return [];
  return ((data || []) as Array<{ id: string; notification_prefs: Record<string, boolean> | null }>)
    .filter((a) => a.notification_prefs?.plan_ready === true && !(told?.has(a.id) && !isPushCategoryMuted('program', a.notification_prefs)));
}

/** Members who opted in to `plan_ready` get one push when a week's plan first goes live. `told`: who has just been told of it.
 *  `inInbox`: who has the coach's message in the inbox and on no phone. With `plan_ready_one_message` on, theirs goes to the phone alone (after quiet
 *  hours, when it waits for them): the inbox has the news once. Whoever closed the plan messages does not see that one, and gets a whole one. */
export async function notifyPlanReady(db: Db, week: string, ids: string[], told?: Set<string>, inInbox?: Set<string>) {
  const want = await whoAsked(db, ids, told);
  const has = (a: (typeof want)[number]) => !!inInbox?.has(a.id) && !isPushCategoryMuted('program', a.notification_prefs);
  const once = want.some(has) && await clubSwitchOn('plan_ready_one_message', db);
  await notifyAthletes(want.map((a): NotifyAthleteOptions => ({
    athleteId: a.id, ...(once && has(a) ? { pushOnly: true as const } : {}), kind: 'plan_ready', category: 'plan_ready', url: planOutUrl(week),
    copy: (locale) => planReadyCopy(locale, { week }),
  })));
  return want.length;
}
