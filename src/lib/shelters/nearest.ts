// Which shelter is nearest to where somebody stands. Runs on the phone: the location is never sent and never stored.
// The iPhone app has the same rules in Swift (Features/Shelter/ShelterRules.swift); shelterNearest.test.ts holds the
// cases both are checked against.

import border from './border.json';
import type { Shelter } from './city';

export interface Spot { lat: number; lng: number }
/** The Yarkon: its banks as lines, and the bridges a person can walk over, all [lat, lng]. */
export interface River { banks: number[][][]; bridges: number[][] }

const M_LAT = 110_900, M_LNG = 94_000;   // metres per degree at Tel Aviv
export const metres = (a: Spot, b: Spot) => Math.hypot((a.lat - b.lat) * M_LAT, (a.lng - b.lng) * M_LNG);

/** Streets against the straight line. An estimate; Google Maps has the real way. */
export const STREET_FACTOR = 1.3;
/** Home Front Command gives Tel Aviv a minute and a half. A quarter of a minute goes on noticing and looking at the
 *  phone; the rest is a run at a pace somebody tired can hold (2.7 m/s, about 6:10 a km). Our estimate. */
export const SIREN_REACH_M = 200;
/** A shelter the city does not say is open has to be this much nearer to come first. */
export const UNKNOWN_COST_M = 200;
/** A location vaguer than this can name the wrong shelter. */
export const VAGUE_M = 100;

const side = (a: Spot, b: Spot, c: Spot) => Math.sign((b.lng - a.lng) * (c.lat - a.lat) - (b.lat - a.lat) * (c.lng - a.lng));

/** The line between the two goes over the river: into the water and out of it again. */
export function crossesRiver(a: Spot, b: Spot, river: River): boolean {
  let hits = 0;
  for (const bank of river.banks) {
    for (let i = 1; i < bank.length; i++) {
      const p = { lat: bank[i - 1][0], lng: bank[i - 1][1] }, q = { lat: bank[i][0], lng: bank[i][1] };
      if (side(a, b, p) !== side(a, b, q) && side(p, q, a) !== side(p, q, b)) hits++;
      if (hits > 1) return true;
    }
  }
  return false;
}

/** Straight, or by the best bridge where the river is in the way. */
export function wayMetres(a: Spot, b: Spot, river: River): number {
  if (!crossesRiver(a, b, river) || !river.bridges.length) return metres(a, b);
  return Math.min(...river.bridges.map(([lat, lng]) => metres(a, { lat, lng }) + metres({ lat, lng }, b)));
}

/** Inside Tel Aviv-Yafo, by the city's own border (its layer 890). The list is this city's alone: across the border its nearest shelter is not the
 *  nearest one (2.1.2027: somebody 83 m from a shelter in Ramat Gan was sent back to Tel Aviv). */
export function inCity(at: Spot): boolean {
  let inside = false;
  for (let i = 0, j = border.length - 1; i < border.length; j = i++) {
    const [aLat, aLng] = border[i], [bLat, bLng] = border[j];
    if ((aLat > at.lat) !== (bLat > at.lat) && at.lng < ((bLng - aLng) * (at.lat - aLat)) / (bLat - aLat) + aLng) inside = !inside;
  }
  return inside;
}

export const HEADINGS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const;
export type Heading = (typeof HEADINGS)[number];
export function headingTo(a: Spot, b: Spot): Heading {
  const deg = (Math.atan2((b.lng - a.lng) * M_LNG, (b.lat - a.lat) * M_LAT) * 180) / Math.PI;
  return HEADINGS[Math.round((deg + 360) / 45) % 8];
}

export interface Near {
  shelter: Shelter;
  /** The way on foot, estimated, to the nearest 10 m. */
  walkM: number;
  heading: Heading;
  /** Inside the minute and a half, by our estimate. */
  inTime: boolean;
}

/** The nearest first. Empty = outside Tel Aviv. */
export function nearest(at: Spot, shelters: Shelter[], river: River, count = 3): Near[] {
  if (!inCity(at)) return [];
  // The straight line is never longer than the way, so only the closest few dozen need the river.
  const close = shelters
    .map((shelter) => ({ shelter, air: metres(at, shelter) }))
    .sort((x, y) => x.air - y.air)
    .slice(0, 60);
  return close
    .map(({ shelter }) => ({ shelter, way: wayMetres(at, shelter, river) * STREET_FACTOR }))
    .sort((x, y) => cost(x) - cost(y))
    .slice(0, count)
    .map(({ shelter, way }) => ({
      shelter,
      walkM: Math.max(10, Math.round(way / 10) * 10),
      heading: headingTo(at, shelter),
      inTime: way <= SIREN_REACH_M,
    }));
}
const cost = (x: { shelter: Shelter; way: number }) => x.way + (x.shelter.opens === 'unknown' ? UNKNOWN_COST_M : 0);

/** Google Maps, walking, already navigating; from wherever the phone is, so our page never says where that is. */
export const googleMapsUrl = (to: Spot) =>
  `https://www.google.com/maps/dir/?api=1&destination=${to.lat},${to.lng}&travelmode=walking&dir_action=navigate`;
