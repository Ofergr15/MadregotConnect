// ═════════════════════════════════════════════════════════════════════════════
// WHO IS COMING, PER PACK — the feed's "next session" card (feed redesign
// 2026-10-12): one row per pack with the faces, yours first, and one tap to join.
//
// A row's pack is the label the member picked ("דבוקה 2"); a bare "yes" from a
// notification button has no label, so it counts in the member's own pack.
// ═════════════════════════════════════════════════════════════════════════════

import { addDaysToDateStr } from '@/lib/utils';

export interface LineupRow {
  athlete_id: string;
  attending: boolean;
  group_label: string | null;
  name: string | null;
  avatar_url: string | null;
  /** The member's own pack index (0..3) from their group, or -1. */
  home: number;
}
export interface LineupFace { id: string; name: string; avatarUrl: string | null }
export interface LineupPack { index: number; count: number; faces: LineupFace[] }
export interface Lineup { total: number; packs: LineupPack[]; mine: { attending: boolean; index: number } | null }

/** "דבוקה 2" / "2" → 1. Anything else → null. */
export function packIndexFromLabel(label: string | null | undefined): number | null {
  const m = (label || '').match(/([1-4])\s*$/);
  return m ? Number(m[1]) - 1 : null;
}

/** Packs 1 to 3 always have a row; the fourth has one when somebody in it is coming, or the viewer is in it. */
const PACKS = 3, FOURTH = 3;

export const packLabel = (index: number) => `דבוקה ${index + 1}`;

/** The pack a "yes" counts in; null = none. */
const packOf = (r: LineupRow): number | null => packIndexFromLabel(r.group_label) ?? (r.home >= 0 ? r.home : null);
const faceOf = (r: LineupRow): LineupFace => ({ id: r.athlete_id, name: r.name || '', avatarUrl: r.avatar_url });

/**
 * `names=all` for a regular member: practices from today to the end of next week (Saturday), so
 * nobody can list who came to every past practice. `today` = the calendar date in Israel.
 */
export function namesAllOpen(date: string, today: string): boolean {
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  return date >= today && date <= addDaysToDateStr(today, 6 - weekday + 7);
}

/** An account that is closed: with `names=all` neither named nor counted. */
export const isClosedAccount = (status: string | null | undefined): boolean => status === 'removed' || status === 'disconnected';

/** Coming and in no pack: in `total`, on no pack's list. The viewer first. */
export function comingWithoutPack(rows: LineupRow[], me: string | null): LineupFace[] {
  const out: LineupFace[] = [];
  for (const r of rows) {
    const idx = packOf(r);
    if (!r.attending || (idx != null && idx >= 0 && idx <= FOURTH)) continue;
    if (r.athlete_id === me) out.unshift(faceOf(r));
    else out.push(faceOf(r));
  }
  return out;
}

export function buildLineup(rows: LineupRow[], me: string | null, maxFaces = 5, home = -1): Lineup {
  const fourth = home === FOURTH || rows.some((r) => r.attending && packOf(r) === FOURTH);
  const packs: LineupPack[] = Array.from({ length: fourth ? PACKS + 1 : PACKS }, (_, i) => i).map((index) => ({ index, count: 0, faces: [] }));
  let mine: Lineup['mine'] = null;
  let total = 0;
  for (const r of rows) {
    const idx = packOf(r);
    if (r.athlete_id === me) mine = { attending: r.attending, index: r.attending ? (idx ?? -1) : -1 };
    if (!r.attending) continue;
    total++;
    if (idx == null || !packs[idx]) continue;
    const p = packs[idx];
    p.count++;
    // The viewer first in their own pack: it is the moment the design is about.
    const face = faceOf(r);
    if (r.athlete_id === me) p.faces.unshift(face);
    else if (p.faces.length < maxFaces) p.faces.push(face);
  }
  for (const p of packs) if (p.faces.length > maxFaces) p.faces.length = maxFaces;
  return { total, packs, mine };
}
