import type { createServerClient } from '@/lib/supabase/server';
import { keptCopies } from '@/lib/academy/twins';
import { isRunType } from '@/lib/activities/sport';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { activityLocalDateStr, addDaysToDateStr, israelToday } from '@/lib/utils';
import { readOwnMaxHr } from '@/lib/wellness/max-hr';

type Db = ReturnType<typeof createServerClient>;

/** "הנתונים שלי": the athlete's own max heart rate, zones, VO2 series and pace ranges. Own numbers only. */
export const MAX_HR_MIN = 120;
export const MAX_HR_MAX = 230;
export const VO2_DAYS = 365;
export const PACE_DAYS = 90;
export const PACE_MIN_RUNS = 10;
export const PACE_MIN_KM = 3;

export interface HrZone { zone: 1 | 2 | 3 | 4 | 5; fromBpm: number; toBpm: number; fromPct: number; toPct: number }
export interface PaceRange { fromSecPerKm: number; toSecPerKm: number }
export interface MyData {
  maxHr: { profileBpm: number | null; observedBpm: number | null; effectiveBpm: number | null; source: 'profile' | 'observed' | null };
  /** Five zones as a share of the effective max HR (50-60-70-80-90-100%). Null without one. */
  zones: HrZone[] | null;
  /** One point a day (the day's latest reading), oldest first. Garmin's VO2max, stored on the run. */
  vo2max: { latest: number | null; series: Array<{ date: string; value: number }> };
  /** From the runs of the last PACE_DAYS: easy = slowest third, steady = middle third, fast = quickest third. Null with too few runs. */
  paceRanges: { runs: number; easy: PaceRange; steady: PaceRange; fast: PaceRange } | null;
}

const PCTS = [50, 60, 70, 80, 90, 100] as const;
export function hrZones(maxBpm: number | null): HrZone[] | null {
  if (!maxBpm || maxBpm < MAX_HR_MIN || maxBpm > MAX_HR_MAX) return null;
  return ([1, 2, 3, 4, 5] as const).map((zone, i) => ({
    zone, fromPct: PCTS[i], toPct: PCTS[i + 1],
    fromBpm: Math.round((maxBpm * PCTS[i]) / 100), toBpm: Math.round((maxBpm * PCTS[i + 1]) / 100),
  }));
}

/** Tertiles of the average paces (sec/km). Null under PACE_MIN_RUNS runs. */
export function paceRangesOf(paces: number[]): MyData['paceRanges'] {
  const p = paces.filter((x) => Number.isFinite(x) && x > 150 && x < 900).sort((a, b) => a - b);
  if (p.length < PACE_MIN_RUNS) return null;
  const at = (q: number) => Math.round(p[Math.min(p.length - 1, Math.max(0, Math.round(q * (p.length - 1))))]);
  const [lo, a, b, hi] = [at(0), at(1 / 3), at(2 / 3), at(1)];
  return { runs: p.length, fast: { fromSecPerKm: lo, toSecPerKm: a }, steady: { fromSecPerKm: a, toSecPerKm: b }, easy: { fromSecPerKm: b, toSecPerKm: hi } };
}

interface Row { id: string; start_time: string; distance: number | null; duration: number | null; average_pace: number | null; vo2max: number | null; activity_type: string | null; source: string | null }

/** Throws when the runs cannot be read (never a zero); the max HR reads never throw. */
export async function loadMyData(db: Db, athleteId: string, now?: Date): Promise<MyData> {
  const today = israelToday(now);
  const since = `${addDaysToDateStr(today, -VO2_DAYS)}T00:00:00Z`;
  const [mx, rows] = await Promise.all([
    readOwnMaxHr(db as never, athleteId, now),
    fetchAllRows<Row>((a, b) => db.from('athlete_activities')
      .select('id, start_time, distance, duration, average_pace, vo2max, activity_type, source')
      .eq('athlete_id', athleteId).gte('start_time', since).order('id').range(a, b)),
  ]);
  const copies = keptCopies(rows);
  const kept = rows.filter((r) => !copies.has(r.id));
  const byDay = new Map<string, { at: string; v: number }>();
  for (const r of kept) {
    const v = Number(r.vo2max);
    if (!(v > 10 && v < 100)) continue;
    const d = activityLocalDateStr(r.start_time);
    if (!byDay.has(d) || r.start_time > byDay.get(d)!.at) byDay.set(d, { at: r.start_time, v });
  }
  const series = [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([date, x]) => ({ date, value: Math.round(x.v * 10) / 10 }));
  const paceSince = addDaysToDateStr(today, -PACE_DAYS);
  const paces = kept
    .filter((r) => isRunType(r.activity_type) && Number(r.distance) >= PACE_MIN_KM * 1000 && activityLocalDateStr(r.start_time) >= paceSince)
    .map((r) => Number(r.average_pace));
  const effectiveBpm = mx.profileBpm ?? mx.observedBpm;
  return {
    maxHr: { ...mx, effectiveBpm, source: mx.profileBpm != null ? 'profile' : mx.observedBpm != null ? 'observed' : null },
    zones: hrZones(effectiveBpm),
    vo2max: { latest: series.at(-1)?.value ?? null, series },
    paceRanges: paceRangesOf(paces),
  };
}
