import { cutHiddenAreas, type Circle } from '@/lib/privacy/area-cut';
import { trimRouteEnds } from '@/lib/privacy/route-ends';

/**
 * A route file made from the points a run already has (athlete_activities.gps_points). The runner may hand it on, so the first and last
 * 200 m and the runner's hidden areas (privacy/hidden-areas) are cut, as on the shared pictures: they are where somebody lives. A line
 * that an area splits becomes separate segments, so nothing is drawn across the area. The points hold a place and nothing else, so the file has no
 * hours, heights or heart rate (start_time is the watch's wall clock, not a moment, so it is not written either). It opens in map apps
 * and as a course on a watch; it is not a recording of the run.
 */
type Point = { lat: number; lng: number };

const escape = (s: string) =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The points that are a place on earth. 0,0 is a watch with no fix, never a run. */
export function realPoints(stored: unknown): Point[] {
  if (!Array.isArray(stored)) return [];
  return stored.filter((p): p is Point => {
    const lat = (p as Point | null)?.lat;
    const lng = (p as Point | null)?.lng;
    return typeof lat === 'number' && typeof lng === 'number' && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
  });
}

const segment = (points: Point[]) =>
  `    <trkseg>\n${points.map((p) => `      <trkpt lat="${p.lat}" lon="${p.lng}"></trkpt>`).join('\n')}\n    </trkseg>`;

/** The line without its two ends; null when nothing is left of it (a treadmill run, a watch with no fix, a run of 400 m or less). */
export const fileLine = (stored: unknown): Point[] | null => trimRouteEnds(realPoints(stored));

/** The file of that line without the areas, or null when no piece is left. */
export function routeGpx(line: Point[], areas: Circle[], meta: { name: string | null }): string | null {
  const pieces = cutHiddenAreas(line, areas);
  if (!pieces.length) return null;
  const name = escape((meta.name ?? '').trim() || 'Run');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="MadregotConnect" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${name}</name>
  </metadata>
  <trk>
    <name>${name}</name>
${pieces.map(segment).join('\n')}
  </trk>
</gpx>
`;
}
