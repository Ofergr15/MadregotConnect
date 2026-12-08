/**
 * Club cheering spots along a race course (Valencia v4 · מסלול, d0112).
 *
 * Source: the race event's Events v2 `route` block, `config.cheerSpots` — staff list where the club stands to cheer.
 * There was no source for them at all (native showed a gap + a labelled demo sample). No migration: blocks already
 * store a free-form `config` (migration 184); this file is the one shape both the save path and the readers use.
 *
 *   config.cheerSpots: Array<{ km: number; title: string; lat?: number | null; lng?: number | null; note?: string | null }>
 *
 * Rules (pure): km within 0…MAX_KM (a marathon by default), title 1…80 chars after trim, lat/lng both valid or both
 * dropped, note ≤ 200 chars; at most MAX_SPOTS, sorted by km; anything else is dropped (never a 400 — the editor
 * keeps the rest of the block).
 */

export interface CheerSpot {
  km: number;
  title: string;
  lat: number | null;
  lng: number | null;
  note: string | null;
}

export const MAX_SPOTS = 20;
export const MAX_KM = 42.195;
const TITLE_MAX = 80;
const NOTE_MAX = 200;

function num(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function text(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

/** The valid spots in a route block's config (anything not an array → []). */
export function cheerSpots(config: unknown, maxKm = MAX_KM): CheerSpot[] {
  const raw = config && typeof config === 'object' ? (config as Record<string, unknown>).cheerSpots : undefined;
  if (!Array.isArray(raw)) return [];
  const out: CheerSpot[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const km = num(o.km);
    const title = text(o.title, TITLE_MAX);
    if (km == null || km < 0 || km > maxKm || !title) continue;
    const lat = num(o.lat), lng = num(o.lng);
    const placed = lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
    out.push({ km: Math.round(km * 1000) / 1000, title, lat: placed ? lat : null, lng: placed ? lng : null, note: text(o.note, NOTE_MAX) });
  }
  return out.sort((a, b) => a.km - b.km).slice(0, MAX_SPOTS);
}

/** A route block's config with `cheerSpots` cleaned (absent stays absent; other keys untouched). */
export function withCleanCheerSpots(config: Record<string, unknown>): Record<string, unknown> {
  if (!('cheerSpots' in config)) return config;
  return { ...config, cheerSpots: cheerSpots(config) };
}
