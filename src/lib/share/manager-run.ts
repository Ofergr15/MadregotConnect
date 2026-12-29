import type { SupabaseClient } from '@supabase/supabase-js';
import { TWIN_START_MS } from '@/lib/academy/twins';
import { MASKED_STATS, parseHiddenStats, type MaskedStat } from '@/lib/activities/hidden-stats';
import { displaySplits } from '@/lib/activities/km-splits';
import { isRunType } from '@/lib/activities/sport';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { errorCode } from '@/lib/errors/swallowed';
import { audienceGroupOf } from '@/lib/feed/audience';
import { toLapBands, toRoute } from '@/lib/feed/project';
import { normalizeStoredLaps } from '@/lib/garmin/laps';
import { ageOn } from '@/lib/health-declaration/rules';
import { localizeDefaultName } from '@/lib/share/default-name';
import { loadPictureLine } from '@/lib/share/picture-route';
import { segmentsFromSteps, type SegmentKind } from '@/lib/share/plan-segments';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';

/**
 * A runner's run as a manager may share it (switch `manager_share_run`, off; GET /api/activities/[id]/share): the run, and nothing
 * about who ran it.
 *
 * - The answer is written out field by field below, each one a number, a day or one of our own words. Nothing is copied from a row, so
 *   a new column never reaches it. The run's own name and text are not read at all.
 * - What the runner chose stays: a hidden number (on this run, on a second recording of it, or by default) is null, and a run that is
 *   not open to the whole club is not shared.
 * - Not shared either: a runner under 21 or with no birth date, one who is not an active member, and whatever could not be read.
 *   Every one of these is the same null, so the caller can't tell them apart.
 */
export type ManagerRunKind = 'run' | 'trail' | 'track' | 'treadmill';

export interface ManagerRunShare {
  kind: ManagerRunKind;
  title: { he: string; en: string };
  /** The day only: YYYY-MM-DD. */
  date: string;
  /** Metres. */
  distance: number;
  /** Seconds. Null with a hidden pace: the time beside the distance is the pace. */
  duration: number | null;
  movingDuration: number | null;
  /** Seconds per kilometre. */
  averagePace: number | null;
  averageHr: number | null;
  maxHr: number | null;
  calories: number | null;
  elevationGain: number | null;
  /** Seconds per kilometre, one for each kilometre. */
  paceBands: number[] | null;
  lapBands: Array<{ m: number; pace: number; hr?: number }> | null;
  stepBands: Array<{ m: number; pace: number; kind: SegmentKind; hr?: number }> | null;
  /** Already without its start and finish, for a picture: drawn as it is. */
  route: Array<{ lat: number; lng: number }> | null;
}

const RUN_COLUMNS = 'id, athlete_id, activity_type, start_time, distance, duration, moving_duration, average_pace, average_hr, max_hr, calories, elevation_gain, splits, laps, gps_points';
const RUNNER_COLUMNS = 'id, status, approved, removed_at, birth_date, default_hidden_fields';

interface RunRow {
  id: string; athlete_id: string | null; activity_type: string | null; start_time: string | null;
  distance: unknown; duration: unknown; moving_duration: unknown; average_pace: unknown; average_hr: unknown; max_hr: unknown;
  calories: unknown; elevation_gain: unknown; splits: unknown; laps: unknown; gps_points: unknown;
}
interface RunnerRow {
  id: string; status: string | null; approved: boolean | null; removed_at: string | null; birth_date: string | null;
  default_hidden_fields: unknown; is_youth?: boolean | null;
}
interface CardRow { activity_id: string; visibility: unknown; payload: unknown; deleted_at: string | null }

const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** A stored list of hidden stats. One that is not a list hides everything. */
const hiddenIn = (raw: unknown): Iterable<MaskedStat> => (raw == null ? [] : Array.isArray(raw) ? parseHiddenStats(raw) : MASKED_STATS);

function mayShareRunner(p: RunnerRow | null, today: string): boolean {
  if (!p || p.status !== 'active' || p.approved === false || p.removed_at) return false;
  return ageOn(p.birth_date, today) !== null && !isUnder21({ birth_date: p.birth_date, is_youth: p.is_youth }, today);
}

async function readRunner(db: SupabaseClient, id: string): Promise<RunnerRow | null> {
  const read = (cols: string) => db.from('athletes').select(cols).eq('id', id).maybeSingle();
  let res = await read(`${RUNNER_COLUMNS}, is_youth`);
  // Before migration 414 nobody is marked; the birth date still decides.
  if (res.error && isMissingColumn(res.error, 'is_youth')) res = await read(RUNNER_COLUMNS);
  if (res.error) throw res.error;
  return res.data as unknown as RunnerRow | null;
}

/** The feed cards of this run and of a second recording of it (Garmin and Strava): the runner may have chosen on either. */
async function readCards(db: SupabaseClient, run: { id: string; athleteId: string; at: number }): Promise<CardRow[]> {
  const near = (ms: number) => new Date(run.at + ms).toISOString();
  const { data: copies, error } = await db.from('athlete_activities').select('id').eq('athlete_id', run.athleteId)
    .gte('start_time', near(-TWIN_START_MS)).lte('start_time', near(TWIN_START_MS));
  if (error) throw error;
  const ids = new Set([run.id, ...((copies ?? []) as Array<{ id: string }>).map((c) => c.id)]);
  const cards = await db.from('feed_items').select('activity_id, visibility, payload, deleted_at').in('activity_id', [...ids]);
  if (cards.error) throw cards.error;
  return (cards.data ?? []) as CardRow[];
}

/** What is hidden, or null: the run is not open to the whole club, or its card is gone. */
function hiddenByCards(cards: CardRow[], runId: string): Set<MaskedStat> | null {
  if (!cards.some((c) => c.activity_id === runId && !c.deleted_at)) return null;
  const hidden = new Set<MaskedStat>();
  for (const c of cards) {
    if (c.visibility !== 'club' || audienceGroupOf(c.payload)) return null;
    for (const k of hiddenIn((c.payload as { hiddenFields?: unknown } | null)?.hiddenFields)) hidden.add(k);
  }
  return hidden;
}

/** The line cut by the runner's areas (`route_area_cut`). With that switch off, or when anything fails on the way: no line. */
async function pictureLine(db: SupabaseClient, run: RunRow, athleteId: string): Promise<ManagerRunShare['route']> {
  try {
    const points = toRoute(run.gps_points);
    if (!points) return null;
    const cut = await loadPictureLine(db, [{ id: run.id, athleteId, points }]);
    const line = cut?.(run.id, points);
    return line && line.length > 1 ? line.map(({ lat, lng }) => ({ lat, lng })) : null;
  } catch {
    return null;
  }
}

const KIND_NAME: Record<ManagerRunKind, string> = {
  run: 'Running', trail: 'Trail Running', track: 'Track Running', treadmill: 'Treadmill Running',
};
function kindOfRun(type: string | null): ManagerRunKind {
  const t = (type ?? '').toLowerCase();
  if (t.startsWith('trail')) return 'trail';
  if (t.startsWith('track')) return 'track';
  return t.startsWith('treadmill') || t.startsWith('indoor') ? 'treadmill' : 'run';
}

function shareOf(run: RunRow, date: string, hidden: ReadonlySet<MaskedStat>, route: ManagerRunShare['route']): ManagerRunShare {
  const pace = !hidden.has('pace');
  const hr = !hidden.has('heart_rate');
  const kind = kindOfRun(run.activity_type);
  const name = KIND_NAME[kind];
  const beat = (b: { hr?: number }) => (hr && b.hr != null ? { hr: b.hr } : {});
  const kms = displaySplits(run.splits, run.laps).map((s) => s.averagePace).filter((p) => Number.isFinite(p) && p > 0);
  const laps = pace ? toLapBands(run.laps) : null;
  const steps = pace ? segmentsFromSteps(normalizeStoredLaps(run.laps), null) : null;
  return {
    kind,
    title: { he: localizeDefaultName(name, 'he'), en: name },
    date,
    distance: num(run.distance) ?? 0,
    duration: pace ? num(run.duration) : null,
    movingDuration: pace ? num(run.moving_duration) : null,
    averagePace: pace ? num(run.average_pace) : null,
    averageHr: hr ? num(run.average_hr) : null,
    maxHr: hr ? num(run.max_hr) : null,
    calories: hidden.has('calories') ? null : num(run.calories),
    elevationGain: num(run.elevation_gain),
    paceBands: pace && kms.length > 1 ? kms : null,
    lapBands: laps?.map((b) => ({ m: b.m, pace: b.pace, ...beat(b) })) ?? null,
    stepBands: steps?.map((b) => ({ m: b.m, pace: b.pace, kind: b.kind, ...beat(b) })) ?? null,
    route,
  };
}

/** The run to share, or null: it may not be shared, there is no such run, or something was not read. Never throws. */
export async function managerRunShare(db: SupabaseClient, activityId: string): Promise<ManagerRunShare | null> {
  try {
    const { data, error } = await db.from('athlete_activities').select(RUN_COLUMNS).eq('id', activityId).maybeSingle();
    if (error) throw error;
    const run = data as unknown as RunRow | null;
    const start = run?.start_time ?? '';
    const date = /^\d{4}-\d{2}-\d{2}/.exec(start)?.[0];
    const at = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(start) ? start : `${start}Z`);
    if (!run?.athlete_id || !date || !Number.isFinite(at) || !isRunType(run.activity_type)) return null;
    const athleteId = run.athlete_id;
    const [runner, cards] = await Promise.all([readRunner(db, athleteId), readCards(db, { id: run.id, athleteId, at })]);
    const hidden = hiddenByCards(cards, run.id);
    if (!runner || !mayShareRunner(runner, israelToday()) || !hidden) return null;
    for (const k of hiddenIn(runner.default_hidden_fields)) hidden.add(k);
    return shareOf(run, date, hidden, await pictureLine(db, run, athleteId));
  } catch (err) {
    console.error('[manager-run-share] not read', errorCode(err));
    return null;
  }
}
