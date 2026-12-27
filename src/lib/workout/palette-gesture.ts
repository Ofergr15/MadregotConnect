/**
 * Ticket 184: the workout editor's block palette ("גררו בלוק לאימון") squeezed six
 * tiles into the screen width with `overflow-hidden` + `whitespace-nowrap`, so on a
 * phone each label was cut to its first letters and nothing scrolled to show the rest.
 *
 * The palette now scrolls sideways at a readable size. A tile used to start a drag on
 * pointerdown (and was `touch-none`), which would swallow that sideways swipe, so the
 * gesture is decided by the first movement instead:
 * - mostly sideways: the row scrolls (the tile is `touch-pan-x`, the browser pans);
 * - mostly up/down: the tile is picked up and dragged into the workout, as before.
 */
export const PALETTE_DRAG_SLOP_PX = 6;

export type PaletteGesture = 'drag' | 'scroll' | null;

export function paletteGesture(dx: number, dy: number, slop = PALETTE_DRAG_SLOP_PX): PaletteGesture {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (Math.max(ax, ay) < slop) return null;
  return ay >= ax ? 'drag' : 'scroll';
}
