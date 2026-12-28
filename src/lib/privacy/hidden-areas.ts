/**
 * The areas left out of a runner's line for other members (switch `route_area_cut`, club scope, default off).
 *
 * An area is a circle around a place where the runner's runs start or end: the last 90 days, plus this run's own start and
 * end. Its centre is moved by an amount that depends on ROUTE_AREA_KEY, the same for every run and every screen. Anything
 * else that draws members' lines must use this file, so that all of them leave out the same areas.
 *
 * - ROUTE_AREA_KEY missing or shorter than 32 characters: off, said once in the log. No read is made. Once in use, do not
 *   change it: the areas would move.
 * - Switch not read: the last answer this process had, else on.
 * - Areas not read: null, and the line is not sent.
 * - The runner and staff are never looked up (seesFullRoute).
 * - A shared picture leaves the club, so it is cut whoever makes it, by the areas of the runner whose run it is
 *   (loadPictureAreas): there a missing setting or an unread area is no line at all.
 */
import { createHmac } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import type { Circle, HiddenHere } from './area-cut';
import { haversineM, isPlace, seesFullRoute, type LatLng } from './route-trim';

export const AREA_R_M = 420;
export const AREA_SHIFT_M = 200;
/** A place this near a group's middle belongs to the group. */
const GROUP_M = 100;
const HISTORY_DAYS = 90;
/** Runners per read: 90 days of six busy runners is about one page of 1,000 rows. */
const RUNNERS_PER_READ = 6;
/** Whole recorded lines per read. */
const LINES_PER_READ = 50;
const HISTORY_TTL_MS = 60 * 60_000;
const SWITCH_TTL_MS = 60_000;
const KEY_MIN = 32;
const KM_PER_DEG = 111.32;

/** `on`: the switch was on when these were read, so an answer made with them can say so (GET /api/feed `routesCut`). Absent = off, or not asked. */
export interface RouteAreas { of(runId: string): HiddenHere; on?: true }
export const AREAS_OFF: RouteAreas = { of: () => 'off' };

export interface AreaRun {
  id: string;
  athleteId: string | null | undefined;
  /** The whole recorded line, when the caller has it: its two ends are then not read again. */
  points?: unknown;
  /** More places of this run to treat as its ends: both sides of a hole in the recording (lib/evening-map). */
  stops?: LatLng[];
}

/** A place where a runner starts or ends, with its circle. Never sent anywhere: the place itself is in it. */
export interface HiddenPlace { place: LatLng; circle: Circle }

let saidMissing = false;
let switchCache: { on: boolean; at: number } | null = null;
const history = new Map<string, { places: LatLng[]; at: number }>();

/** Tests only. */
export function clearHiddenAreas(): void {
  saidMissing = false;
  switchCache = null;
  history.clear();
}

function areaKey(): string | null {
  const key = (process.env.ROUTE_AREA_KEY || '').trim();
  if (key.length >= KEY_MIN) return key;
  if (!saidMissing) {
    saidMissing = true;
    console.warn(`route_area_cut is off: ROUTE_AREA_KEY is missing or shorter than ${KEY_MIN} characters`);
  }
  return null;
}

/** The switch, together with the setting it needs. */
export async function areaCutOn(db: SupabaseClient): Promise<boolean> {
  return areaKey() ? switchOn(db) : false;
}

/** The switch as this process read it within its minute, without a read. */
function lastReadOn(): boolean {
  return !!switchCache?.on && Date.now() - switchCache.at < SWITCH_TTL_MS && !!areaKey();
}

async function switchOn(db: SupabaseClient): Promise<boolean> {
  if (switchCache && Date.now() - switchCache.at < SWITCH_TTL_MS) return switchCache.on;
  const { rows, failed } = await readClubEnablementRows(['route_area_cut'], db);
  if (failed) return switchCache?.on ?? true;
  const on = resolveClubScope('route_area_cut', rows ?? []);
  switchCache = { on, at: Date.now() };
  return on;
}

/** The areas for each run on a screen. Never throws. */
export async function loadRouteAreas(
  db: SupabaseClient,
  viewer: { athleteId: string | null; isStaff: boolean; isSuperUser?: boolean },
  runs: AreaRun[],
): Promise<RouteAreas> {
  const others = runs.filter((r) => !seesFullRoute(viewer, r.athleteId));
  // Nothing to leave out for this viewer, so the switch is not read for it. When this process has just read it anyway, it is said.
  if (!others.length) return lastReadOn() ? { ...AREAS_OFF, on: true } : AREAS_OFF;
  const key = areaKey();
  if (!key || !(await areaCutOn(db))) return AREAS_OFF;
  return { ...(await areasOf(db, key, others)), on: true };
}

/**
 * The areas for each run on a picture that is shared, by the runner's own areas, whoever asks. null = the switch is off.
 * The usual places are read now, not taken from the hour's copy: a place added since is left out too. Never throws.
 */
export async function loadPictureAreas(db: SupabaseClient, runs: AreaRun[]): Promise<RouteAreas | null> {
  if (!(await switchOn(db))) return null;
  const key = areaKey();
  return key ? areasOf(db, key, runs, true) : { of: () => null };
}

/**
 * The places behind the areas, for the pack's evening map (lib/evening-map), which makes wider areas out of the same circles.
 * By the runner's own places, read now, whoever asks. null = the switch is off or its setting is missing: that map then has no
 * lines. A run whose places were not read: null. Never throws.
 */
export async function loadHiddenPlaces(db: SupabaseClient, runs: AreaRun[]): Promise<{ of(runId: string): HiddenPlace[] | null } | null> {
  const key = areaKey();
  if (!key || !(await switchOn(db))) return null;
  const byRun = await placesByRun(db, key, runs, true);
  return { of: (id) => byRun.get(id) ?? null };
}

async function areasOf(db: SupabaseClient, key: string, runs: AreaRun[], fresh = false): Promise<RouteAreas> {
  const byRun = await placesByRun(db, key, runs, fresh);
  return { of: (id) => byRun.get(id)?.map((p) => p.circle) ?? null };
}

async function placesByRun(db: SupabaseClient, key: string, runs: AreaRun[], fresh: boolean): Promise<Map<string, HiddenPlace[] | null>> {
  const [places, ends] = await Promise.all([
    placesOf(db, [...new Set(runs.map((r) => r.athleteId).filter((id): id is string => !!id))], fresh),
    endsOf(db, runs),
  ]);
  const byRun = new Map<string, HiddenPlace[] | null>();
  for (const r of runs) {
    const known = r.athleteId ? places.get(r.athleteId) : undefined;
    const own = ends.get(r.id);
    byRun.set(r.id, r.athleteId && known && own ? circlesFor(key, r.athleteId, known, own, r.stops) : null);
  }
  return byRun;
}

function circlesFor(key: string, athleteId: string, places: LatLng[], ends: LatLng[], stops: LatLng[] = []): HiddenPlace[] {
  const extra = groupPlaces(ends.filter((e) => !places.some((p) => haversineM(p, e) <= GROUP_M)));
  // Apart from the ends, so that a stop never moves the circle that the run's own page draws.
  const held = [...places, ...extra];
  const more = groupPlaces(stops.filter((e) => !held.some((p) => haversineM(p, e) <= GROUP_M)));
  return [...held, ...more].map((p) => ({ place: p, circle: moved(key, athleteId, p) }));
}

/** The circle for one place. The same place gives the same circle; a small difference moves it by as little. */
export function moved(key: string, athleteId: string, p: LatLng): Circle {
  const row = Math.floor(p.lat * KM_PER_DEG);
  const kmPerDegLng = KM_PER_DEG * Math.cos(((row + 0.5) / KM_PER_DEG) * (Math.PI / 180));
  const col = Math.floor(p.lng * kmPerDegLng);
  const h = createHmac('sha256', key).update(`${athleteId}:${row}:${col}`).digest();
  const angle = (h.readUInt32BE(0) / 2 ** 32) * 2 * Math.PI;
  const km = (AREA_SHIFT_M / 1000) * Math.sqrt(h.readUInt32BE(4) / 2 ** 32);
  return { lat: p.lat + (km * Math.sin(angle)) / KM_PER_DEG, lng: p.lng + (km * Math.cos(angle)) / kmPerDegLng, r: AREA_R_M };
}

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

/** One place per group of nearby points: the point nearest the group's middle. Every point ends up within GROUP_M of a place. */
export function groupPlaces(points: LatLng[]): LatLng[] {
  let left = [...points].sort((a, b) => a.lat - b.lat || a.lng - b.lng);
  const out: LatLng[] = [];
  while (left.length) {
    const near = left.filter((p) => haversineM(left[0], p) <= GROUP_M);
    const middle = { lat: median(near.map((p) => p.lat)), lng: median(near.map((p) => p.lng)) };
    const place = near.reduce((a, b) => (haversineM(b, middle) < haversineM(a, middle) ? b : a));
    out.push(place);
    left = left.filter((p) => haversineM(place, p) > GROUP_M);
  }
  return out;
}

/** A place on the map, or null: no value, a lost fix (0,0), or a value outside the map. */
function toPoint(lat: unknown, lng: unknown): LatLng | null {
  if (lat == null || lng == null) return null;
  const p = { lat: Number(lat), lng: Number(lng) };
  return isPlace(p) ? p : null;
}

interface EndsRow { id: string; start_lat: unknown; start_lng: unknown; end_lat: unknown; end_lng: unknown }
const endsOfRow = (r: EndsRow) => [toPoint(r.start_lat, r.start_lng), toPoint(r.end_lat, r.end_lng)];
/** A stored start or end that is there and is not a point. A run with none (a treadmill) is not one of these. */
const unusable = (r: EndsRow) => (r.start_lat != null && r.start_lng != null && !toPoint(r.start_lat, r.start_lng))
  || (r.end_lat != null && r.end_lng != null && !toPoint(r.end_lat, r.end_lng));
const both = (e: Array<LatLng | null>): e is LatLng[] => e.length === 2 && e.every((p) => p !== null);

function endsOfLine(points: unknown): LatLng[] | null {
  if (!Array.isArray(points)) return null;
  const clean = (list: unknown[]) => {
    for (const p of list) {
      const at = toPoint((p as { lat?: unknown } | null)?.lat, (p as { lng?: unknown } | null)?.lng);
      if (at) return at;
    }
    return null;
  };
  const ends = [clean(points), clean([...points].reverse())];
  return both(ends) ? ends : null;
}

/** The ends of these runs by their recorded lines. A run with no usable point is left out; a failed read throws. */
async function endsByLine(db: SupabaseClient, ids: string[]): Promise<Map<string, LatLng[]>> {
  const out = new Map<string, LatLng[]>();
  for (let i = 0; i < ids.length; i += LINES_PER_READ) {
    const { data, error } = await db.from('athlete_activities').select('id, gps_points').in('id', ids.slice(i, i + LINES_PER_READ));
    if (error) throw error;
    for (const row of (data || []) as Array<{ id: string; gps_points: unknown }>) {
      const ends = endsOfLine(row.gps_points);
      if (ends) out.set(row.id, ends);
    }
  }
  return out;
}

/** Each run's own start and end. A run whose ends are not known is left out. */
async function endsOf(db: SupabaseClient, runs: AreaRun[]): Promise<Map<string, LatLng[]>> {
  const out = new Map<string, LatLng[]>();
  const ask: string[] = [];
  for (const r of runs) {
    const ends = endsOfLine(r.points);
    if (ends) out.set(r.id, ends);
    else ask.push(r.id);
  }
  if (!ask.length) return out;
  try {
    const { data, error } = await db.from('athlete_activities').select('id, start_lat, start_lng, end_lat, end_lng').in('id', ask);
    if (error) throw error;
    const bare: string[] = [];
    for (const row of (data || []) as EndsRow[]) {
      const ends = endsOfRow(row);
      if (both(ends)) out.set(row.id, ends);
      else bare.push(row.id);
    }
    if (!bare.length) return out;
    // An older import without the two columns, or a column that is not a point: the line itself says where it starts and ends.
    for (const [id, ends] of await endsByLine(db, bare)) out.set(id, ends);
  } catch (err) {
    console.error('hidden areas: the ends of a run were not read:', (err as { code?: string })?.code ?? 'error');
  }
  return out;
}

/**
 * The usual places of each runner, kept for an hour. After a failed read the older answer stays; with none, the runner is left out.
 * `fresh`: read now, and a runner whose read failed is left out.
 */
async function placesOf(db: SupabaseClient, athleteIds: string[], fresh = false): Promise<Map<string, LatLng[]>> {
  const now = Date.now();
  const ask = athleteIds.filter((id) => fresh || !(now - (history.get(id)?.at ?? -Infinity) < HISTORY_TTL_MS));
  const since = new Date(now - HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);
  const read = new Set<string>();
  const groups: string[][] = [];
  for (let i = 0; i < ask.length; i += RUNNERS_PER_READ) groups.push(ask.slice(i, i + RUNNERS_PER_READ));
  await Promise.all(groups.map(async (ids) => {
    try {
      const rows = await fetchAllRows<EndsRow & { athlete_id: string }>((from, to) => db
        .from('athlete_activities')
        .select('id, athlete_id, start_lat, start_lng, end_lat, end_lng')
        .in('athlete_id', ids)
        .gte('start_time', `${since}T00:00:00`)
        .order('id')
        .range(from, to));
      const points = new Map<string, LatLng[]>(ids.map((id) => [id, []]));
      const byLine = await endsByLine(db, rows.filter(unusable).map((r) => r.id));
      for (const row of rows) {
        for (const p of byLine.get(row.id) ?? endsOfRow(row)) if (p) points.get(row.athlete_id)?.push(p);
      }
      for (const [id, list] of points) {
        history.set(id, { places: groupPlaces(list), at: now });
        read.add(id);
      }
    } catch (err) {
      console.error('hidden areas: the usual places were not read:', (err as { code?: string })?.code ?? 'error');
    }
  }));
  const out = new Map<string, LatLng[]>();
  for (const id of athleteIds) {
    const known = history.get(id);
    if (known && (!fresh || read.has(id))) out.set(id, known.places);
  }
  return out;
}
