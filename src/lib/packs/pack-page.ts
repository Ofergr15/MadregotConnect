// ── Pack page (Roi 12.12 item 17, native r-sub3-page) ─────────────────────────
//
// The pure half of GET /api/pack-page: slug → pack, the seven days of the plan week, and each
// member's one best time. Contract: docs/native-contracts/pack-page.md. No pace zones, HR,
// verdicts or pain — a best time is already on the club records for every member.

import { byPlace } from '@/lib/plans/day-order';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { ClubSnapshotBreak } from '@/lib/prs/club-records-store';
import { addDaysToDateStr } from '@/lib/utils';

export const PACK_PAGE_FEATURE = 'native_pack_page' as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "SUB 3" → "sub3", "Sub 3 · דבוקה 4" → "sub3דבוקה4": lowercase, letters and digits only. */
export function packSlug(name: string | null | undefined): string {
  return (name || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** The pack a slug names: its own uuid, or the one whose name slugs to it. Ambiguous = none. */
export function findPackBySlug<G extends { id: string; name: string | null }>(groups: G[], raw: string): G | null {
  const slug = raw.trim();
  if (!slug) return null;
  if (UUID_RE.test(slug)) return groups.find((g) => g.id.toLowerCase() === slug.toLowerCase()) ?? null;
  const want = packSlug(slug);
  if (!want) return null;
  const hits = groups.filter((g) => packSlug(g.name) === want);
  return hits.length === 1 ? hits[0] : null;
}

export interface DaySessionLite { session_date: string; title: string | null; published_at: string | null }

/**
 * Sunday..Saturday of the plan week. A published one-day session (day_sessions) wins its date,
 * else the group plan's workout for that day (the first part of a split day). No session = title null.
 */
export function weekDays(weekStart: string, workouts: ParsedWorkout[], daySessions: DaySessionLite[]): Array<{ date: string; title: string | null }> {
  return Array.from({ length: 7 }, (_, dow) => {
    const date = addDaysToDateStr(weekStart, dow);
    const s = daySessions.find((d) => d.session_date === date && d.published_at);
    if (s) return { date, title: s.title?.trim() || null };
    const w = workouts
      .filter((x) => x.dayOfWeek === dow)
      .sort(byPlace)[0];
    const title = (w?.workoutName || w?.name || '').trim();
    return { date, title: title || null };
  });
}

/** Longest first: the one best time a member's row shows. */
const PB_ORDER: Array<{ key: string; label: string }> = [
  { key: 'fm', label: 'מרתון' },
  { key: 'hm', label: 'חצי מרתון' },
  { key: '10k', label: '10 ק״מ' },
  { key: '5k', label: '5 ק״מ' },
];

/** 10452 → "2:54:12", 1170 → "19:30" (the two shapes the app parses). */
export function formatPbTime(totalSec: number): string {
  const s = Math.round(totalSec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const mm = String(m).padStart(2, '0'), ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

/**
 * The member's best in the longest distance they have a record at, from the club records
 * snapshot's per-athlete breaks. `distance` = 'fm' | 'hm' | '10k' | '5k' (the app keys on it),
 * `label` = "מרתון" or "מרתון · <run name>" (name cut at 60).
 */
export function memberPb(
  athleteId: string,
  breaks: Record<string, Record<string, ClubSnapshotBreak[]>> | null | undefined,
): { distance: string; label: string; time: string } | null {
  if (!breaks) return null;
  for (const b of PB_ORDER) {
    const list = (breaks[b.key]?.[athleteId] ?? []).filter((x) => Number.isFinite(x.seconds) && x.seconds > 0);
    if (!list.length) continue;
    const best = list.reduce((a, x) => (x.seconds < a.seconds ? x : a));
    const name = (best.activityName || '').trim().slice(0, 60);
    return { distance: b.key, label: name ? `${b.label} · ${name}` : b.label, time: formatPbTime(best.seconds) };
  }
  return null;
}
