/**
 * U21 youth: a closed world (owner decisions 13.12; migration 414, `athletes.is_youth`).
 *
 *  - An adult (any non-staff caller who is not youth) never sees a youth athlete's runs,
 *    posts, likes, comments, name, photo, birthday or place on a board.
 *  - A youth caller sees only THEMSELVES and the staff (coaches): never an adult member and,
 *    since F4 (13.12, stricter than #570), never another youth either. Coach and staff posts
 *    still reach them.
 *  - Staff see everyone, as today.
 *  - Notifications follow the same rule: nothing between two non-staff athletes when either
 *    is youth (youth-to-youth included); staff on either side always pass.
 *
 * This is DATA-based, not flag-based: it holds with `youth_u21` / `u21_entry` off, because
 * those flags gate the youth app, not who may see a minor. The visibility gate
 * (`callerVisibility`, lib/athletes/test-caller-scope.ts) and its siblings call in here, so
 * every surface that already asks that gate gets both directions.
 *
 * Fast path: with no youth rows (today, and before migration 414 is pasted) the one extra read
 * returns an empty set and every function here hands back its input unchanged.
 *
 * The list is cached for 60 s per process. A failed read (the column exists but the read failed —
 * timeout, permission, network) reuses the last good list. Only when no list was ever read does it
 * fail CLOSED for a non-staff caller: the caller sees only themselves — a minor's row is never
 * shown because a read failed. A missing column (migration not pasted) is not an error: there are
 * no youth.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { AllowOnlyHidden, hiddenPlus, type CallerVisibility } from '@/lib/athletes/test-accounts';
import { STAFF_ROLES } from '@/lib/constants';

type Viewer = { athleteId?: string | null; isStaff?: boolean };

export interface YouthRead {
  /** Athlete ids with `is_youth = true`. */
  ids: Set<string>;
  /** The read errored with the column present: callers must fail closed. */
  failed: boolean;
}

export const NO_YOUTH: YouthRead = Object.freeze({ ids: new Set<string>(), failed: false }) as YouthRead;

/**
 * Cached for 60 s per process: this read runs on most member requests (every visibility gate
 * calls it) and the answer changes only when an admin marks someone `is_youth`. The window is
 * how long such a change takes to reach every instance.
 */
const YOUTH_TTL_MS = 60_000;
let youthCache: { ids: Set<string>; at: number } | null = null;

/** Tests only (and a route that just changed `is_youth`): forget the cached list. */
export function clearYouthCache(): void {
  youthCache = null;
}

/**
 * One small indexed read (`idx_athletes_is_youth`), cached for 60 s.
 *
 * On a failed read the last good list is reused, however old: a list that was right a minute
 * ago is a far better answer than hiding the whole club from every member. Only when no list
 * has ever been read in this process does a failure fail closed (`failed: true`).
 */
export async function youthAthleteIds(db: SupabaseClient): Promise<YouthRead> {
  if (youthCache && Date.now() - youthCache.at < YOUTH_TTL_MS) return { ids: new Set(youthCache.ids), failed: false };
  const fresh = await readYouthIds(db);
  if (fresh === 'failed') {
    if (youthCache) return { ids: new Set(youthCache.ids), failed: false };
    return { ids: new Set(), failed: true };
  }
  if (fresh === 'uncached') return NO_YOUTH;
  youthCache = { ids: fresh, at: Date.now() };
  return { ids: new Set(fresh), failed: false };
}

/**
 * Is this one athlete a youth, read from the database now? For a step that must not lean on the
 * cached list above, which can be a minute old, or older while reads fail. Anything unknown is
 * a youth; only a missing column (migration not pasted) means there are none.
 */
export async function isYouthNow(db: SupabaseClient, athleteId: string): Promise<boolean> {
  try {
    const { data, error } = await db.from('athletes').select('is_youth').eq('id', athleteId).maybeSingle();
    if (error) return !isMissingColumn(error, 'is_youth');
    return !data || (data as { is_youth?: boolean | null }).is_youth === true;
  } catch {
    return true;
  }
}

/** The read itself: the ids, `'failed'` (errored with the column present), or `'uncached'` (not PostgREST). */
async function readYouthIds(db: SupabaseClient): Promise<Set<string> | 'failed' | 'uncached'> {
  try {
    const { data, error } = await db.from('athletes').select('id, is_youth').eq('is_youth', true);
    if (error) {
      // A missing column (migration not pasted) is a good read: there are no youth.
      if (isMissingColumn(error, 'is_youth')) return new Set();
      console.error('youthAthleteIds:', error.message);
      return 'failed';
    }
    // Re-checked per row: only an explicit `true` makes anyone youth.
    const rows = (Array.isArray(data) ? data : []) as { id: string; is_youth?: boolean | null }[];
    return new Set(rows.filter((r) => r.is_youth === true).map((r) => r.id));
  } catch {
    // supabase-js reports every DB and network failure in `error` (handled above); it does not
    // throw. A throw means a client that is not PostgREST (a test double without this query):
    // no youth rows can come from it, and it is not a list worth keeping.
    return 'uncached';
  }
}

type RosterRow = { id: string; group_id?: string | null; status?: string | null; role?: string | null; extra_roles?: string[] | null };

export function isStaffRow(r: RosterRow): boolean {
  return (!!r.role && STAFF_ROLES.includes(r.role)) || (r.extra_roles || []).some((x) => STAFF_ROLES.includes(x));
}

/** Only the caller, nothing else: the fail-closed visibility. */
function selfOnly(me: string | null): CallerVisibility {
  const athleteIds = new Set<string>(me ? [me] : []);
  return { scope: { athleteIds, groupIds: new Set() }, hidden: new AllowOnlyHidden(athleteIds), sees: (id) => !!id && athleteIds.has(id), unread: true };
}

/**
 * What a youth caller may see, from the roster: self and the staff (F4: no other youth, no
 * adult), minus anyone the base visibility already hides (pending runners, blocked, a test
 * scope). A staff row counts as staff even if it is also marked youth. Pure; exported for tests.
 */
export function youthCallerVisibility(base: CallerVisibility, youth: Set<string>, roster: RosterRow[], me: string): CallerVisibility {
  const allowed = new Set<string>([me]);
  for (const r of roster) {
    if (r.status === 'removed' || r.id === me) continue;
    if (!isStaffRow(r)) continue;
    if (base.hidden.has(r.id)) continue;
    allowed.add(r.id);
  }
  // Groups: only one whose every live non-staff member is the caller (a coach in it doesn't count).
  // A group with any other athlete in it — youth or adult — would show them in its chat / pack list.
  const shared = new Set<string>();
  const ownGroups = new Set<string>();
  for (const r of roster) {
    if (!r.group_id || r.status === 'removed' || isStaffRow(r)) continue;
    (r.id === me ? ownGroups : shared).add(r.group_id);
  }
  for (const g of shared) ownGroups.delete(g);
  const groupIds = base.scope ? new Set([...ownGroups].filter((g) => base.scope!.groupIds.has(g))) : ownGroups;
  return {
    scope: { athleteIds: allowed, groupIds },
    hidden: new AllowOnlyHidden(allowed, roster.map((r) => r.id)),
    sees: (id) => !!id && allowed.has(id),
  };
}

/** An adult's visibility with every youth athlete hidden. Pure; exported for tests. */
export function adultVisibility(base: CallerVisibility, youth: Set<string>, me: string | null): CallerVisibility {
  const others = [...youth].filter((id) => id !== me);
  if (others.length === 0) return base;
  const hidden = hiddenPlus(base.hidden, others);
  if (base.scope) {
    const athleteIds = new Set([...base.scope.athleteIds].filter((id) => !hidden.has(id) || id === me));
    return { scope: { athleteIds, groupIds: base.scope.groupIds }, hidden, sees: (id) => !!id && athleteIds.has(id) };
  }
  return { scope: null, hidden, sees: (id) => !id || !hidden.has(id) };
}

async function readRoster(db: SupabaseClient): Promise<RosterRow[] | null> {
  try {
    const { data, error } = await db.from('athletes').select('id, group_id, status, role, extra_roles');
    if (error) return null;
    return (data || []) as RosterRow[];
  } catch {
    return null;
  }
}

/**
 * `base` (the test-account + pending visibility) narrowed by the youth world. Staff: unchanged.
 * No youth anywhere: unchanged, no further read. A youth caller: one roster read.
 */
export async function withYouthWorld(db: SupabaseClient, base: CallerVisibility, viewer: Viewer, youth: YouthRead): Promise<CallerVisibility> {
  if (viewer.isStaff) return base;
  const me = viewer.athleteId || null;
  if (youth.failed) return selfOnly(me);
  if (youth.ids.size === 0) return base;
  if (me && youth.ids.has(me)) {
    const roster = await readRoster(db);
    if (!roster) return selfOnly(me);
    return youthCallerVisibility(base, youth.ids, roster, me);
  }
  return adultVisibility(base, youth.ids, me);
}

/**
 * Whether the youth world narrows anything for this caller: a non-staff caller while youth rows
 * exist (or the youth read failed). Routes that only build a visibility for a test caller (the
 * race boards) ask this too, so the common "no youth" case stays free.
 */
export async function youthWorldActive(db: SupabaseClient, viewer: Viewer, youth?: YouthRead): Promise<boolean> {
  if (viewer.isStaff) return false;
  const y = youth ?? (await youthAthleteIds(db));
  return y.failed || y.ids.size > 0;
}

/** Whether this (non-staff) caller is a youth athlete. Fails closed: a failed read says yes. */
export async function isYouthCaller(db: SupabaseClient, viewer: Viewer, youth?: YouthRead): Promise<boolean> {
  if (viewer.isStaff || !viewer.athleteId) return false;
  const y = youth ?? (await youthAthleteIds(db));
  return y.failed || y.ids.has(viewer.athleteId);
}

/**
 * Whether the youth world hides `targetId` from this caller (the per-athlete read routes).
 * Self and staff: never. Adult caller: hidden iff the target is youth. Youth caller: hidden
 * unless the target is staff (F4: another youth is hidden too).
 */
export async function youthHidesTarget(db: SupabaseClient, caller: Viewer, targetId: string | null | undefined): Promise<boolean> {
  if (!targetId || caller.isStaff || caller.athleteId === targetId) return false;
  const youth = await youthAthleteIds(db);
  if (youth.failed) return true;
  if (youth.ids.size === 0) return false;
  const callerIsYouth = !!caller.athleteId && youth.ids.has(caller.athleteId);
  if (!callerIsYouth) return youth.ids.has(targetId);
  try {
    const { data, error } = await db.from('athletes').select('id, role, extra_roles').eq('id', targetId).maybeSingle();
    if (error || !data) return true;
    return !isStaffRow(data as RosterRow);
  } catch {
    return true;
  }
}

/**
 * Ids every club-wide, viewer-independent list leaves out (the cached leaderboard, standings,
 * club records, club stories, the birthdays lane, birthday posts): the test accounts plus the
 * youth. A youth caller gets those lists empty (isTestCaller answers yes for a youth caller), so
 * leaving the youth out of the shared copy is what keeps both directions.
 *
 * Fails closed: if the youth read fails (column present), this throws, so the shared list is
 * neither built nor cached with a minor in it — the route answers its usual error instead.
 */
export async function clubHiddenIds(db: SupabaseClient, testIds: Promise<Set<string>> | Set<string>): Promise<Set<string>> {
  const [tests, youth] = await Promise.all([testIds, youthAthleteIds(db)]);
  if (youth.failed) throw new Error('youth read failed');
  if (youth.ids.size === 0) return tests;
  return new Set([...tests, ...youth.ids]);
}

/**
 * The U21 youth closed world (migration 414) over the GET /api/groups answer, after forCaller. An adult: no youth member
 * in any list, and no group whose every member is youth. A youth caller (F4): only their own group,
 * listing themselves only — no other youth, no adult. Staff, or no youth anywhere: unchanged. A failed youth read: an empty list (fails closed).
 * Pure.
 */
export function forYouthWorld<B extends { groups: Array<{ athletes: Array<{ id?: string }> }> }>(
  body: B,
  caller: Viewer,
  youth: YouthRead,
): B {
  if (caller.isStaff) return body;
  if (youth.failed) return { ...body, groups: [] };
  if (youth.ids.size === 0) return body;
  const isYouth = (id?: string) => !!id && youth.ids.has(id);
  const me = caller.athleteId ?? undefined;
  const callerIsYouth = isYouth(me);
  const groups = body.groups.flatMap((g) => {
    const all = g.athletes;
    // A youth caller: their own group, themselves only. An adult: every non-youth member.
    const athletes = callerIsYouth ? all.filter((a) => !!a.id && a.id === me) : all.filter((a) => !isYouth(a.id));
    const hasYouth = all.some((a) => isYouth(a.id));
    if (callerIsYouth ? athletes.length === 0 : hasYouth && athletes.length === 0) return [];
    if (athletes.length === all.length) return [g];
    return [{ ...g, athletes, athleteCount: athletes.length, athlete_count: athletes.length }];
  });
  return { ...body, groups };
}

/**
 * Of `recipientIds`, those `actorId` may reach (a push, an inbox row, a mention). Two non-staff
 * athletes reach each other only when neither is youth: adult↔youth and (F4) youth↔youth are both
 * cut; staff on either side always pass. With no youth, all of them, after one empty read.
 * Fails closed: a failed read keeps only the actor themselves.
 */
export async function sameWorldRecipients(db: SupabaseClient, actorId: string | null | undefined, recipientIds: string[]): Promise<string[]> {
  if (!actorId || recipientIds.length === 0) return recipientIds;
  const youth = await youthAthleteIds(db);
  if (youth.failed) return recipientIds.filter((id) => id === actorId);
  if (youth.ids.size === 0) return recipientIds;
  const actorYouth = youth.ids.has(actorId);
  // Any pair with a youth in it, the actor's own copy aside.
  const crossing = recipientIds.filter((id) => id !== actorId && (actorYouth || youth.ids.has(id)));
  if (crossing.length === 0) return recipientIds;
  // Staff cross freely: a coach is in both worlds. One read of the people involved.
  const staff = new Set<string>();
  try {
    const { data, error } = await db.from('athletes').select('id, role, extra_roles').in('id', [actorId, ...crossing]);
    if (error) return recipientIds.filter((id) => !crossing.includes(id));
    for (const r of (data || []) as RosterRow[]) if (isStaffRow(r)) staff.add(r.id);
  } catch {
    return recipientIds.filter((id) => !crossing.includes(id));
  }
  if (staff.has(actorId)) return recipientIds;
  return recipientIds.filter((id) => !crossing.includes(id) || staff.has(id));
}

/**
 * A stored club-records snapshot without the youth rows, for a non-staff caller (staff: as is).
 * No youth: the same object. A failed youth read: every entry but the caller's own goes.
 */
export function withoutYouthRecords<
  S extends { buckets: Array<{ entries: Array<{ athleteId: string }> }>; breaks?: Record<string, Record<string, unknown>> },
>(snapshot: S, youth: YouthRead, viewer: Viewer): S {
  if (viewer.isStaff || (!youth.failed && youth.ids.size === 0)) return snapshot;
  const me = viewer.athleteId || null;
  const sees = (id: string) => id === me || (!youth.failed && !youth.ids.has(id));
  return {
    ...snapshot,
    buckets: snapshot.buckets.map((b) => ({ ...b, entries: b.entries.filter((e) => sees(e.athleteId)) })),
    ...(snapshot.breaks
      ? { breaks: Object.fromEntries(Object.entries(snapshot.breaks).map(([k, by]) => [k, Object.fromEntries(Object.entries(by).filter(([id]) => sees(id)))])) }
      : {}),
  };
}

// ── No GPS for youth ─────────────────────────────────────────────────────────────────────────
//
// No map, no route trace, no start point and no live location of a youth athlete, to anyone
// (staff included — the coaches see pace and distance, not where a minor lives). And a youth
// caller is served no map of anyone. The fields below are every GPS-bearing key the activity /
// run / race-live payloads carry; stripping is by key so a new endpoint can reuse it.

export const GPS_KEYS = [
  'polyline', 'summary_polyline', 'map_polyline', 'map', 'latlng', 'start_latlng', 'end_latlng',
  'start_lat', 'start_lng', 'end_lat', 'end_lng', 'lat', 'lng', 'lon', 'latitude', 'longitude',
  'coordinates', 'route', 'gps', 'track', 'positions', 'last_position', 'lastPosition',
  'startLatLng', 'endLatLng', 'summaryPolyline', 'mapPolyline',
  'gps_points', 'gpsPoints', 'route_preview', 'route_preview_hd', 'routePreview', 'routeFull',
] as const;

/** A shallow copy of `row` with every GPS key nulled. Non-objects pass through. */
export function stripGps<T>(row: T): T {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  const out = { ...(row as Record<string, unknown>) };
  for (const k of GPS_KEYS) if (k in out) out[k] = null;
  if ('has_polyline' in out) out.has_polyline = false;
  if ('hasPolyline' in out) out.hasPolyline = false;
  if ('hasRoute' in out) out.hasRoute = false;
  return out as T;
}

/**
 * Whether GPS must be withheld for this (viewer, owner) pair: the owner is youth, or the viewer
 * is a youth caller. Fails closed on a failed youth read.
 */
export function gpsWithheld(youth: YouthRead, viewer: Viewer, ownerId: string | null | undefined): boolean {
  if (youth.failed) return true;
  if (youth.ids.size === 0) return false;
  if (ownerId && youth.ids.has(ownerId)) return true;
  return !viewer.isStaff && !!viewer.athleteId && youth.ids.has(viewer.athleteId);
}
