/**
 * SPECTATOR FAST PATH for the live board (round 8, task 218; Valencia 2026-12-06).
 *
 * liveBoard() runs ~9 queries per call, and every fan polls every 30 s. Almost all of it is the
 * same for every fan: the runners, their splits, the pace groups. Only four things depend on WHO
 * is asking: their own row (isSelf / liveTrack), an opted-out runner seeing themselves, and the
 * map positions (only for a member who opted in to the map, only inside the race window).
 *
 * So for a SPECTATOR — a viewer who is not on the board themselves — the board is:
 *   one shared snapshot per event, built at most once per SNAPSHOT_TTL_MS per instance
 *   (single-flight: a burst of fans waits on the same build), holding the viewer-independent
 *   board (liveBoard with no viewer: opted-out runners absent, no positions), the race_positions
 *   rows and the map-opt-in ids; then an in-memory projection for the viewer (zero queries).
 * A runner on the board (they get their own row and LiveTrack state) takes the normal liveBoard().
 *
 * Privacy holds as on the full path: the snapshot never contains an opted-out runner or anything
 * per-viewer; positions are attached only for a map viewer, only while the window is open, never
 * for an opted-out runner (absent anyway). Cost: a stop-sharing or a new position can take up to
 * SNAPSHOT_TTL_MS to show — the same order as the page's own poll.
 *
 * Why not a public CDN cache: the response differs by viewer (map opt-in) and is member-gated, so
 * a shared edge cache would hand one member's view to another. The route sends
 * `Cache-Control: private, max-age=5` instead (the browser and a native client keep it 5 s).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { liveBoard, type BoardRunner } from './server';
import { raceWindowOpen } from './phone';
import { estimatedMetres, measuredEtaSec, readRacePositions } from './gap-fill';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export const SNAPSHOT_TTL_MS = 5_000;
export const SPECTATOR_CACHE_CONTROL = 'private, max-age=5';

type Board = Awaited<ReturnType<typeof liveBoard>>;
type PositionRow = Awaited<ReturnType<typeof readRacePositions>>[number];
export interface Snapshot {
  builtAt: number;
  board: Board;
  /** Everyone on the board, opted out or not — they take the full path. */
  entrantIds: Set<string>;
  mapViewerIds: Set<string>;
  window: { active: boolean; poll_from: string | null; poll_to: string | null } | null;
  positions: PositionRow[];
}

const cache = new Map<string, { snap?: Snapshot; building?: Promise<Snapshot> }>();
/** For tests: how many snapshots were built (each is a fixed handful of queries). */
export const snapshotStats = { builds: 0 };
export function resetSpectatorCache(): void { cache.clear(); snapshotStats.builds = 0; }
/**
 * A runner just opted out (task 302): drop this event's shared snapshot so no spectator is served
 * their name from it. A build already in flight writes into the dropped slot and is never served again.
 */
export function forgetSpectatorSnapshot(eventId: string): void { cache.delete(eventId); }

async function build(db: Db, eventId: string, nowMs: number): Promise<Snapshot> {
  snapshotStats.builds++;
  // Each query is started inside an async thunk, so a client that throws synchronously (a dropped
  // connection) rejects that one promise and Promise.all still owns every sibling — no sibling
  // (e.g. liveBoard's) is left as an unhandled rejection.
  const [board, { data: entries }, { data: viewers }, { data: cfg }, pos] = await Promise.all([
    (async () => liveBoard(db, eventId, null, nowMs))(),
    (async () => db.from('race_entries').select('athlete_id').eq('event_id', eventId))(),
    (async () => db.from('race_map_viewers').select('athlete_id').eq('event_id', eventId))(),
    (async () => db.from('race_live_config').select('active, poll_from, poll_to').eq('event_id', eventId).maybeSingle())(),
    // The same read as liveBoard (gap-fill columns when 365/384 are applied), so a fan's position matches a runner's view.
    (async () => readRacePositions(db, eventId))(),
  ]);
  return {
    builtAt: nowMs,
    board,
    entrantIds: new Set(((entries || []) as Array<{ athlete_id: string }>).map((e) => String(e.athlete_id))),
    mapViewerIds: new Set(((viewers || []) as Array<{ athlete_id: string }>).map((v) => String(v.athlete_id))),
    window: cfg ? { active: !!cfg.active, poll_from: cfg.poll_from ?? null, poll_to: cfg.poll_to ?? null } : null,
    positions: pos,
  };
}

/** The shared snapshot, at most SNAPSHOT_TTL_MS old; one build in flight per event. */
export async function sharedSnapshot(db: Db, eventId: string, nowMs = Date.now()): Promise<Snapshot> {
  const slot = cache.get(eventId) ?? {};
  cache.set(eventId, slot);
  if (slot.snap && nowMs - slot.snap.builtAt < SNAPSHOT_TTL_MS && nowMs >= slot.snap.builtAt) return slot.snap;
  if (!slot.building) {
    slot.building = build(db, eventId, nowMs)
      .then((s) => { slot.snap = s; return s; })
      .finally(() => { slot.building = undefined; });
  }
  return slot.building;
}

/** The viewer's board from a snapshot: map positions for a map viewer inside the window, nothing else differs. */
export function projectForSpectator(snap: Snapshot, viewerId: string | null, nowMs: number): Board {
  const mapOn = !!viewerId && snap.mapViewerIds.has(viewerId);
  const showPositions = mapOn && raceWindowOpen(snap.window, nowMs);
  const posOf = new Map(snap.positions.map((p) => [String(p.athlete_id), p]));
  const runners: BoardRunner[] = snap.board.runners.map((r) => {
    const pr = showPositions ? posOf.get(r.athleteId) : undefined;
    return {
      ...r,
      isSelf: false,
      liveTrack: null,
      position: pr ? { lat: pr.lat, lon: pr.lon, distanceM: pr.distance_m, elapsedSec: pr.elapsed_sec ?? null, etaSec: measuredEtaSec(pr), estimatedM: estimatedMetres(pr), at: pr.at } : null,
    };
  });
  return { ...snap.board, runners, mapOptIn: mapOn };
}

/**
 * The board for a spectator from the shared snapshot, or null when the viewer is on the board
 * themselves (the caller then builds the full per-viewer board).
 */
export async function spectatorBoard(db: Db, eventId: string, viewerId: string | null, nowMs = Date.now()): Promise<Board | null> {
  const snap = await sharedSnapshot(db, eventId, nowMs);
  if (viewerId && snap.entrantIds.has(viewerId)) return null;
  return projectForSpectator(snap, viewerId, nowMs);
}
