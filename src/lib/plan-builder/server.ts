import { createServerClient } from '@/lib/supabase/server';
import { saveWorkoutsToLibrary } from '@/lib/workouts/library';
import { parseWorkoutPlan, EmptyParseError, ParseTimeoutError } from '@/lib/ai/parser';
import type { ParsedWeeklyPlan } from '@/lib/ai/types';
import { normalizeParsedWorkouts, normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { NOT_IN_PACE_GROUP, clubPaceGroupOf, type PaceGroupKey, type PaceGroupSource } from '@/lib/plans/pace-group';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { PacksDiffer, sameWeek, unifyPacks } from './from-packs';
import { revalidateWeeklyPlans } from '@/lib/plans/cache';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { isManualPlan } from '@/lib/plans/scope-server';
import { pushWeekToAthlete, type PushResult } from '@/lib/garmin/push-week';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import { notifyAthlete, notifyAthletes, type NotifyAthleteOptions } from '@/lib/push';
import { recipientsForKind } from '@/lib/notifications/routing';
import { planChangedStaffCopy, planLockReleaseCopy, planParsedCopy, planParseFailedCopy, planPublishedCopy, planReadyCopy } from '@/lib/notifications/catalog';
import { COACH_ID } from '@/lib/constants';
import { resolveGroup, addDaysToDateStr, israelToday } from '@/lib/utils';
import { annotatePlan, stripAnnotations } from './provenance';
import { affectedGroups, changeMessage, diffPlans, type GroupNo } from './diff';
import { DraftChanged, bodyRev, draftVersionOf } from './draft-version';
import { lockView, mayTakeLock, type LockRow } from './lock';
import { SEND_LOCK_TTL_SEC } from '@/lib/watch/send-lock';
import { classifyPushError, nextRetryAt } from './push-status';
import { CHANGE_NOTICE_SCOPE, LATE_PUBLISH_HOURS, COPY_LAST_WEEK_PACE_SHIFT_SEC, DEFAULT_OVERWRITE_WATCH, PUSH_READ_TRIES } from './constants';
import { shiftPaces } from './schedule';
import { noteSwallowed, swallow } from '@/lib/errors/swallowed';

/**
 * Where a plan push opens. Both must be push targets (lib/notifications/push-targets.ts):
 * the old `/today` and `/coach/plan` were known to neither client, so a tap 404'd on
 * the web and fell to the home screen in the app.
 */
export const PLAN_RUNNER_URL = '/dashboard';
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
  source?: { rev?: string; kind?: string; /** When the coach took the week back. */ takenBackAt?: string } | null;
  /** Who wrote the draft: the person behind a scheduled publish, which nobody is signed in for. */
  created_by?: string | null;
}
export interface PublishOpts { notify: boolean; push: boolean; overwriteWatch: boolean; message?: string | null; scope?: 'affected' | 'everyone' }

// ── Parse jobs ──────────────────────────────────────────────────────────────

export interface ParseInput { text?: string; imageBase64?: string; imageMediaType?: string }

export async function createParseJob(db: Db, weekStart: string, input: ParseInput, by: string | null) {
  const kind = input.imageBase64 ? (input.imageMediaType === 'application/pdf' ? 'pdf' : 'image') : 'text';
  return check(await db.from('plan_parse_jobs')
    .insert({ week_start: weekStart, input_kind: kind, created_by: by, status: 'queued', stage: 'upload' })
    .select('id').single()) as { id: string };
}

/** Runs after the reply (next/server `after`). The coach's phone only polls. `week` = whose builder the push opens. */
export async function runParseJob(db: Db, id: string, input: ParseInput, notifyId: string | null, week?: string) {
  const url = `${PLAN_STAFF_URL}?job=${id}${week ? `&week=${week}` : ''}`;
  const cancelled = async () => (check(await db.from('plan_parse_jobs').select('status').eq('id', id).single()) as any)?.status === 'cancelled';
  await db.from('plan_parse_jobs').update({ status: 'running', stage: 'reading', started_at: new Date().toISOString() }).eq('id', id);
  try {
    const plan = await parseWorkoutPlan(input);
    if (await cancelled()) return;
    await db.from('plan_parse_jobs').update({ stage: 'checking' }).eq('id', id);
    const result = annotatePlan(normalizeWorkoutParts(plan));
    await db.from('plan_parse_jobs').update({ status: 'done', stage: 'done', result, finished_at: new Date().toISOString() }).eq('id', id);
    if (notifyId) {
      await notifyAthlete({
        athleteId: notifyId, kind: 'plan_parse_done', category: 'management', url,
        copy: (locale) => planParsedCopy(locale, { flagCount: result.flagCount }),
      }).catch(swallow('plan-builder.parseDoneNotify'));
    }
  } catch (err: any) {
    if (await cancelled().catch(() => false)) return;
    const code = err instanceof EmptyParseError ? 'empty_parse'
      : err instanceof ParseTimeoutError ? 'parse_timeout'
      : /credit balance/i.test(err?.message || '') ? 'insufficient_credits'
      : err?.status === 429 || err?.status === 529 ? 'rate_limited' : 'parse_failed';
    await db.from('plan_parse_jobs').update({ status: 'failed', error_code: code, error: String(err?.message || err).slice(0, 500), finished_at: new Date().toISOString() }).eq('id', id);
    // The screen says it can be closed until the reading is ready: a reading that failed is told too.
    if (notifyId) {
      await notifyAthlete({
        athleteId: notifyId, kind: 'plan_parse_failed', category: 'management', url,
        copy: (locale) => planParseFailedCopy(locale),
      }).catch(swallow('plan-builder.parseFailedNotify'));
    }
  }
}

export function jobView(row: any, now = Date.now()) {
  const start = Date.parse(row.started_at || row.created_at);
  const end = row.finished_at ? Date.parse(row.finished_at) : now;
  return {
    id: row.id, status: row.status, stage: row.stage, inputKind: row.input_kind,
    elapsedSec: Math.max(0, Math.round((end - start) / 1000)),
    result: row.status === 'done' ? row.result : null,
    error: row.status === 'failed' ? { code: row.error_code, message: row.error } : null,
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
/** The rows as stored. */
async function storedVersions(db: Db, week: string, who: Who): Promise<VersionRow[]> {
  return (await scoped<VersionRow[]>(who, (sc) => {
    const q = db.from('weekly_plan_versions').select('*').eq('week_start', week);
    return (sc ? scopeTo(q as any, who) : q).order('version', { ascending: false });
  })) || [];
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

/** The group week's live body, for a trainee week with no version of its own (`fromClub`). */
async function groupSeed(db: Db, week: string): Promise<ParsedWeeklyPlan | null> {
  // One trainee follows one pace: a recorded web-planner week seeds them with pack 1's, as before.
  const vs = await storedVersions(db, week, null);
  const v = live(vs) || draftOf(vs);
  if (v) return recordedFrom(v) ? splitIntoGroups(v.body).group1 : v.body;
  const { data } = await db.from('weekly_plans').select('parsed_workouts').eq('week_start_date', week).is('athlete_id', null).eq('status', 'pushed').maybeSingle();
  return legacyBody(data?.parsed_workouts);
}
/** A stored week as the builder's one list: the club's with every pack's pace, a trainee's seed with pack 1's. */
function clubBody(pw: unknown): ParsedWeeklyPlan | null {
  const one = unifyPacks(pw);
  if (one === 'differ') throw new PacksDiffer();
  return one;
}
function legacyBody(pw: any): ParsedWeeklyPlan | null {
  return pw?.workouts ? pw : pw?.group1 ? pw.group1 : null;
}

export async function weekState(db: Db, week: string, me: string, who: Who = null) {
  const [vs, lock] = await Promise.all([versionsFor(db, week, who), readLock(db, week, who)]);
  const published = live(vs);
  let draft = draftOf(vs);
  // A trainee week nobody has built yet: the club's week as the seed (matches week-board).
  // The seed is not a stored version (id null, version 0) — the first PUT stores it.
  let fromClub = false;
  if (who && !vs.length) {
    const seed = await groupSeed(db, week);
    if (seed) {
      fromClub = true;
      draft = { id: null as any, week_start: week, plan_id: null, version: 0, body: seed, state: 'draft', publish_at: null, publish_opts: null, published_at: null, athlete_id: who };
    }
  }
  const changes = published && draft ? diffPlans(published.body, draft.body) : [];
  const push = published ? await pushSummary(db, published.id) : null;
  const prev = addDaysToDateStr(week, -7);
  const lastWeek = (await versionsFor(db, prev, who)).some((v) => v.state === 'published')
    || (!!who && (await versionsFor(db, prev, null)).some((v) => v.state === 'published'));
  return {
    week, published, draft: draft && isLatePublish(draft) ? { ...draft, late: true } : draft, audience: await audience(db, who),
    diff: { changes, groups: affectedGroups(changes), message: changeMessage(changes) },
    lock: lockView(lock, me), push, lastWeek,
    ...(who ? { athleteId: who, fromClub } : {}),
  };
}

export async function saveDraft(db: Db, week: string, body: ParsedWeeklyPlan, by: string, who: Who = null) {
  if (!who) await assertOneWeek(db, week);
  const vs = await versionsFor(db, week, who);
  const clean = stripAnnotations(body as any);
  const draft = draftOf(vs);
  if (draft) {
    // Only while it is still a draft: a save that lands just after a publish took this row must
    // not turn the published version back into a draft. It becomes the next version, below.
    const saved = check(await db.from('weekly_plan_versions').update({ body: clean, state: 'draft', publish_at: null, source: { ...draft.source, rev: bodyRev(clean) } })
      .eq('id', draft.id).in('state', ['draft', 'scheduled']).select('*').maybeSingle()) as VersionRow | null;
    if (saved) return saved;
  }
  return check(await db.from('weekly_plan_versions')
    .insert({ week_start: week, version: (vs[0]?.version ?? 0) + 1, body: clean, state: 'draft', source: { rev: bodyRev(clean) }, created_by: by, plan_id: live(vs)?.plan_id ?? null, ...(who ? { athlete_id: who } : {}) })
    .select('*').single()) as VersionRow;
}

/**
 * Last week's published plan as this week's draft. A trainee: their own previous week
 * (builder version, else their legacy weekly_plans row), falling back to the GROUP's
 * previous week — today's copy-week semantics.
 */
export async function copyLastWeek(db: Db, week: string, by: string, who: Who = null) {
  const prevWeek = addDaysToDateStr(week, -7);
  let body = live(await versionsFor(db, prevWeek, who))?.body as ParsedWeeklyPlan | undefined;
  if (!body && who) {
    const { data } = await db.from('weekly_plans').select('parsed_workouts, created_at').eq('week_start_date', prevWeek).eq('athlete_id', who).order('created_at', { ascending: false }).limit(1);
    body = legacyBody((data as any[])?.[0]?.parsed_workouts) ?? undefined;
  }
  if (!body && who) {
    const club = live(await storedVersions(db, prevWeek, null));
    if (club) body = recordedFrom(club) ? splitIntoGroups(club.body).group1 : club.body;
  }
  if (!who) await assertOneWeek(db, prevWeek);
  if (!body) {
    // Fallback to the legacy table: a week published before the builder existed.
    const { data } = await db.from('weekly_plans').select('parsed_workouts').eq('week_start_date', prevWeek).is('athlete_id', null).eq('status', 'pushed').maybeSingle();
    body = (who ? legacyBody : clubBody)(data?.parsed_workouts) ?? undefined;
  }
  if (!body) return null;
  return saveDraft(db, week, shiftPaces(body, COPY_LAST_WEEK_PACE_SHIFT_SEC), by, who);
}

/**
 * Who a publish reaches: the sentence above the publish button. Counts only — never the credential.
 * The club week's counts are of the runners it goes to (clubPackOf), the same filter as the send.
 */
export async function audience(db: Db, who: Who = null) {
  let q = db.from('athletes').select('garmin_auth:has_garmin, is_academy, group_id');
  q = who ? q.eq('id', who) : q.eq('status', 'active');
  const [{ data }, packOf] = await Promise.all([q, who ? null : clubPackOf(db)]);
  const rows = ((data as any[]) || []).filter((r) => !packOf || packOf(r.group_id) !== null);
  return { runners: rows.length, garmin: rows.filter((r) => !!r.garmin_auth).length, academy: rows.filter((r) => r.is_academy).length };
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

async function athletesForPush(db: Db, groups: GroupNo[] | null, who: Who = null) {
  let q = db.from('athletes').select('id, name, garmin_auth, is_academy, group_id, groups!group_id(name, pace_profile)');
  // A trainee week reaches that trainee only — and only while active: a removed trainee is
  // neither pushed nor notified.
  q = who ? q.eq('id', who).eq('status', 'active') : q.eq('status', 'active');
  const rows = (check(await q) as any[]) || [];
  if (who) return rows;
  const packOf = await clubPackOf(db);
  return rows
    .map((a) => ({ ...a, pack: packOf(a.group_id), groupNo: (resolveGroup(a.groups?.name).index + 1) as GroupNo | 0 }))
    .filter((a) => a.pack !== null)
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
  const rows = check(await db.from('weekly_plans').select('id, created_at, parsed_workouts').eq('coach_id', COACH_ID).eq('athlete_id', who).eq('week_start_date', week).order('created_at', { ascending: false })) as any[];
  return rows?.find((r) => !isManualPlan(r))?.id ?? null;
}

async function writeLegacyPlan(db: Db, week: string, body: ParsedWeeklyPlan, status: string, who: Who, by: string | null) {
  if (!who) await assertOneWeek(db, week);
  const row: { coach_id: string; week_start_date: string; parsed_workouts: any; status: string; athlete_id?: string; original_input?: string } =
    { coach_id: COACH_ID, week_start_date: week, parsed_workouts: normalizeParsedWorkouts(body), status };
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

/** `draftVersion` (optional): publish only that save of the draft, else DraftChanged and nothing goes out. */
export async function publishVersion(db: Db, draft: VersionRow, opts: PublishOpts, by: string | null, draftVersion?: string | null) {
  const v = draftVersion == null ? draft : await claimDraft(db, draft, draftVersion, { state: 'published' });
  const who: Who = v.athlete_id ?? null;
  const read = async () => {
    const prev = live((await versionsFor(db, v.week_start, who)).filter((x) => x.id !== v.id));
    return { prev, changes: prev ? diffPlans(prev.body, v.body) : null };
  };
  // Taken but not published: it goes back to being the draft it was.
  const release = async (e: unknown): Promise<never> => {
    if (draftVersion != null) await db.from('weekly_plan_versions').update({ state: draft.state }).eq('id', v.id).eq('state', 'published');
    throw e;
  };
  const { prev, changes } = await read().catch(release);
  const scope = who ? null : changes ? affectedGroups(changes, opts.scope ?? CHANGE_NOTICE_SCOPE) : null; // null = first publish, everyone

  // Who it goes to, read once and before anything is written: without the groups there is no saying who
  // that is. Read again after the write, a failure left a week published and sent to nobody.
  const targets = await athletesForPush(db, scope, who).catch(release);

  // 'pushed', not 'published': weekly_plans.status is the enum draft|pushed|partial, and
  // 'published' failed the write outright in Postgres (R16, lib/plans/plan-status.ts).
  const planId = await writeLegacyPlan(db, v.week_start, v.body, 'pushed', who, by ?? v.created_by ?? null).catch(release);
  if (prev && prev.id !== v.id) await db.from('weekly_plan_versions').update({ state: 'superseded' }).eq('id', prev.id);
  await db.from('weekly_plan_versions').update({
    state: 'published', plan_id: planId, published_at: new Date().toISOString(), published_by: by, publish_opts: opts,
  }).eq('id', v.id);

  if (opts.notify) {
    // The coach's message and the change list are sent as written (changeMessage is Hebrew,
    // docs/notifications-copy.md); only the default line and the titles follow the reader.
    const own = opts.message || (changes ? changeMessage(changes) : null);
    await notifyAthletes(targets.map((a): NotifyAthleteOptions => ({
      athleteId: a.id, kind: changes ? 'plan_changed' : 'plan_published', category: 'program', url: PLAN_RUNNER_URL,
      copy: (locale) => planPublishedCopy(locale, { changed: !!changes, body: own }),
    })));
    // The staff copy is about the club's week; a trainee's own week is their coach's business.
    if (changes && !who) {
      const staff = (await recipientsForKind('plan_changed', db)) ?? [];
      await notifyAthletes(staff.filter((id) => id !== by).map((id): NotifyAthleteOptions => ({
        athleteId: id, kind: 'plan_changed', category: 'management', url: PLAN_STAFF_URL, copy: (locale) => planChangedStaffCopy(locale, { body: own }),
      })));
    }
  }
  // "Notify me when the plan is published" (opt-in category plan_ready): every first publish of a week,
  // whether or not the coach ticked notify. Category prefs and quiet hours apply in notifyAthlete's send path.
  if (!changes) await notifyPlanReady(db, v.week_start, targets.map((a) => a.id));
  // DEFAULT_OVERWRITE_WATCH: a change reaches watches only when the coach asks for it.
  const push = opts.push && (!prev || opts.overwriteWatch);
  if (push) await pushToAthletes(db, { ...v, plan_id: planId }, targets);
  return { planId, scope, notified: opts.notify ? targets.length : 0, pushed: push ? targets.length : 0 };
}

interface PushRow { athlete_id: string; state: string; attempts: number; retry_at: string | null }

/**
 * Take this runner's send of this version, or null when somebody else has it: the row is written
 * 'pending' only if it is still as it was read, and `retry_at` says when a claim nobody finished
 * stops counting (then the tick sends it). `seen`: how many attempts the caller's list was built
 * on; one more since then means another list has already sent it.
 */
async function claimPush(db: Db, versionId: string, athleteId: string, seen?: number): Promise<number | null> {
  const prior = check(await db.from('plan_push_status').select('attempts, state, retry_at').eq('athlete_id', athleteId).eq('version_id', versionId).maybeSingle()) as Omit<PushRow, 'athlete_id'> | null;
  const now = Date.now();
  const attempts = (prior?.attempts ?? 0) + 1;
  const claim = { state: 'pending', error_code: null, error: null, attempts, retry_at: new Date(now + SEND_LOCK_TTL_SEC * 1000).toISOString(), updated_at: new Date(now).toISOString() };
  if (!prior) {
    const { error } = await db.from('plan_push_status').insert({ athlete_id: athleteId, version_id: versionId, ...claim });
    if (error && error.code !== '23505') throw new Error(error.message);
    return error ? null : attempts;
  }
  if (prior.state === 'pending' && prior.retry_at && Date.parse(prior.retry_at) > now) return null;
  if (seen !== undefined && prior.attempts !== seen) return null;
  const mine = check(await db.from('plan_push_status').update(claim).eq('athlete_id', athleteId).eq('version_id', versionId).eq('attempts', prior.attempts).select('attempts').maybeSingle());
  return mine ? attempts : null;
}

/**
 * `seen`: per runner, the attempts a retry's list was built on (0 = no line yet).
 * `onlyLive`: the tick's own retry. A week published while the list runs stops it for whoever is left: the old week
 * would land on top of the new one. A send already under way holds the runner's days (lib/watch/send-lock.ts), so the
 * new week's send is refused meanwhile and tried again after it.
 */
export async function pushToAthletes(db: Db, v: VersionRow, athletes: any[], seen?: Map<string, number>, opts: { onlyLive?: boolean } = {}) {
  const { paceAlerts } = await loadAcademySettings();
  const workouts = normalizeWorkoutParts(v.body).workouts;
  // The club week: each runner their own pack's paces, all three in the step's text, as every other
  // sender of it (lib/plans/watch-paces). A trainee's week is one person's and goes as written.
  const packs = v.athlete_id ? null : splitIntoGroups({ workouts });
  const weekOf = (a: { pack?: PaceGroupKey | null }) => (packs ? withGroupPaces(packs[a.pack ?? 'group2'].workouts, packs) : workouts);
  // The club week goes from today on, as in push-workouts: a day that has passed stays on the watch as it is.
  const today = israelToday();
  const ahead = (week: typeof workouts) => (v.athlete_id ? week : week.filter((w) => addDaysToDateStr(v.week_start, w.dayOfWeek) >= today));
  const queue = [...athletes];
  const work = async () => {
    for (let a = queue.shift(); a; a = queue.shift()) {
      const attempts = await claimPush(db, v.id, a.id, seen?.get(a.id));
      if (attempts === null) continue;
      if (!a.garmin_auth) {
        await db.from('plan_push_status').upsert({ athlete_id: a.id, version_id: v.id, state: 'skipped', error_code: 'no_garmin', attempts, retry_at: null, updated_at: new Date().toISOString() }, { onConflict: 'athlete_id,version_id' });
        continue;
      }
      let state = 'sent', code: string | null = null, error: string | null = null, retry: string | null = null;
      try {
        const current = opts.onlyLive ? await isLive(db, v).catch(() => null) : true; // null = not read
        // Pace alarms are for a trainee's own week, never the club's (Ofer, 2026-10-11; push-workouts).
        const week = weekOf(a);
        const plannedWorkouts = ahead(week);
        const r: Partial<PushResult> = current === false ? {} : current === null ? { notReadOnly: true, error: 'Not sent: whether this week is still the published one could not be read' }
          : week.length && !plannedWorkouts.length ? { nothingSent: true }
          : await pushWeekToAthlete({ supabase: db, athlete: a, plannedWorkouts, weekStartDate: v.week_start, planId: v.plan_id, paceTarget: !!v.athlete_id && !!a.is_academy && paceAlerts, cleanDayOnce: true });
        if (current === false) (state = 'skipped'), (code = 'stale_version');
        else if (r.nothingSent) (state = 'skipped'), (code = 'nothing_to_send');
        // Our own read failed and the watch was not touched: tried again by itself, a few times.
        else if (r.notReadOnly) (state = attempts < PUSH_READ_TRIES ? 'backoff' : 'failed'), (code = 'not_read'), (error = r.error ?? null);
        else if (r.status !== 'success') ({ state, code } = classifyPushError(r.error)), (error = r.error ?? null);
      } catch (e: any) { ({ state, code } = classifyPushError(e?.message)); error = String(e?.message || e); }
      if (state === 'backoff') retry = nextRetryAt(attempts);
      await db.from('plan_push_status').upsert({ athlete_id: a.id, version_id: v.id, state, error_code: code, error, attempts, retry_at: retry, updated_at: new Date().toISOString() }, { onConflict: 'athlete_id,version_id' });
    }
  };
  await Promise.all([work(), work(), work()]);
}

export async function pushSummary(db: Db, versionId: string) {
  const rows = (check(await db.from('plan_push_status').select('athlete_id, state, error_code, attempts, retry_at, updated_at, athletes!athlete_id(name, is_academy)').eq('version_id', versionId)) as any[]) || [];
  const athletes = rows.map((r) => ({ athleteId: r.athlete_id, name: r.athletes?.name ?? '', academy: !!r.athletes?.is_academy, state: r.state, errorCode: r.error_code, attempts: r.attempts, retryAt: r.retry_at }));
  const count = (s: string) => athletes.filter((a) => a.state === s).length;
  return { versionId, sent: count('sent'), failed: count('failed'), reconnect: count('reconnect'), backoff: count('backoff'), pending: count('pending'), athletes };
}

/** `onlyLive`: see pushToAthletes. A coach's own "send again" goes without it, as before. */
export async function retryPush(db: Db, versionId: string, athleteIds: string[] | null, opts: { onlyLive?: boolean } = {}) {
  const v = await everyPack(db, check(await db.from('weekly_plan_versions').select('*').eq('id', versionId).single()) as VersionRow);
  let targets = await athletesForPush(db, null, v.athlete_id ?? null);
  const rows = ((check(await db.from('plan_push_status').select('athlete_id, state, attempts, retry_at').eq('version_id', versionId)) as PushRow[]) || []);
  const open = rows.filter((r) => r.state !== 'sent' && r.state !== 'skipped').map((r) => r.athlete_id);
  const ids = athleteIds ?? open;
  // A line waiting for someone the week no longer goes to is closed: it stayed due on every tick, or asked the coach to send again.
  const out = v.athlete_id ? [] : [...new Set([...open, ...ids])].filter((id) => !targets.some((a) => a.id === id));
  targets = targets.filter((a) => ids.includes(a.id));
  if (out.length) {
    await db.from('plan_push_status').update({ state: 'skipped', error_code: NOT_IN_PACE_GROUP, retry_at: null, updated_at: new Date().toISOString() })
      .eq('version_id', versionId).in('athlete_id', out).in('state', ['backoff', 'failed', 'reconnect']);
  }
  const attempts = new Map(rows.map((r) => [r.athlete_id, r.attempts]));
  await pushToAthletes(db, v, targets, attempts, opts);
  return pushSummary(db, versionId);
}

export async function unpublish(db: Db, week: string, who: Who = null) {
  const vs = await versionsFor(db, week, who);
  const p = live(vs);
  if (!p) return false;
  // Only the status: rewriting the workouts from the version would drop what only the row has
  // (a web-planner week's three lists and boards).
  const row = await legacyRowOf(db, week, who);
  if (row) {
    check(await db.from('weekly_plans').update({ status: 'draft' }).eq('id', row).select('id').single());
    revalidateWeeklyPlans();
  } else await writeLegacyPlan(db, week, p.body, 'draft', who, p.created_by ?? null);
  // When: only a send recorded later gives the week back to its runners (lib/plans/given-plan.ts). Every live version,
  // not the newest alone: one that stayed live by mistake would keep the week theirs. Checked: the coach has to know.
  const takenBackAt = new Date().toISOString();
  for (const v of vs.filter((x) => x.state === 'published')) {
    check(await db.from('weekly_plan_versions').update({ state: 'unpublished', source: { ...v.source, takenBackAt } }).eq('id', v.id).select('id').single());
  }
  // A send that finished between the writes above wrote its status and did not see the take-back yet.
  if (row) check(await db.from('weekly_plans').update({ status: 'draft' }).eq('id', row).select('id').single());
  return true;
}

export function defaultOpts(o: Partial<PublishOpts> = {}): PublishOpts {
  return { notify: o.notify ?? true, push: o.push ?? true, overwriteWatch: o.overwriteWatch ?? DEFAULT_OVERWRITE_WATCH, message: o.message ?? null,
    scope: o.scope === 'everyone' || o.scope === 'affected' ? o.scope : CHANGE_NOTICE_SCOPE };
}

/** A scheduled version whose time passed more than LATE_PUBLISH_HOURS ago: only a person publishes it now. */
export function isLatePublish(v: Pick<VersionRow, 'state' | 'publish_at'>, now = new Date()): boolean {
  const at = v.state === 'scheduled' ? Date.parse(v.publish_at ?? '') : NaN;
  return Number.isFinite(at) && now.getTime() - at > LATE_PUBLISH_HOURS * 3_600_000;
}

/**
 * cron/tick: publish every scheduled version whose time has come. Never throws. A late one
 * (isLatePublish) is left exactly as it is and handed to `onLate` on every run; the caller reports it once.
 */
export async function runScheduledPlanPublishes(db: Db, now = new Date(), onLate?: (v: VersionRow) => Promise<void>): Promise<string[]> {
  // Group and trainee versions alike: each carries its own athlete_id into publishVersion,
  // which scopes the supersede and the weekly_plans write by it.
  const { data, error } = await db.from('weekly_plan_versions').select('*').eq('state', 'scheduled').lte('publish_at', now.toISOString());
  const fired: string[] = [];
  // No early return: a tick with nothing due to publish must still run the expired retries below.
  for (const v of (error ? [] : (data as VersionRow[] | null) ?? [])) {
    if (isLatePublish(v, now)) {
      try { await onLate?.(v); } catch (e) { console.error('[plan-builder] late publish not reported', v.id, e); }
      continue;
    }
    try { await publishVersion(db, v, defaultOpts(v.publish_opts ?? {}), null); fired.push(`planPublish ${v.week_start}${v.athlete_id ? ` athlete ${v.athlete_id}` : ''} v${v.version}`); }
    catch (e) { console.error('[plan-builder] scheduled publish failed', v.id, e); }
  }
  // Retries whose backoff expired.
  // And claims whose time ended with no answer: the server that took them stopped half way (claimPush).
  const due = await Promise.all(['backoff', 'pending'].map((state) => db.from('plan_push_status').select('version_id, athlete_id').eq('state', state).lte('retry_at', now.toISOString())));
  const byVersion = new Map<string, string[]>();
  for (const r of due.flatMap((d) => (d.data as Array<{ version_id: string; athlete_id: string }>) || [])) byVersion.set(r.version_id, [...new Set([...(byVersion.get(r.version_id) || []), r.athlete_id])]);
  for (const [vid, ids] of byVersion) {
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
      const current = row ? live(await versionsFor(db, row.week_start, row.athlete_id ?? null)) : null;
      if (!current || current.id !== vid) {
        await db.from('plan_push_status').update({ state: 'skipped', error_code: 'stale_version', retry_at: null, updated_at: new Date().toISOString() })
          .eq('version_id', vid).in('athlete_id', ids).in('state', ['backoff', 'pending']);
        fired.push(`planPushRetrySkippedStale ${ids.length}`);
        continue;
      }
      await retryPush(db, vid, ids, { onlyLive: true });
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
}

export async function writeIndividualWeek(db: Db, w: IndividualWrite): Promise<{ planId: string | null; error: string | null }> {
  if (!w.athleteId) return { planId: null, error: 'athleteId required' }; // never the group row
  let existing: string | null;
  try { existing = w.planId ?? await legacyRowOf(db, w.weekStart, w.athleteId); }
  catch (e: any) { return { planId: null, error: e?.message ?? 'read failed' }; }
  const saved = existing
    ? await db.from('weekly_plans').update({ parsed_workouts: w.parsed, ...(w.setStatusOnUpdate === false ? {} : { status: w.status }) }).eq('athlete_id', w.athleteId).eq('id', existing).select('id').single()
    : await db.from('weekly_plans').insert({
      coach_id: COACH_ID, week_start_date: w.weekStart, original_input: '[built in-app]',
      parsed_workouts: w.parsed, status: w.status, athlete_id: w.athleteId,
    }).select('id').single();
  if (saved.error || !saved.data) return { planId: null, error: saved.error?.message ?? 'save failed' };
  const planId = String((saved.data as any).id);
  // T122 (flag workout_library): the trainee's workouts into the library. Best effort, never throws.
  await saveWorkoutsToLibrary(db, { planId, parsed: w.parsed, by: w.by ?? w.enteredBy ?? null, personal: true });
  // A re-price that kept the row's status (setStatusOnUpdate:false, nothing sent) is not a
  // publish: recording one would supersede the live version and cancel a SCHEDULED trainee
  // publish back to draft (QA 23.11 #5). The row is updated; the version stream is left alone.
  if (existing && w.setStatusOnUpdate === false) return { planId, error: null };
  await recordIndividualVersion(db, w.athleteId, w.weekStart, w.parsed, planId, w.by ?? null);
  return { planId, error: null };
}

/**
 * A write made outside the builder, recorded as the published version of its stream
 * (`who` null = the group week, a uuid = that trainee's week). A builder draft in progress
 * is left as a draft (it is newer intent); a previous published version is superseded; a
 * SCHEDULED version has its schedule cancelled (kept as the draft) so it cannot publish
 * later and silently wipe this write. A concurrent version insert (23505) re-reads and
 * retries once. Best effort before migration 198: a missing column skips the record, never
 * the write — and a trainee record never touches the group stream.
 */
/** JSON with object keys sorted at every level: jsonb does not keep key order, so a plain
 *  JSON.stringify of a stored body and an identical incoming one can differ. */
export function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x));
}

async function recordPublishedVersion(db: Db, who: Who, week: string, body: ParsedWeeklyPlan, planId: string, by: string | null, kind: string) {
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const vs = await versionsFor(db, week, who);
      const prev = live(vs);
      // A status-only save (same workouts) is not a new version.
      if (prev && stableJson(prev.body) === stableJson(body)) return;
      const now = new Date().toISOString();
      const ins = await db.from('weekly_plan_versions').insert({
        week_start: week, ...(who ? { athlete_id: who } : {}), version: (vs[0]?.version ?? 0) + 1, body, state: 'published',
        plan_id: planId, published_at: now, published_by: by, created_by: by, source: { kind },
      }).select('id').single();
      if (ins.error) {
        if (attempt === 0 && (ins.error.code === '23505' || /duplicate key/.test(ins.error.message || ''))) continue;
        throw new Error(ins.error.message);
      }
      if (prev) await db.from('weekly_plan_versions').update({ state: 'superseded' }).eq('id', prev.id);
      const pending = draftOf(vs);
      if (pending?.state === 'scheduled') {
        await db.from('weekly_plan_versions').update({ state: 'draft', publish_at: null }).eq('id', pending.id).eq('state', 'scheduled');
      }
      return;
    }
  } catch (e) {
    if (!(e instanceof MigrationPending)) console.error('[plan-builder] version record failed', kind, who, week, e);
  }
}
const recordIndividualVersion = (db: Db, who: string, week: string, body: ParsedWeeklyPlan, planId: string, by: string | null) =>
  recordPublishedVersion(db, who, week, body, planId, by, 'academy');

/** weekly_plans statuses that mean "the athletes have this plan" (a draft is not recorded). */
const SENT_STATUSES = new Set(['published', 'pushed', 'partial']);

/**
 * Option C (owner decision 2026-11-22): the PWA's plan routes (`/api/plans` POST/PUT,
 * `plans/import-program`, `plans/reimport`) keep writing weekly_plans as before, and each
 * sent write is ALSO recorded as a builder version — so the builder's history is complete
 * and a builder publish diffs against what athletes actually have. Never throws: the
 * route's own write already succeeded and is the plan athletes follow.
 */
export async function recordLegacyPlanWrite(db: Db, w: { weekStart: string; athleteId?: string | null; parsed: any; status: string | null | undefined; planId: string; by?: string | null; kind: string }) {
  try {
    if (!w.status || !SENT_STATUSES.has(w.status)) return;
    // The builder's body is one { workouts } with every pack's pace on its steps. Packs one list
    // can't hold are recorded as pack 1's, for the history only: the builder refuses to save over them.
    const one = unifyPacks(w.parsed);
    const body = one === 'differ' ? legacyBody(w.parsed) : one;
    if (!body || !Array.isArray(body.workouts)) return;
    await recordPublishedVersion(db, w.athleteId || null, String(w.weekStart).slice(0, 10), body, w.planId, w.by ?? null, w.kind);
  } catch (e) { console.error('[plan-builder] legacy record failed', e); }
}

/** Delivery status of a trainee's weekly_plans row after a push (`pushed` / `partial` / …). */
export async function setIndividualPlanStatus(db: Db, planId: string, status: string) {
  // planId only ever comes from writeIndividualWeek, which writes trainee rows only.
  // Only while the week is up: a send that finishes after the coach took the week back does not put it up again.
  // PLAN_STATUSES, not SENT_STATUSES: 'published' is no value of the column's enum, and Postgres refuses the whole update.
  const { error } = await db.from('weekly_plans').update({ status }).eq('id', planId).in('status', [...PLAN_STATUSES]);
  if (error) console.error('[plan-builder] the status of a sent week was not written', error);
}

/** Members who opted in to `plan_ready` get one push when a week's plan first goes live. */
export async function notifyPlanReady(db: Db, week: string, ids: string[]) {
  if (!ids.length) return 0;
  const { data, error } = await db.from('athletes').select('id, notification_prefs').in('id', ids);
  if (error) return 0;
  const want = (data || []).filter((a: { notification_prefs: Record<string, unknown> | null }) => a.notification_prefs?.plan_ready === true);
  await notifyAthletes(want.map((a: { id: string }): NotifyAthleteOptions => ({
    athleteId: a.id, kind: 'plan_ready', category: 'plan_ready', url: PLAN_RUNNER_URL,
    copy: (locale) => planReadyCopy(locale, { week }),
  })));
  return want.length;
}
