// ── Pace band as a setting (owner decision 13.12, flag `pace_band_setting`, default off) ──────────
//
// The pace band is how far a run's pace may sit from the plan's target and still count as on
// target. Flag off: one club-wide number, academy_settings.tolerances.paceSec (default ±10,
// lib/academy/adherence.ts DEFAULT_TOLERANCES) — exactly as before. Flag on: resolved per runner,
// the most specific layer wins:
//
//   trainee (their coach sets it) > pack (the pack leader sets it) > club (an admin sets it) > 2
//
// Pure: no DB, no flag. lib/pace-band/server.ts reads the rows (migration 416) and the flag.
// Contract: docs/native-contracts/pace-band.md.

import type { AdherenceTolerances } from '@/lib/academy/adherence';

export const PACE_BAND_FEATURE = 'pace_band_setting' as const;
export const PACE_BAND_TABLE = 'pace_band_settings';

/** The band when no layer is set (owner 13.12: ±2 s/km; was ±10 club-wide). */
export const DEFAULT_PACE_BAND_SEC = 2;
/** The widest band a layer may store (the migration's CHECK says the same). */
export const MAX_PACE_BAND_SEC = 30;

export type PaceBandScope = 'club' | 'pack' | 'trainee';
export type PaceBandSource = PaceBandScope | 'default';

export interface PaceBand { secPerKm: number; source: PaceBandSource }

/** A layer's stored value: a number, or null / undefined when that layer is not set. */
type Layer = number | null | undefined;

const isSet = (v: Layer): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * The band that applies to one runner, and the layer it came from. Most specific wins; a layer
 * that is not set (null / undefined / not a finite non-negative number) is skipped. 0 is a real
 * setting ("exactly the target"), not "unset".
 */
export function resolvePaceBand(trainee: Layer, pack: Layer, club: Layer): PaceBand {
  if (isSet(trainee)) return { secPerKm: trainee, source: 'trainee' };
  if (isSet(pack)) return { secPerKm: pack, source: 'pack' };
  if (isSet(club)) return { secPerKm: club, source: 'club' };
  return { secPerKm: DEFAULT_PACE_BAND_SEC, source: 'default' };
}

/** The stored layers, keyed for lookup (lib/pace-band/server.ts readBandLayers). */
export interface BandLayers {
  club: number | null;
  packs: Map<string, number>;
  trainees: Map<string, number>;
}

/** One runner's band from the stored layers (null layers = 416 not pasted → the default). */
export function bandFrom(layers: BandLayers | null, athleteId: string, packId: string | null): PaceBand {
  return resolvePaceBand(
    layers?.trainees.get(athleteId),
    packId ? layers?.packs.get(packId) : null,
    layers?.club,
  );
}

/**
 * The body of a PUT: `{ secPerKm: 0..30 }` sets the layer, `{ secPerKm: null }` clears it.
 * A whole number only — the engines compare seconds, and a half second would print as a lie.
 * Returns undefined for anything else (→ 400).
 */
export function parseBandBody(body: unknown): { secPerKm: number | null } | undefined {
  if (!body || typeof body !== 'object' || !('secPerKm' in body)) return undefined;
  const v = (body as { secPerKm: unknown }).secPerKm;
  if (v === null) return { secPerKm: null };
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_PACE_BAND_SEC) return undefined;
  return { secPerKm: v };
}

/** The club tolerances with the pace part swapped for a resolved band. Distance / duration / HR unchanged. */
export function withPaceBand(base: AdherenceTolerances, band: PaceBand): AdherenceTolerances {
  return { ...base, paceSec: band.secPerKm };
}

// ── Who may write which layer — pure, so the gates are tested without a DB ────────────────────────

export interface BandWriter {
  isSuperUser: boolean;
  isStaff: boolean;
  athleteId: string | null;
  role?: string | null;
  roles?: string[];
  viewingAsBy?: string;
}

const hasRole = (c: BandWriter, role: string) => c.role === role || !!c.roles?.includes(role);

/** Club layer: an admin (the owner included). A coach is staff but not admin → no. */
export function mayWriteClubBand(c: BandWriter): boolean {
  return c.isSuperUser || hasRole(c, 'admin');
}

/** Pack layer: a leader of THAT pack, or staff. */
export function mayWritePackBand(c: BandWriter, leaderIds: readonly string[]): boolean {
  if (c.isSuperUser || c.isStaff) return true;
  return !!c.athleteId && leaderIds.includes(c.athleteId);
}

/**
 * Trainee layer (ROLE-AUDIT S4 / role sweep M9, 22.12): the academy's manager line — the owner, an
 * admin (primary or extra role), an `academy_manager` — or one of THIS trainee's paired coaches who
 * holds the `academy_coach` role. Nobody else: not a club `coach` (staff, but the academy is not
 * theirs — iOS reaches the trainee editor only from the academy screens, which a club coach does
 * not see, and the admin overrides list), not an academy coach of another trainee, not a pack
 * leader, not a runner, and not the trainee themself.
 *
 * Why the pairing alone is not enough: `mayCoach` / `requireTraineeAccess` accept any paired id,
 * so a club coach who somehow sits in the pair rows would pass. The role check closes that too —
 * the most restrictive line iOS draws (CoachToolsRoles.seesAcademy: admin, academy_manager,
 * academy_coach). `traineeId` keeps a self-pair (bad data) from letting a trainee write their own.
 */
export function mayWriteTraineeBand(c: BandWriter, traineeCoachIds: readonly string[], traineeId?: string): boolean {
  if (isTraineeBandManager(c)) return true;
  if (!hasRole(c, 'academy_coach') || !c.athleteId) return false;
  if (traineeId && c.athleteId === traineeId) return false;
  return traineeCoachIds.includes(c.athleteId);
}

/** The callers who may write (and read) any trainee's band without a pairing lookup. */
export function isTraineeBandManager(c: BandWriter): boolean {
  return c.isSuperUser || hasRole(c, 'admin') || hasRole(c, 'academy_manager');
}
