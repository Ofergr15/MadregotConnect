/**
 * The three kinds of pace a coach's pace update moves (lib/academy/coach-tools.ts), and the
 * one rule for which kind a pace is. Free of server code so both the workout book (book-steps.ts,
 * the screens) and the coach tools (the stored weeks, the send) classify and shift a pace
 * with the SAME function — the number a coach sees is the number the watch gets.
 */

/** The book's colour split, the mockup's own: easy below 88% of threshold speed, tempo to 103%, fast above. */
export function toneOfPct(pct: number): 'e' | 't' | 'f' {
  if (pct < 88) return 'e';
  if (pct <= 103) return 't';
  return 'f';
}

import { ZONE_INTENSITY, resolveIntensity, zoneCentrePace, zoneOfPace } from './library';

export type PaceKind = 'reps' | 'tempo' | 'easy';
export const PACE_KINDS: readonly PaceKind[] = ['reps', 'tempo', 'easy'];

/**
 * Sec/km per kind. Negative = faster. A missing kind is 0. `zones`: the coach's manual pace for
 * a named zone (library.ts ZONE_INTENSITY), ABSOLUTE sec/km — the strongest rule there is
 * (Ofer, 2026-10-20: manual zone > test > coach baseline > band). A pace in an overridden zone
 * moves by that zone's override; the kinds only move the zones nobody set by hand.
 */
export type PaceAdjust = Partial<Record<PaceKind, number>> & { zones?: ZoneOverrides };
export type ZoneOverrides = Partial<Record<string, number>>;

/** The shift (sec/km) a zone override gives a pace centred at `centreSec`, or null for none. */
export function zoneShift(centreSec: number, thresholdSec: number, zones: ZoneOverrides | null | undefined): number | null {
  if (!zones || !(thresholdSec > 0) || !(centreSec > 0)) return null;
  const z = zoneOfPace(centreSec, thresholdSec);
  const set = z ? zones[z] : undefined;
  const mid = z ? zoneCentrePace(thresholdSec, z) : null;
  return typeof set === 'number' && set > 0 && mid ? Math.round(set - mid) : null;
}

export function paceKindOfPct(pct: number): PaceKind {
  const tone = toneOfPct(pct);
  return tone === 'f' ? 'reps' : tone === 't' ? 'tempo' : 'easy';
}

/** The kind of a pace (the centre of its band, sec/km) for a trainee with this threshold. */
export function paceKindOf(paceSec: number, thresholdSec: number): PaceKind {
  return paceKindOfPct((thresholdSec / paceSec) * 100);
}

/** How far the update in force moves a pace whose band centres on `centreSec`. */
export function kindShift(centreSec: number, thresholdSec: number, adjust: PaceAdjust | null | undefined): number {
  if (!adjust || !(thresholdSec > 0) || !(centreSec > 0)) return 0;
  const byZone = zoneShift(centreSec, thresholdSec, adjust.zones);
  if (byZone != null) return byZone;
  return Math.round(adjust[paceKindOf(centreSec, thresholdSec)] ?? 0);
}

/**
 * How far `applied` moved a stored band, from where it is now. An update can carry a pace over the line between two kinds
 * (threshold 4:30, tempo -10: 4:20 is a reps pace), so the kind is not read off the pace as it stands: every move whose
 * pace before it would really have been moved that way is weighed.
 *   - one: that one;
 *   - a band that is the step's own zone before the move: that one;
 *   - of the moves whose pace before them is in the step's zone: "not moved" if it is one of them, else that move;
 *   - a zone set by hand can have moved it: that one, so a pace that already has it stays when another update comes;
 *   - "not moved": a coach's typed pace near the line between two kinds, on a step with no zone, stays as typed;
 *   - else the nearest to the step's zone, and with no zone the pace as it stands.
 */
export function appliedShift(band: { min: number; max: number }, thresholdSec: number, applied: PaceAdjust | null | undefined, zone?: string | null): number {
  const now = (band.min + band.max) / 2;
  if (!applied || !(thresholdSec > 0) || !(now > 0)) return 0;
  const byHand = Object.entries(applied.zones ?? {}).flatMap(([z, set]) => { const mid = zoneCentrePace(thresholdSec, z); return typeof set === 'number' && set > 0 && mid ? [Math.round(set - mid)] : []; });
  const moves = new Set([0, ...PACE_KINDS.map((k) => Math.round(applied[k] ?? 0)), ...byHand]);
  const fits = [...moves].filter((by) => now - by > 0 && kindShift(now - by, thresholdSec, applied) === by);
  if (fits.length === 1) return fits[0]!;
  const own = zone ? ZONE_INTENSITY[zone] : undefined;
  const pure = own && resolveIntensity(thresholdSec, own);
  // A copy to another threshold rounds each end again, so the zone's own band is known by its ends and its middle, not to the second.
  const isPure = (by: number) => !!pure && Math.abs(band.min - by - pure.min) <= 2 && Math.abs(band.max - by - pure.max) <= 2
    && Math.abs(now - by - (pure.min + pure.max) / 2) <= 1;
  const off = (by: number) => (own ? Math.abs((own.fastPct + own.slowPct) / 2 - (thresholdSec / (now - by)) * 100) : 0);
  const nearest = (of: number[]) => of.reduce<number | undefined>((x, y) => (x === undefined || off(y) < off(x) ? y : x), undefined);
  const inZone = own ? fits.filter((by) => zoneOfPace(now - by, thresholdSec) === zone) : [];
  return fits.find(isPure)
    ?? (inZone.includes(0) ? 0 : nearest(inZone))
    ?? fits.find((by) => zoneShift(now - by, thresholdSec, applied.zones) === by)
    ?? fits.find((by) => by === 0)
    ?? (own ? nearest(fits) : undefined)
    ?? kindShift(now, thresholdSec, applied);
}

/**
 * The inverse: the pace before the update that comes out at `shownSec` after it. Tries each
 * kind's shift and keeps the one whose unshifted pace really is that kind; none fits (only at
 * a kind boundary) → the pace as given.
 */
export function unshiftPace(shownSec: number, thresholdSec: number, adjust: PaceAdjust | null | undefined): number {
  if (!adjust || !(thresholdSec > 0)) return shownSec;
  for (const [z, set] of Object.entries(adjust.zones ?? {})) {
    const mid = zoneCentrePace(thresholdSec, z);
    if (typeof set !== 'number' || !mid) continue;
    const base = shownSec - (set - mid);
    if (base > 0 && zoneOfPace(base, thresholdSec) === z) return base;
  }
  for (const k of PACE_KINDS) {
    const by = Math.round(adjust[k] ?? 0);
    const base = shownSec - by;
    if (base > 0 && paceKindOf(base, thresholdSec) === k) return base;
  }
  return shownSec;
}
