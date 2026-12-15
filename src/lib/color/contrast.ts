/**
 * WCAG 2.1 contrast (T-17, owner 14.12): the ratio between two colours and whether it passes AA.
 *
 *   relative luminance  L = 0.2126 R + 0.7152 G + 0.0722 B, each channel linearised
 *                       (c ≤ 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ^ 2.4)   — WCAG 2.1 §1.4.3
 *   contrast ratio      (L_lighter + 0.05) / (L_darker + 0.05), 1 … 21
 *   AA                  4.5 : 1 for normal text, 3 : 1 for large text (≥ 24 px, or ≥ 18.66 px bold)
 *                       and for UI parts / graphics (§1.4.11)
 *
 * The 0.04045 knee is the sRGB spec's; WCAG 2.1's text still prints 0.03928, which changes no
 * 8-bit value (no channel byte lands between the two). Pure; the staff colour pickers read it
 * through components/staff/ContrastCheck.
 */

export type ContrastUse = 'text' | 'large' | 'ui';

/** The AA bar for each use. */
export const AA_MIN: Record<ContrastUse, number> = { text: 4.5, large: 3, ui: 3 };

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** '#rgb' / '#rrggbb' (with or without '#') → [r, g, b] 0–255, or null for anything else. */
export function parseHex(hex: string): [number, number, number] | null {
  const m = HEX.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };

/** WCAG relative luminance, 0 (black) … 1 (white); null for a colour that doesn't parse. */
export function relativeLuminance(hex: string): number | null {
  const rgb = parseHex(hex);
  if (!rgb) return null;
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}

/** The contrast ratio of two colours, 1 … 21 (order doesn't matter); null if either doesn't parse. */
export function contrastRatio(a: string, b: string): number | null {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  if (la == null || lb == null) return null;
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** Does this ratio pass AA for this use? */
export function passesAA(ratio: number, use: ContrastUse): boolean {
  // Compared on the ratio rounded down to 2 places, so a 4.499 never shows as "4.50 · fails".
  return Math.floor(ratio * 100) / 100 >= AA_MIN[use];
}

/** "4.53:1" — two places, rounded down, the way the check shows it. */
export function formatRatio(ratio: number): string {
  return `${(Math.floor(ratio * 100) / 100).toFixed(2)}:1`;
}

/** One pair a picker is checked on: the colour drawn on top (`fg`), the one under it (`bg`). */
export interface ContrastPair { key: string; label: string; fg: string; bg: string; use: ContrastUse }
export interface ContrastResult extends ContrastPair { ratio: number; pass: boolean; min: number }

/** Every pair graded; a pair whose colours don't parse is left out (nothing to say about it). */
export function gradePairs(pairs: ContrastPair[]): ContrastResult[] {
  const out: ContrastResult[] = [];
  for (const p of pairs) {
    const ratio = contrastRatio(p.fg, p.bg);
    if (ratio == null) continue;
    out.push({ ...p, ratio, pass: passesAA(ratio, p.use), min: AA_MIN[p.use] });
  }
  return out;
}

export type ContrastMode = 'block' | 'warn';

/** Saving is held only in 'block' mode, and only while a graded pair fails. */
export function contrastBlocks(results: ContrastResult[], mode: ContrastMode | null): boolean {
  return mode === 'block' && results.some((r) => !r.pass);
}

/** The two flags → the mode: off = no check at all; on = block a fail, unless warn-only is on too. */
export function contrastMode(check: boolean, warnOnly: boolean): ContrastMode | null {
  if (!check) return null;
  return warnOnly ? 'warn' : 'block';
}
