/**
 * S4c — club records + podium read the official time (behind `race_results_v2`, default off).
 * race_results (163, the champions table) holds staff-approved official times by the run they were set on;
 * a records entry set on such a run, in the bucket of the race's own distance, reads the official time.
 * Kept apart from lib/records/server.ts so the records routes stay unchanged with the flag off.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ClubRecordEntry } from '@/lib/prs/club-records';
import { isFeatureEnabled } from '@/lib/features/server';
import { RECORD_BUCKET, withOfficialRecordTimes, type OfficialRecordTime } from './match';

/** activity id → { bucket, official seconds }. Empty pre-163 or on any read error: the table then reads the watch, as before. */
export async function officialRecordTimes(db: SupabaseClient): Promise<Map<string, OfficialRecordTime>> {
  try {
    const { data, error } = await db.from('race_results').select('activity_id, distance, seconds').is('deleted_at', null).not('activity_id', 'is', null);
    if (error) return new Map();
    const out = new Map<string, OfficialRecordTime>();
    for (const r of (data || []) as Array<{ activity_id: string; distance: string; seconds: number }>) {
      const bucket = RECORD_BUCKET[r.distance];
      if (bucket && Number(r.seconds) > 0) out.set(String(r.activity_id), { bucket, seconds: Math.round(Number(r.seconds)) });
    }
    return out;
  } catch {
    return new Map();
  }
}

/** The snapshot's buckets with the official time on each run that has one. Unchanged (same object) when there are none. */
export function withOfficialBuckets<S extends { buckets: Array<{ key: string; entries: ClubRecordEntry[] }> }>(snapshot: S, times: Map<string, OfficialRecordTime>): S {
  if (!times.size) return snapshot;
  return { ...snapshot, buckets: snapshot.buckets.map((b) => ({ ...b, entries: withOfficialRecordTimes(b.key, b.entries, times) })) };
}

/** The official times when `race_results_v2` is on for this caller; an empty map when off or on any failure. */
export async function officialRecordTimesFor(db: SupabaseClient, athleteId: string | null | undefined): Promise<Map<string, OfficialRecordTime>> {
  try {
    return (await isFeatureEnabled('race_results_v2', athleteId, db)) ? await officialRecordTimes(db) : new Map();
  } catch {
    return new Map();
  }
}
