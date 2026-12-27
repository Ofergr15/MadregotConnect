/**
 * The start/finish trim itself, with nothing around it, so a screen can use it too: who gets it
 * is lib/privacy/route-trim.ts (the server's), and the share pictures (lib/share/mask.ts).
 */
export const ROUTE_TRIM_M = 200;

export type LatLng = { lat: number; lng: number };

const R = 6371000;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineM(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A place on the map: a number inside it, and not a lost fix (0,0). */
export function isPlace(p: LatLng | null | undefined): boolean {
  return !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180
    && (p.lat !== 0 || p.lng !== 0);
}

/** Drops every point within `m` metres (along the track) of either end. */
export function trimRouteEnds<P extends LatLng>(points: P[] | null | undefined, m = ROUTE_TRIM_M): P[] | null {
  if (!Array.isArray(points) || points.length < 2) return null;
  const cum: number[] = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + haversineM(points[i - 1], points[i]));
  const total = cum[cum.length - 1];
  if (total <= 2 * m) return null;
  const kept = points.filter((_, i) => cum[i] > m && cum[i] < total - m);
  return kept.length > 1 ? kept : null;
}
