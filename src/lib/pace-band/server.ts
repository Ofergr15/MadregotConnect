// ── Pace band — the DB half (migration 416, flag `pace_band_setting`) ────────────────────────────
//
// Every scorer that grades a run against a plan asks `paceBandTolerancesFor` for the tolerances
// of each run's athlete. Flag off (the default) it answers the club tolerances it was handed for
// everyone, without a single extra read beyond the flag row — the scores are exactly today's.
// Flag on, it reads the athletes' packs and the stored layers and resolves each runner's band
// (resolve.ts). Contract: docs/native-contracts/pace-band.md.

import type { createServerClient } from '@/lib/supabase/server';
import type { AdherenceTolerances } from '@/lib/academy/adherence';
import { enablementRows, readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import {
  PACE_BAND_FEATURE, PACE_BAND_TABLE, bandFrom, withPaceBand,
  type BandLayers, type PaceBand, type PaceBandScope,
} from './resolve';

export type { BandLayers } from './resolve';

type Db = ReturnType<typeof createServerClient>;

/** Tolerances per run's athlete. A plain object is the same tolerances for everyone. */
export type TolerancesFor = (athleteId: string) => AdherenceTolerances;
export type TolerancesArg = AdherenceTolerances | TolerancesFor;

export function tolerancesOf(arg: TolerancesArg, athleteId: string): AdherenceTolerances {
  return typeof arg === 'function' ? arg(athleteId) : arg;
}

/** The flag, club scope (one switch for the whole club, like the other scoring changes). Fails closed; `orThrow`: not read throws. */
export async function paceBandOn(db: Db, opts: { orThrow?: boolean } = {}): Promise<boolean> {
  if (opts.orThrow) {
    const { rows, failed } = await readEnablementRows([PACE_BAND_FEATURE], db);
    if (failed) throw new Error('the pace band switch was not read');
    return resolveClubScope(PACE_BAND_FEATURE, rows ?? []);
  }
  try {
    return resolveClubScope(PACE_BAND_FEATURE, (await enablementRows(PACE_BAND_FEATURE, db)) ?? []);
  } catch {
    return false;
  }
}

/**
 * The stored layers for these packs and trainees, plus the club row. null = the table is not
 * there (416 not pasted): the caller resolves to the default for everyone.
 */
export async function readBandLayers(db: Db, packIds: string[], traineeIds: string[]): Promise<BandLayers | null> {
  const keys = ['club', ...new Set([...packIds, ...traineeIds])];
  const { data, error } = await db.from(PACE_BAND_TABLE).select('scope, scope_key, sec_per_km').in('scope_key', keys);
  if (error) {
    if (isMissingTable(error)) return null;
    throw new Error(error.message);
  }
  const out: BandLayers = { club: null, packs: new Map(), trainees: new Map() };
  for (const r of (data || []) as Array<{ scope: PaceBandScope; scope_key: string; sec_per_km: number }>) {
    const v = Number(r.sec_per_km);
    if (!Number.isFinite(v)) continue;
    if (r.scope === 'club' && r.scope_key === 'club') out.club = v;
    else if (r.scope === 'pack') out.packs.set(r.scope_key, v);
    else if (r.scope === 'trainee') out.trainees.set(r.scope_key, v);
  }
  return out;
}

async function packIdsOf(db: Db, athleteIds: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (!athleteIds.length) return out;
  const { data, error } = await db.from('athletes').select('id, group_id').in('id', athleteIds);
  if (error) throw new Error(error.message);
  for (const a of (data || []) as Array<{ id: string; group_id: string | null }>) out.set(String(a.id), a.group_id ? String(a.group_id) : null);
  return out;
}

/**
 * The tolerances to grade each of these athletes' runs with.
 *
 * Flag off → `base` for everyone (no read beyond the flag row). Flag on → `base` with `paceSec`
 * replaced by the runner's resolved band. Any read failure with the flag on falls back to the
 * default band rather than to `base`: once the owner has switched it on, a silent ±10 would be
 * the wrong answer that looks right. `orThrow`: a failed read throws instead.
 */
export async function paceBandTolerancesFor(
  db: Db, base: AdherenceTolerances, athleteIds: string[],
  /** The flag, when the caller already read it alongside its other reads (saves a round trip). */
  on?: boolean,
  opts: { orThrow?: boolean } = {},
): Promise<TolerancesFor> {
  if (!(on ?? (await paceBandOn(db, opts)))) return () => base;
  const ids = [...new Set(athleteIds.filter(Boolean))];
  let packs = new Map<string, string | null>();
  let layers: BandLayers | null = null;
  try {
    packs = await packIdsOf(db, ids);
    layers = await readBandLayers(db, [...new Set([...packs.values()].filter((p): p is string => !!p))], ids);
  } catch (e) {
    if (opts.orThrow) throw e;
    console.error('pace band read failed, grading with the default band:', e);
  }
  const cache = new Map<string, AdherenceTolerances>();
  return (athleteId: string) => {
    let t = cache.get(athleteId);
    if (!t) {
      t = withPaceBand(base, bandFrom(layers, athleteId, packs.get(athleteId) ?? null));
      cache.set(athleteId, t);
    }
    return t;
  };
}

/**
 * The same, for a list of runs whose athletes the caller does not hold yet (the batch
 * /api/plan-execution). Flag off → `base`, with no read of the runs at all.
 */
export async function paceBandTolerancesForActivities(
  db: Db, base: AdherenceTolerances, activityIds: string[], on?: boolean,
): Promise<TolerancesFor> {
  if (!activityIds.length || !(on ?? (await paceBandOn(db)))) return () => base;
  let athleteIds: string[] = [];
  try {
    const { data, error } = await db.from('athlete_activities').select('athlete_id').in('id', activityIds);
    if (error) throw new Error(error.message);
    athleteIds = ((data || []) as Array<{ athlete_id: string }>).map((r) => String(r.athlete_id));
  } catch (e) {
    console.error('pace band: run owners read failed, grading with the default band:', e);
  }
  return paceBandTolerancesFor(db, base, athleteIds, true);
}

/** One runner's band and every layer behind it — GET /api/pace-band. */
export async function effectiveBand(db: Db, athleteId: string): Promise<{
  band: PaceBand; packId: string | null; layers: { trainee: number | null; pack: number | null; club: number | null }; available: boolean;
}> {
  const packId = (await packIdsOf(db, [athleteId])).get(athleteId) ?? null;
  const layers = await readBandLayers(db, packId ? [packId] : [], [athleteId]);
  return {
    band: bandFrom(layers, athleteId, packId),
    packId,
    layers: {
      trainee: layers?.trainees.get(athleteId) ?? null,
      pack: packId ? layers?.packs.get(packId) ?? null : null,
      club: layers?.club ?? null,
    },
    available: layers !== null,
  };
}

/** Set (a number) or clear (null) one layer. 'unavailable' = 416 not pasted. */
export async function writeBandLayer(
  db: Db, scope: PaceBandScope, scopeKey: string, secPerKm: number | null, by: string | null,
): Promise<'ok' | 'unavailable'> {
  const q = secPerKm === null
    ? db.from(PACE_BAND_TABLE).delete().eq('scope', scope).eq('scope_key', scopeKey)
    : db.from(PACE_BAND_TABLE).upsert(
      { scope, scope_key: scopeKey, sec_per_km: secPerKm, updated_by: by, updated_at: new Date().toISOString() },
      { onConflict: 'scope,scope_key' },
    );
  const { error } = await q;
  if (error) {
    if (isMissingTable(error)) return 'unavailable';
    throw new Error(error.message);
  }
  return 'ok';
}
