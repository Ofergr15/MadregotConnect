/**
 * Leaves circles out of a line. Pure: the circles come from hidden-areas.ts, which also decides whether there are any.
 */
import { haversineM, type LatLng } from './route-trim';

export type Circle = LatLng & { r: number };

/** What applies to one run: 'off' = the switch is off; null = it could not be worked out, so no line. */
export type HiddenHere = Circle[] | null | 'off';

/** A piece shorter than this is dropped. */
const MIN_PIECE_M = 100;
const M_PER_DEG = 111_320;

/**
 * The parts of a line outside every circle, in order. Two points on either side of a circle are never joined: a stretch
 * that crosses one ends the piece, also when no recorded point falls inside.
 */
export function cutHiddenAreas<P extends LatLng>(points: P[], circles: Circle[]): P[][] {
  const hidden = new Uint8Array(points.length);
  const broken = new Uint8Array(points.length);
  for (const c of circles) {
    const kx = M_PER_DEG * Math.cos((c.lat * Math.PI) / 180);
    const r2 = c.r * c.r;
    let px = 0;
    let py = 0;
    for (let i = 0; i < points.length; i++) {
      const x = (points[i].lng - c.lng) * kx;
      const y = (points[i].lat - c.lat) * M_PER_DEG;
      if (x * x + y * y <= r2) hidden[i] = 1;
      if (i > 0) {
        const dx = x - px;
        const dy = y - py;
        const len2 = dx * dx + dy * dy;
        const t = len2 > 0 ? Math.min(1, Math.max(0, -(px * dx + py * dy) / len2)) : 0;
        const nx = px + t * dx;
        const ny = py + t * dy;
        if (nx * nx + ny * ny <= r2) broken[i] = 1;
      }
      px = x;
      py = y;
    }
  }
  const pieces: P[][] = [];
  let piece: P[] = [];
  const close = () => {
    if (piece.length > 1 && lengthM(piece) >= MIN_PIECE_M) pieces.push(piece);
    piece = [];
  };
  points.forEach((p, i) => {
    if (broken[i] || hidden[i]) close();
    if (!hidden[i]) piece.push(p);
  });
  close();
  return pieces;
}

function lengthM(points: LatLng[]): number {
  let sum = 0;
  for (let i = 1; i < points.length; i++) sum += haversineM(points[i - 1], points[i]);
  return sum;
}

/** The longest piece alone: today's apps draw one line and would join two pieces with a straight stroke. */
export function longestPiece<P extends LatLng>(pieces: P[][]): P[] | null {
  let best: P[] | null = null;
  let bestM = 0;
  for (const p of pieces) {
    const m = lengthM(p);
    if (m > bestM) { best = p; bestM = m; }
  }
  return best;
}
