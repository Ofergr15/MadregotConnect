/*
 * Race Pace courses. A course is a list of zones by distance; each zone says
 * what lies left and right of the road, what the road is made of, what stands
 * beside it and what fills the skyline. The art is painted in code.
 */

import { sprite, textWidth, newCanvas, Painter } from './pixels';

export type CourseId = 'yarkon' | 'valencia';
export type Ground = 'grass' | 'sand' | 'sea' | 'river' | 'lake' | 'pool' | 'plaza';
export type Surface = 'tiles' | 'planks' | 'asphalt' | 'path' | 'carpet';
export type Walk = 'stone' | 'planks' | 'rail';

/** [sprite key, weight, nearest offset, farthest offset] — offsets in lanes from the centre. */
export type DecoPick = [string, number, number, number];

export interface Zone {
  id: string;
  /** The real place, shown as the runner arrives. */
  label: string;
  from: number;
  left: Ground;
  right: Ground;
  surface: Surface;
  walk: Walk;
  skyline: string;
  decoLeft: DecoPick[];
  decoRight: DecoPick[];
}

/** A point on the real map, [latitude, longitude]: only for the little map in the corner. */
export type LatLon = [number, number];

/** One stretch of a course with a route: which zone it looks like, how long it is, where it runs on the map. */
export interface Leg {
  zone: string;
  /** Metres. */
  length: number;
  /** Shown as the runner arrives; the zone's own label when left out. */
  label?: string;
  /** Running the other way: what was on the left is now on the right. */
  reverse?: boolean;
  path: LatLon[];
}

/** A fork in the road: the lane you are in when you pass the sign picks the way. */
/** `loop`: the way comes back to the same fork; otherwise it ends at the start line and the course begins again. */
export interface ForkWay { lane: -1 | 0 | 1; sign: string; legs: string[]; loop: boolean }

/** What the little map draws besides the route. */
export interface RouteMap {
  /** The coastline, north to south, and which side of it the sea lies. */
  coast: LatLon[];
  seaSide: 'west' | 'east';
  /** A river or a riverbed park, drawn as a line. */
  water?: { path: LatLon[]; color: string };
  /** Green areas: centre and radius in map pixels. */
  parks?: Array<{ at: LatLon; r: number }>;
  /** Legs for which the map zooms in on their own area. */
  zoomLegs?: string[];
}

export interface Route {
  /** Legs from the start line to the first fork, or the whole lap when there is no fork. */
  start: string[];
  map: RouteMap;
  /** Shown on the line at the end of a lap without a fork. */
  finish?: string;
  legs: Record<string, Leg>;
  /** Offered at the end of the start legs and again after every loop. Empty: the lap simply repeats. */
  fork: ForkWay[];
}

export interface Course {
  id: CourseId;
  name: string;
  nameHe: string;
  /** Metres at which the zone list repeats. */
  length: number;
  zones: Zone[];
  signs: string[];
  /** Stretches the day: 2 means the sun takes twice as many metres to set. */
  dayScale?: number;
  /** A course that branches. Without one the zones simply repeat every `length` metres. */
  route?: Route;
}

const FANS: DecoPick = ['fan', 3, 2.2, 2.6];

export const COURSES: Record<CourseId, Course> = {
  yarkon: {
    // The club's own route: Gordon beach, north up the promenade to the port, east along the Yarkon into the
    // park, then the big or the small loop round Givat HaMofaim, or home. Half the real distances.
    id: 'yarkon',
    name: 'Park Hayarkon',
    nameHe: 'פארק הירקון',
    length: 4000,
    route: {
      start: ['beach', 'port', 'river', 'park'],
      map: {
        coast: [[32.1040, 34.7790], [32.1017, 34.7762], [32.1007, 34.7749], [32.0944, 34.7720], [32.0900, 34.7700], [32.0800, 34.7660]],
        seaSide: 'west',
        water: { path: [[32.1005, 34.7780], [32.0962, 34.7800], [32.0966, 34.7881], [32.0978, 34.7950], [32.1000, 34.8000], [32.1006, 34.8060]], color: '#4fa3d9' },
        parks: [{ at: [32.1005, 34.8155], r: 7 }],
        zoomLegs: ['park', 'small', 'big', 'homePark'],
      },
      // Shapes traced from the club's own runs there (Strava): the coast up to the port, the river's south bank,
      // and the park's two loops as they are run. Lengths are the real ones at half scale.
      legs: {
        beach: { zone: 'beach', length: 805, path: [[32.0827, 34.7674], [32.09, 34.77], [32.0918, 34.7709], [32.0944, 34.772], [32.0963, 34.7731]] },
        port: { zone: 'port', length: 775, path: [[32.0963, 34.7731], [32.0966, 34.7737], [32.1007, 34.7749], [32.1017, 34.7762], [32.1012, 34.7769], [32.1002, 34.7776], [32.0983, 34.777], [32.0971, 34.7773], [32.0961, 34.7781], [32.0955, 34.7794]] },
        river: { zone: 'river', length: 995, path: [[32.0955, 34.7794], [32.0961, 34.7832], [32.0958, 34.7838], [32.0961, 34.7853], [32.0964, 34.7881], [32.0973, 34.7931], [32.0976, 34.7937], [32.0982, 34.7968], [32.0996, 34.7995]] },
        park: { zone: 'park', length: 540, path: [[32.0996, 34.7995], [32.1002, 34.7992], [32.1004, 34.7995], [32.1005, 34.8005], [32.1002, 34.8019], [32.1001, 34.8056], [32.0999, 34.8065], [32.1001, 34.807], [32.1009, 34.8076], [32.1003, 34.809]] },
        // the two loops start and end at the same junction: the small loop takes the northern lobe,
        // the big loop runs the whole way round Givat HaMofaim
        small: {
          zone: 'park', length: 1315, label: 'SMALL LOOP',
          path: [[32.1003, 34.8089], [32.1007, 34.8094], [32.1009, 34.8099], [32.1007, 34.8108], [32.1008, 34.8114], [32.1006, 34.8121], [32.101, 34.8131], [32.1014, 34.8137], [32.1018, 34.814], [32.1031, 34.8144], [32.1035, 34.8148], [32.1038, 34.8148], [32.1045, 34.8154], [32.1047, 34.8158], [32.1044, 34.8163], [32.1038, 34.8167], [32.1035, 34.818], [32.1029, 34.819], [32.1025, 34.8194], [32.1016, 34.8191], [32.1014, 34.8187], [32.1009, 34.8187], [32.1008, 34.8186], [32.1005, 34.8176], [32.1003, 34.8168], [32.1003, 34.8155], [32.1005, 34.8149], [32.1015, 34.814], [32.101, 34.8132], [32.1006, 34.8123], [32.1007, 34.8115], [32.1006, 34.8108], [32.1009, 34.81], [32.1007, 34.8096], [32.1003, 34.8089]],
        },
        big: {
          zone: 'hill', length: 1975, label: 'BIG LOOP',
          path: [[32.1003, 34.809], [32.1009, 34.81], [32.1007, 34.8108], [32.1006, 34.8122], [32.1011, 34.8133], [32.1018, 34.814], [32.104, 34.815], [32.1045, 34.8154], [32.1048, 34.8161], [32.1041, 34.8178], [32.1032, 34.8206], [32.1029, 34.8211], [32.1025, 34.8214], [32.1019, 34.8215], [32.1014, 34.821], [32.1009, 34.8209], [32.0994, 34.8221], [32.0975, 34.8207], [32.0964, 34.8197], [32.0965, 34.8193], [32.0976, 34.819], [32.0979, 34.8187], [32.0981, 34.8182], [32.0985, 34.8158], [32.0982, 34.8151], [32.097, 34.8145], [32.0964, 34.8139], [32.0962, 34.8134], [32.0962, 34.8126], [32.0966, 34.8098], [32.097, 34.8094], [32.0981, 34.809], [32.099, 34.8092], [32.1003, 34.809]],
        },
        homePark: { zone: 'park', length: 540, label: 'HOME', reverse: true, path: [[32.1003, 34.809], [32.1009, 34.8076], [32.1001, 34.807], [32.0999, 34.8065], [32.1001, 34.8056], [32.1002, 34.8019], [32.1005, 34.8005], [32.1004, 34.7995], [32.1002, 34.7992], [32.0996, 34.7995]] },
        homeRiver: { zone: 'river', length: 995, reverse: true, path: [[32.0996, 34.7995], [32.0982, 34.7968], [32.0976, 34.7937], [32.0973, 34.7931], [32.0964, 34.7881], [32.0961, 34.7853], [32.0958, 34.7838], [32.0961, 34.7832], [32.0955, 34.7794]] },
        homePort: { zone: 'port', length: 775, reverse: true, path: [[32.0955, 34.7794], [32.0961, 34.7781], [32.0971, 34.7773], [32.0983, 34.777], [32.1002, 34.7776], [32.1012, 34.7769], [32.1017, 34.7762], [32.1007, 34.7749], [32.0966, 34.7737], [32.0963, 34.7731]] },
        homeBeach: { zone: 'beach', length: 805, label: 'GORDON BEACH', reverse: true, path: [[32.0963, 34.7731], [32.0944, 34.772], [32.0918, 34.7709], [32.09, 34.77], [32.0827, 34.7674]] },
      },
      fork: [
        { lane: -1, sign: 'SMALL LOOP', legs: ['small'], loop: true },
        { lane: 0, sign: 'BIG LOOP', legs: ['big'], loop: true },
        { lane: 1, sign: 'HOME', legs: ['homePark', 'homeRiver', 'homePort', 'homeBeach'], loop: false },
      ],
    },
    signs: ['YALLA', 'GO!', 'PB!', 'RUN'],
    zones: [
      {
        id: 'beach', label: 'GORDON BEACH', from: 0, left: 'sea', right: 'plaza', surface: 'tiles', walk: 'stone', skyline: 'hotels',
        decoLeft: [['umbrella', 3, 2.4, 3.1], ['lifeguard', 1, 2.7, 3.0], ['palm', 2, 2.15, 2.3], ['sailboat', 1.2, 4.5, 7.5], ['lamp', 1, 2.12, 2.15]],
        decoRight: [['palm', 3, 2.2, 2.5], ['bench', 1.5, 2.15, 2.3], ['bike', 1.5, 2.2, 2.4], ['lamp', 1.5, 2.12, 2.15], FANS],
      },
      {
        id: 'port', label: 'TEL AVIV PORT', from: 805, left: 'sea', right: 'plaza', surface: 'planks', walk: 'planks', skyline: 'port',
        decoLeft: [['bollard', 3, 2.1, 2.15], ['mast', 2, 3.6, 5.5], ['lamp', 1, 2.12, 2.15]],
        decoRight: [['hangar', 2.5, 3.1, 3.4], ['palm', 1, 2.2, 2.4], ['bike', 1, 2.2, 2.4], ['lamp', 1.5, 2.12, 2.15], FANS],
      },
      {
        id: 'river', label: 'YARKON RIVER', from: 1580, left: 'river', right: 'grass', surface: 'asphalt', walk: 'stone', skyline: 'river',
        decoLeft: [['eucalyptus', 3, 2.2, 2.5], ['bridge', 0.8, 2.9, 3.0], ['rowboat', 1.5, 3.2, 4.2], ['duck', 1, 3.0, 4.4], ['reeds', 2, 2.2, 2.4]],
        decoRight: [['eucalyptus', 3, 2.3, 3.2], ['tree', 2, 2.4, 3.4], ['bench', 1, 2.15, 2.3], ['bike', 0.8, 2.2, 2.4], FANS],
      },
      {
        id: 'park', label: 'YARKON PARK', from: 2575, left: 'lake', right: 'grass', surface: 'asphalt', walk: 'stone', skyline: 'park',
        decoLeft: [['pedalo', 2, 3.0, 4.6], ['eucalyptus', 2, 2.2, 2.4], ['reeds', 1.5, 2.2, 2.4], ['duck', 1, 3.0, 4.4], ['smallloop', 0.5, 2.15, 2.2]],
        decoRight: [['tree', 3, 2.3, 3.4], ['picnic', 2, 2.5, 3.6], ['eucalyptus', 1.5, 2.6, 3.6], ['bush', 1.5, 2.2, 2.8], ['smallloop', 0.5, 2.15, 2.2], FANS],
      },
      {
        id: 'hill', label: 'GIVAT HAMOFAIM', from: 3115, left: 'grass', right: 'grass', surface: 'asphalt', walk: 'stone', skyline: 'hill',
        decoLeft: [['tree', 2.5, 2.4, 3.6], ['eucalyptus', 2, 2.3, 3.2], ['picnic', 1.5, 2.6, 3.6], ['bigloop', 0.6, 2.15, 2.2], ['bush', 1, 2.2, 2.8]],
        decoRight: [['speakers', 0.7, 3.0, 3.4], ['tree', 2, 2.4, 3.6], ['picnic', 1.5, 2.6, 3.6], ['bigloop', 0.6, 2.15, 2.2], FANS],
      },
    ],
  },
  valencia: {
    // The Valencia Marathon course in its real order, at one fifth of its length: 42.195 km becomes 8.44 km.
    // Start on the Montolivet bridge by the City of Arts, out to Cabanyal by the sea, round Benimaclet and
    // Pla del Real, back down Blasco Ibanez, the Av. del Port, the Turia riverbed and the Albereda, through the
    // old town to Bioparc, and home by Navarro Reverter to the blue carpet over the water.
    id: 'valencia',
    name: 'Valencia',
    nameHe: 'ולנסיה',
    length: 8440,
    dayScale: 1.7, // the finish on the blue carpet comes at sunset
    signs: ['VAMOS', 'ANIMO', 'GO!', 'PB!'],
    route: {
      start: ['start', 'cabanyal', 'benimaclet', 'blasco', 'port', 'turia', 'oldtown', 'bioparc', 'reverter', 'finish'],
      finish: 'FINISH',
      map: {
        coast: [[39.4950, -0.3240], [39.4693, -0.3255], [39.4560, -0.3230], [39.4450, -0.3200]],
        seaSide: 'east',
        water: { path: [[39.4780, -0.4040], [39.4790, -0.3880], [39.4793, -0.3760], [39.4730, -0.3640], [39.4644, -0.3585], [39.4567, -0.3538], [39.4500, -0.3450]], color: '#4f9a4c' },
      },
      legs: {
        start: { zone: 'start', length: 500, path: [[39.4567, -0.3538], [39.4579, -0.3545], [39.4610, -0.3440]] },
        cabanyal: { zone: 'cabanyal', length: 1240, path: [[39.4610, -0.3440], [39.4750, -0.3420], [39.4693, -0.3255]] },
        benimaclet: { zone: 'benimaclet', length: 1320, path: [[39.4693, -0.3255], [39.4800, -0.3350], [39.4872, -0.3548], [39.4790, -0.3640]] },
        blasco: { zone: 'blasco', length: 940, path: [[39.4790, -0.3640], [39.4750, -0.3510], [39.4720, -0.3330]] },
        port: { zone: 'avport', length: 840, path: [[39.4720, -0.3330], [39.4641, -0.3465], [39.4644, -0.3585]] },
        turia: { zone: 'turia', length: 960, path: [[39.4644, -0.3585], [39.4700, -0.3650], [39.4765, -0.3720]] },
        oldtown: { zone: 'oldtown', length: 400, path: [[39.4765, -0.3720], [39.4793, -0.3760], [39.4745, -0.3780]] },
        bioparc: { zone: 'bioparc', length: 1500, path: [[39.4745, -0.3780], [39.4780, -0.4076], [39.4720, -0.3900]] },
        reverter: { zone: 'reverter', length: 660, path: [[39.4720, -0.3900], [39.4699, -0.3647], [39.4600, -0.3560]] },
        finish: { zone: 'arts', length: 80, path: [[39.4600, -0.3560], [39.4567, -0.3538]] },
      },
      fork: [],
    },
    zones: [
      {
        id: 'start', label: 'CITY OF ARTS', from: 0, left: 'pool', right: 'plaza', surface: 'asphalt', walk: 'stone', skyline: 'arts',
        decoLeft: [['ribs', 1, 3.4, 3.6], ['palm', 2, 2.2, 2.5], FANS],
        decoRight: [['palm', 2, 2.2, 2.5], ['lamp', 1, 2.12, 2.15], FANS],
      },
      {
        id: 'cabanyal', label: 'CABANYAL', from: 500, left: 'plaza', right: 'sand', surface: 'asphalt', walk: 'stone', skyline: 'cabanyal',
        decoLeft: [['tiledhouse', 4, 2.75, 2.8], ['palm', 1.5, 2.2, 2.3], ['lamp', 1, 2.12, 2.15], FANS],
        decoRight: [['umbrella', 2, 2.5, 3.2], ['palm', 2, 2.2, 2.4], ['lifeguard', 0.7, 2.8, 3.0], FANS],
      },
      {
        id: 'benimaclet', label: 'BENIMACLET', from: 1740, left: 'plaza', right: 'plaza', surface: 'asphalt', walk: 'stone', skyline: 'modern',
        decoLeft: [['building', 3, 2.9, 2.95], ['orange', 2, 2.2, 2.3], ['lamp', 1, 2.12, 2.15], FANS],
        decoRight: [['building', 3, 2.9, 2.95], ['tree', 1.5, 2.3, 2.6], ['lamp', 1, 2.12, 2.15], FANS],
      },
      {
        id: 'blasco', label: 'BLASCO IBANEZ', from: 3060, left: 'grass', right: 'plaza', surface: 'asphalt', walk: 'stone', skyline: 'modern',
        decoLeft: [['palm', 3, 2.2, 2.4], ['tree', 2, 2.5, 3.0], FANS],
        decoRight: [['building', 3, 2.9, 2.95], ['orange', 1.5, 2.2, 2.3], ['lamp', 1, 2.12, 2.15], FANS],
      },
      {
        id: 'avport', label: 'AV. DEL PORT', from: 4000, left: 'plaza', right: 'plaza', surface: 'asphalt', walk: 'stone', skyline: 'modern',
        decoLeft: [['building', 4, 2.9, 2.95], ['lamp', 1, 2.12, 2.15], FANS],
        decoRight: [['building', 4, 2.9, 2.95], ['orange', 1.5, 2.2, 2.3], FANS],
      },
      {
        id: 'turia', label: 'TURIA GARDENS', from: 4840, left: 'grass', right: 'grass', surface: 'path', walk: 'stone', skyline: 'turia',
        decoLeft: [['palm', 2, 2.2, 3.4], ['pine', 2, 2.5, 3.6], ['bush', 1, 2.2, 2.8], ['orange', 1, 2.2, 2.6], FANS],
        decoRight: [['palm', 2, 2.2, 3.4], ['pine', 2, 2.5, 3.6], ['bush', 1, 2.2, 2.8], FANS],
      },
      {
        id: 'oldtown', label: 'CIUTAT VELLA', from: 5800, left: 'plaza', right: 'plaza', surface: 'asphalt', walk: 'stone', skyline: 'oldcity',
        decoLeft: [['serranos', 1, 3.2, 3.3], ['building', 3, 2.9, 2.95], ['lamp', 1, 2.12, 2.15], FANS],
        decoRight: [['building', 4, 2.9, 2.95], ['orange', 2, 2.2, 2.3], FANS],
      },
      {
        id: 'bioparc', label: 'BIOPARC', from: 6200, left: 'grass', right: 'grass', surface: 'asphalt', walk: 'stone', skyline: 'turia',
        decoLeft: [['giraffe', 1.5, 3.0, 3.6], ['tree', 2, 2.4, 3.2], ['palm', 1, 2.2, 2.4], FANS],
        decoRight: [['tree', 2, 2.4, 3.2], ['pine', 1.5, 2.6, 3.4], ['bush', 1, 2.2, 2.8], FANS],
      },
      {
        id: 'reverter', label: 'NAVARRO REVERTER', from: 7700, left: 'plaza', right: 'plaza', surface: 'asphalt', walk: 'stone', skyline: 'modern',
        decoLeft: [['building', 4, 2.9, 2.95], ['palm', 1, 2.2, 2.3], FANS],
        decoRight: [['building', 4, 2.9, 2.95], ['orange', 1.5, 2.2, 2.3], FANS],
      },
      {
        id: 'arts', label: 'FINISH', from: 8360, left: 'pool', right: 'pool', surface: 'carpet', walk: 'rail', skyline: 'arts',
        decoLeft: [['ribs', 2, 3.4, 3.6], ['shell', 1, 5.5, 6.5], ['fan', 1.5, 2.15, 2.25]],
        decoRight: [['ribs', 2, 3.4, 3.6], ['shell', 1, 5.5, 6.5], ['fan', 1.5, 2.15, 2.25]],
      },
    ],
  },
};

export const COURSE_LIST: Course[] = [COURSES.yarkon, COURSES.valencia];

/** The same zone seen running the other way: left and right swap. */
export function mirrorZone(z: Zone): Zone {
  return { ...z, left: z.right, right: z.left, decoLeft: z.decoRight, decoRight: z.decoLeft };
}

export function zoneAt(course: Course, meters: number): Zone {
  const m = ((meters % course.length) + course.length) % course.length;
  let z = course.zones[0];
  for (const zone of course.zones) if (zone.from <= m) z = zone;
  return z;
}

/** Colours of the ground beside the road, [even band, odd band]. */
export const GROUND = {
  grass: ['#5cb85a', '#52ab50'],
  sand: ['#ecd59a', '#e4cb8c'],
  plaza: ['#d9cdb8', '#cfc2ad'],
  sea: ['#2f8fd8', '#3a9ee6'],
  river: ['#3d8f9c', '#459aa6'],
  lake: ['#3f86a8', '#4790b2'],
  pool: ['#4fc3e8', '#5ccdee'],
  foam: '#eaf7ff',
  bank: '#7a6544',
};

export const SURFACE: Record<Surface, [string, string, string]> = {
  // [band a, band b, lane line]
  tiles: ['#c9aa9c', '#c0a092', '#f6f2ea'],
  planks: ['#a8794e', '#9c6f47', '#f3e7d2'],
  asphalt: ['#5a5f6e', '#555a68', '#f4f1e6'],
  path: ['#c4704f', '#ba684a', '#f7ece4'],
  carpet: ['#2a6fdb', '#2667cc', '#ffffff'],
};

export const WALK: Record<Walk, [string, string]> = {
  stone: ['#d6d1c6', '#ccc6ba'],
  planks: ['#8d6440', '#80593a'],
  rail: ['#eef2f7', '#dfe5ee'],
};

/* ------------------------------------------------------------------ */
/* Sprites                                                             */
/* ------------------------------------------------------------------ */

/** A wooden trail sign for one of the park's running loops. */
function loopSign(p: Painter, label: string, color: string) {
  p.r(25, 20, 6, 50, '#7a5236'); p.r(25, 20, 2, 50, '#9b6b3f');
  p.r(0, 0, 56, 22, color); p.r(0, 0, 56, 2, '#ffffff');
  p.t(label, 28 - textWidth(label) / 2, 6, '#ffffff');
  p.r(20, 14, 16, 2, '#ffffff'); p.r(34, 12, 2, 6, '#ffffff'); p.r(36, 13, 1, 4, '#ffffff'); // an arrow
}

function fan(shirt: string, skin: string, hair: string, sign: string | null, armsUp: boolean) {
  return sprite(30, 52, (p) => {
    p.r(9, 38, 5, 14, '#2d3348'); p.r(16, 38, 5, 14, '#2d3348');
    p.r(7, 20, 16, 19, shirt); p.r(20, 20, 3, 19, 'rgba(0,0,0,0.25)');
    p.r(10, 6, 10, 12, skin); p.r(10, 4, 10, 4, hair);
    p.r(12, 10, 2, 2, '#1b1f36'); p.r(16, 10, 2, 2, '#1b1f36'); p.r(13, 14, 4, 1, '#8a4a3a');
    if (armsUp) { p.r(3, 6, 4, 16, skin); p.r(23, 6, 4, 16, skin); }
    else { p.r(3, 21, 4, 14, skin); p.r(23, 21, 4, 14, skin); }
    if (sign) { p.r(0, 0, 30, 10, '#ffffff'); p.t(sign, 15 - textWidth(sign) / 2, 2, '#1f62d8'); }
  });
}

const leafFan = (p: Painter, cx: number, cy: number, len: number, a: string, b: string) => {
  for (const dir of [1, -1]) {
    for (let i = 0; i < len; i++) p.r(cx + i * dir, cy + Math.round((i * i) / (len * 1.4)), 3, 3, i % 2 ? a : b);
    for (let i = 0; i < len * 0.7; i++) p.r(cx + i * dir, cy - 4 + Math.round((i * i) / (len * 0.9)), 3, 3, i % 2 ? b : a);
  }
};

const ART: Record<string, () => HTMLCanvasElement> = {
  palm: () => sprite(46, 110, (p) => {
    for (let y = 30; y < 110; y += 6) { const x = 20 + Math.round(Math.sin(y / 30) * 3); p.r(x, y, 7, 6, '#9b6b3f'); p.r(x, y, 7, 1, '#6e4a29'); p.r(x + 5, y, 2, 6, '#7d5431'); }
    leafFan(p, 22, 26, 22, '#3f9e47', '#4fb857');
    p.r(18, 28, 4, 4, '#7a4d26'); p.r(25, 29, 4, 4, '#7a4d26');
  }),
  lamp: () => sprite(24, 112, (p) => {
    p.r(10, 10, 4, 100, '#4a5168'); p.r(10, 10, 1, 100, '#6d7590');
    p.r(10, 6, 12, 4, '#4a5168'); p.r(16, 10, 8, 4, '#fff3b0'); p.r(7, 108, 10, 4, '#3a4055');
    p.r(4, 30, 6, 18, '#1f62d8'); p.r(4, 30, 6, 2, '#4a86f0');
  }),
  bush: () => sprite(40, 22, (p) => {
    p.r(4, 6, 32, 16, '#3f9e47'); p.r(0, 11, 40, 11, '#3f9e47'); p.r(8, 2, 14, 8, '#4fb857'); p.r(22, 4, 12, 8, '#4fb857');
    p.r(9, 3, 4, 2, '#6fd06f'); p.r(25, 5, 4, 2, '#6fd06f');
  }),
  umbrella: () => sprite(40, 46, (p) => {
    p.r(19, 10, 2, 36, '#e9e4da');
    const cols = ['#ff6b2c', '#ffffff', '#1f62d8', '#ffffff', '#ff6b2c'];
    for (let y = 0; y < 10; y++) {
      const w = 6 + y * 3.4;
      for (let i = 0; i < 5; i++) p.r(Math.round(20 - w / 2 + (w / 5) * i), y, Math.ceil(w / 5), 1, cols[i]);
    }
    p.r(6, 40, 26, 4, '#f2c14e'); p.r(6, 40, 26, 1, '#ffd978'); // towel on the sand
  }),
  lifeguard: () => sprite(56, 84, (p) => {
    for (const x of [6, 44]) { p.r(x, 40, 4, 44, '#e9e4da'); p.r(x + 3, 40, 1, 44, '#b9b2a4'); }
    p.r(18, 50, 20, 3, '#e9e4da'); p.r(18, 62, 20, 3, '#e9e4da');
    p.r(2, 18, 52, 24, '#f4f1ea'); p.r(2, 18, 52, 3, '#ffffff'); p.r(48, 21, 6, 21, '#d6d0c2');
    p.r(8, 24, 18, 10, '#5fb6e8'); p.r(30, 24, 16, 10, '#5fb6e8');
    p.r(0, 8, 56, 10, '#e04a3f'); p.r(0, 8, 56, 2, '#ff7a6a'); p.r(24, 0, 8, 8, '#e04a3f');
    p.t('SOS', 28 - textWidth('SOS') / 2, 36, '#e04a3f');
  }),
  sailboat: () => sprite(40, 54, (p) => {
    p.r(19, 2, 2, 42, '#e9e4da');
    for (let y = 4; y < 40; y++) p.r(21, y, Math.round((y - 4) * 0.5), 1, '#ffffff');
    for (let y = 10; y < 40; y++) p.r(19 - Math.round((y - 10) * 0.35), y, Math.round((y - 10) * 0.35), 1, '#f0b429');
    p.r(4, 44, 32, 5, '#f4f1ea'); p.r(8, 49, 24, 3, '#1f62d8');
  }),
  bench: () => sprite(44, 24, (p) => {
    p.r(0, 0, 44, 4, '#9b6b3f'); p.r(0, 6, 44, 4, '#9b6b3f'); p.r(0, 12, 44, 4, '#a8794e');
    p.r(0, 0, 44, 1, '#c08a58');
    for (const x of [3, 37]) p.r(x, 16, 4, 8, '#4a5168');
  }),
  bike: () => sprite(40, 28, (p) => {
    const wheel = (cx: number) => { p.r(cx - 7, 13, 14, 2, '#2a2b35'); p.r(cx - 7, 25, 14, 2, '#2a2b35'); p.r(cx - 8, 15, 2, 10, '#2a2b35'); p.r(cx + 6, 15, 2, 10, '#2a2b35'); p.r(cx - 1, 19, 2, 2, '#9aa0b4'); };
    wheel(9); wheel(31);
    p.r(9, 18, 22, 3, '#2fa84f'); p.r(17, 8, 3, 12, '#2fa84f'); p.r(26, 6, 3, 13, '#2fa84f');
    p.r(13, 5, 9, 3, '#2a2b35'); p.r(24, 3, 10, 3, '#2a2b35'); p.r(28, 8, 8, 6, '#2fa84f'); // rental basket
  }),
  bollard: () => sprite(14, 20, (p) => {
    p.r(2, 4, 10, 16, '#3a4055'); p.r(0, 2, 14, 4, '#4a5168'); p.r(2, 4, 2, 16, '#5d6580');
    p.r(4, 10, 6, 2, '#d8dce6');
  }),
  mast: () => sprite(30, 96, (p) => {
    p.r(14, 0, 2, 82, '#e9e4da'); p.r(15, 0, 1, 82, '#b9b2a4');
    for (let y = 6; y < 74; y += 2) p.r(15 - Math.round((y - 6) * 0.15), y, 1, 1, '#b9b2a4');
    p.r(16, 30, 12, 2, '#e9e4da');
    p.r(0, 82, 30, 8, '#f4f1ea'); p.r(3, 90, 24, 4, '#1f62d8'); p.r(0, 82, 30, 2, '#ffffff');
  }),
  hangar: () => sprite(120, 90, (p) => {
    for (let y = 0; y < 30; y++) { const w = Math.round(Math.sqrt(1 - ((30 - y) / 30) ** 2) * 60); p.r(60 - w, y, w * 2, 1, y % 6 < 1 ? '#8d93a8' : '#c8ccd8'); }
    p.r(0, 30, 120, 60, '#e2ddd2'); p.r(0, 30, 120, 3, '#f4f1ea'); p.r(108, 30, 12, 60, '#c9c2b4');
    for (let x = 10; x < 104; x += 22) { p.r(x, 50, 14, 40, '#5a6178'); p.r(x, 50, 14, 2, '#7d859e'); }
    p.r(26, 36, 68, 10, '#1f62d8'); p.t('NAMAL', 60 - textWidth('NAMAL', 2) / 2, 37, '#ffffff', 2);
  }),
  eucalyptus: () => sprite(56, 128, (p) => {
    p.r(24, 40, 8, 88, '#d9d2c2'); p.r(24, 40, 3, 88, '#eee8db'); p.r(29, 40, 3, 88, '#b8ae9a');
    for (let y = 50; y < 120; y += 13) p.r(25, y, 4, 3, '#9aa08a');
    p.r(30, 60, 14, 3, '#d9d2c2');
    const blob = (x: number, y: number, w: number, h: number) => { p.r(x + 3, y, w - 6, h, '#4f8f5a'); p.r(x, y + 3, w, h - 6, '#4f8f5a'); p.r(x + 3, y + 1, w / 2, 3, '#6fae72'); };
    blob(4, 10, 30, 26); blob(22, 0, 32, 30); blob(10, 26, 40, 22); blob(34, 46, 18, 14);
  }),
  tree: () => sprite(60, 80, (p) => {
    p.r(26, 46, 8, 34, '#7a5236'); p.r(26, 46, 2, 34, '#9b6b3f');
    const blob = (x: number, y: number, w: number, h: number, c: string) => { p.r(x + 4, y, w - 8, h, c); p.r(x, y + 4, w, h - 8, c); };
    blob(0, 14, 60, 36, '#3f9e47'); blob(8, 0, 44, 30, '#4fb857'); blob(12, 4, 16, 10, '#6fd06f');
  }),
  rowboat: () => sprite(48, 22, (p) => {
    p.r(4, 10, 40, 8, '#e04a3f'); p.r(8, 18, 32, 4, '#b8362d'); p.r(4, 10, 40, 2, '#ff7a6a');
    p.r(14, 0, 10, 10, '#f0b429'); p.r(16, 2, 6, 3, '#e2a57c'); // rower in a vest
    p.r(0, 8, 14, 2, '#d9d2c2'); p.r(26, 8, 22, 2, '#d9d2c2'); // oars
  }),
  duck: () => sprite(14, 10, (p) => {
    p.r(0, 4, 11, 6, '#ffffff'); p.r(8, 0, 5, 5, '#2f7d4a'); p.r(12, 2, 2, 2, '#f0b429');
  }),
  building: () => sprite(80, 150, (p) => {
    p.r(0, 0, 80, 150, '#e9c99a'); p.r(0, 0, 80, 6, '#c9a679'); p.r(74, 0, 6, 150, '#d3b285');
    for (let y = 14; y < 126; y += 26) for (let x = 8; x < 70; x += 22) {
      p.r(x, y, 12, 16, '#3c5a86'); p.r(x, y, 12, 2, '#7ea1cf');
      p.r(x - 2, y + 16, 16, 2, '#4a5168'); // balcony
      for (let i = 0; i < 16; i += 3) p.r(x - 2 + i, y + 12, 1, 4, '#4a5168');
      if ((x + y) % 3 === 0) p.r(x + 2, y + 6, 8, 6, '#ff6b2c'); // a flower box
    }
    p.r(28, 128, 24, 22, '#7a5236'); p.r(28, 128, 24, 2, '#9b6b3f');
  }),
  orange: () => sprite(44, 60, (p) => {
    p.r(19, 34, 6, 26, '#7a5236');
    p.r(4, 6, 36, 30, '#3f8f45'); p.r(0, 12, 44, 18, '#3f8f45'); p.r(8, 2, 28, 8, '#4fa857');
    for (const [x, y] of [[8, 14], [20, 8], [32, 16], [14, 24], [28, 26], [36, 10]]) { p.r(x, y, 4, 4, '#ff8a1f'); p.p(x, y, '#ffc070'); }
  }),
  pine: () => sprite(70, 96, (p) => {
    p.r(32, 30, 7, 66, '#8a5d3a'); p.r(32, 30, 2, 66, '#a8794e'); p.r(38, 40, 14, 3, '#8a5d3a');
    p.r(6, 8, 58, 18, '#3b7a45'); p.r(0, 14, 70, 12, '#3b7a45'); p.r(12, 2, 46, 10, '#4f9457'); p.r(16, 4, 20, 4, '#68ad6b');
  }),
  ribs: () => sprite(120, 110, (p) => {
    for (let x = 4; x < 116; x += 12) {
      for (let y = 0; y < 110; y++) { const bend = Math.round(Math.sin((y / 110) * Math.PI) * 6); p.r(x - bend, y, 3, 1, '#ffffff'); }
    }
    p.r(0, 0, 120, 4, '#ffffff'); p.r(0, 106, 120, 4, '#dfe5ee');
  }),
  shell: () => sprite(160, 80, (p) => {
    for (let y = 0; y < 80; y++) {
      const w = Math.round(Math.sqrt(Math.max(0, 1 - ((80 - y) / 80) ** 2)) * 80);
      p.r(80 - w, y, w * 2, 1, y % 10 < 2 ? '#dfe5ee' : '#ffffff');
    }
    for (let x = 20; x < 140; x += 10) p.r(x, 50, 6, 30, '#9fd8ee');
  }),
  tiledhouse: () => sprite(80, 110, (p) => {
    // a Cabanyal house: two floors, a tiled front, iron balconies
    const c = '#3f8fd0'; // Valencian blue tiles
    p.r(0, 10, 80, 100, '#f2ead8'); p.r(0, 0, 80, 12, '#d9cdb4');
    for (let y = 14; y < 104; y += 6) for (let x = 2; x < 78; x += 6) p.r(x, y, 4, 4, ((x + y) / 6) % 2 ? c : '#ffffff');
    for (const x of [10, 46]) { p.r(x, 22, 22, 28, '#5a3a24'); p.r(x + 2, 24, 18, 24, '#86b3d6'); p.r(x - 2, 50, 26, 3, '#2a2b35'); for (let i = 0; i < 26; i += 4) p.r(x - 2 + i, 44, 1, 6, '#2a2b35'); }
    p.r(28, 70, 24, 40, '#5a3a24'); p.r(30, 72, 20, 2, '#86b3d6');
    p.r(0, 0, 80, 3, '#ffffff');
  }),
  serranos: () => sprite(150, 130, (p) => {
    // the Torres de Serranos gate: two towers and the arch between them
    for (const x of [0, 96]) { p.r(x, 10, 54, 120, '#d9c39a'); p.r(x, 10, 4, 120, '#ead9b7'); p.r(x + 48, 10, 6, 120, '#b9a27a'); for (let i = 0; i < 54; i += 9) p.r(x + i, 2, 6, 10, '#d9c39a'); }
    p.r(54, 30, 42, 100, '#cbb48a'); p.r(54, 30, 42, 6, '#b9a27a');
    for (let y = 0; y < 40; y++) { const w = Math.round(Math.sqrt(1 - (y / 40) ** 2) * 16); p.r(75 - w, 130 - 40 + (40 - y) - 1, w * 2, 1, '#3a2e22'); }
    for (const x of [16, 112]) { p.r(x, 40, 8, 14, '#5a4a36'); p.r(x + 16, 70, 8, 14, '#5a4a36'); }
  }),
  giraffe: () => sprite(60, 110, (p) => {
    // a giraffe looking over the Bioparc fence
    p.r(10, 40, 14, 60, '#e8b04a'); for (const [x, y] of [[12, 46], [16, 60], [12, 76], [18, 88]]) p.r(x, y, 5, 5, '#a86a2a');
    p.r(6, 22, 22, 18, '#e8b04a'); p.r(4, 28, 6, 4, '#c98f3a'); p.r(10, 16, 3, 7, '#a86a2a'); p.r(20, 16, 3, 7, '#a86a2a'); p.p(22, 28, '#1b1f36');
    p.r(0, 96, 60, 14, '#6b4a2a'); for (let x = 0; x < 60; x += 8) p.r(x, 84, 3, 26, '#7a5236'); p.r(0, 88, 60, 2, '#7a5236');
    p.r(30, 60, 30, 36, '#3f8f45'); p.r(34, 54, 22, 10, '#4fa857');
  }),
  bridge: () => sprite(150, 60, (p) => {
    // one of the park's white footbridges, arching over the river
    for (let x = 0; x < 150; x++) {
      const y = Math.round(18 - Math.sin((x / 150) * Math.PI) * 16);
      p.r(x, y, 1, 7, '#f4f1ea'); p.r(x, y + 5, 1, 2, '#c9c2b4');
      if (x % 10 === 0) p.r(x, y - 10, 2, 10, '#e6e2da');
      p.r(x, y - 11, 1, 2, '#ffffff');
    }
    for (const x of [30, 120]) { p.r(x - 3, 22, 7, 38, '#d8d2c6'); p.r(x - 3, 22, 2, 38, '#efeae0'); }
  }),
  reeds: () => sprite(34, 30, (p) => {
    for (let i = 0; i < 9; i++) { const x = 2 + i * 3.4; const h = 16 + ((i * 7) % 12); p.r(Math.round(x), 30 - h, 2, h, i % 2 ? '#6d8f3a' : '#89a94a'); if (i % 3 === 0) p.r(Math.round(x), 30 - h - 4, 2, 5, '#7a5236'); }
  }),
  pedalo: () => sprite(44, 30, (p) => {
    // a swan pedal boat on the lake
    p.r(4, 16, 36, 10, '#ffffff'); p.r(8, 26, 28, 3, '#d6dbe6'); p.r(4, 16, 36, 2, '#ffffff');
    p.r(34, 2, 5, 16, '#ffffff'); p.r(36, 0, 6, 5, '#ffffff'); p.r(41, 2, 3, 2, '#ff8a1f'); p.p(38, 2, '#1b1f36');
    p.r(12, 8, 8, 9, '#1f62d8'); p.r(14, 3, 5, 5, '#e2a57c'); p.r(22, 9, 8, 8, '#d9423a'); p.r(24, 4, 5, 5, '#a8714f');
  }),
  picnic: () => sprite(56, 26, (p) => {
    // a blanket on the lawn, a basket and someone sitting
    for (let y = 0; y < 8; y++) for (let x = 0; x < 48; x += 6) p.r(x + y, 16 + y, 6, 1, ((x / 6 + y) & 1) ? '#ffffff' : '#d9423a');
    p.r(30, 10, 12, 8, '#a8794e'); p.r(30, 10, 12, 2, '#c9965f'); p.r(33, 6, 6, 4, '#7a5236');
    p.r(8, 4, 10, 13, '#38c6a8'); p.r(10, 0, 6, 5, '#e2a57c'); p.r(10, 0, 6, 2, '#3a2a20');
  }),
  smallloop: () => sprite(56, 70, (p) => loopSign(p, 'SMALL LOOP', '#2aa879')),
  bigloop: () => sprite(56, 70, (p) => loopSign(p, 'BIG LOOP', '#1f62d8')),
  speakers: () => sprite(70, 120, (p) => {
    // a concert speaker tower at the foot of the hill
    p.r(30, 30, 10, 90, '#3a3f52'); p.r(30, 30, 3, 90, '#555b72');
    p.r(10, 0, 50, 34, '#2a2e3d'); p.r(10, 0, 50, 3, '#454b62');
    for (const x of [16, 38]) { p.r(x, 8, 16, 16, '#1b1f2a'); p.r(x + 5, 13, 6, 6, '#555b72'); }
    p.r(18, 26, 34, 4, '#ff6b2c');
  }),
  stairs: () => sprite(120, 70, (p) => {
    // broad stone steps going down to the sand, with a rail
    for (let i = 0; i < 7; i++) {
      const y = i * 10;
      p.r(i * 8, y, 120 - i * 8, 10, i % 2 ? '#d8cfbf' : '#e6ddce');
      p.r(i * 8, y, 120 - i * 8, 2, '#f4ede0');
      p.r(i * 8, y + 8, 120 - i * 8, 2, '#b9ae9b');
    }
    p.r(2, 0, 3, 70, '#4a5168');
    for (let x = 0; x < 120; x += 14) p.r(x, 0, 2, 6, '#4a5168');
  }),
  gordon: () => sprite(64, 70, (p) => {
    p.r(30, 18, 4, 52, '#4a5168');
    p.r(0, 0, 64, 20, '#1f62d8'); p.r(0, 0, 64, 2, '#4a86f0');
    p.t('GORDON', 32 - textWidth('GORDON') / 2, 3, '#ffffff');
    p.t('BEACH', 32 - textWidth('BEACH') / 2, 11, '#ffffff');
  }),
};

/* ------------------------------------------------------------------ */
/* Skylines: one painted strip per zone, bottom row on the horizon     */
/* ------------------------------------------------------------------ */

export const SKY_H = 120;
/** Skylines are painted wider than the 288px design so a wider screen still has a horizon. */
export const SKY_W = 420;
export const SKY_X = (SKY_W - 288) / 2;

interface SkylinePainter { (base: Painter, lights: Painter, r: () => number): void }

const rng = (seed: number) => { let s = seed; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; };

const windowsGrid = (b: Painter, l: Painter, r: () => number, x: number, y: number, w: number, h: number, day: string, step = 4) => {
  for (let yy = y + 3; yy < y + h - 2; yy += step) for (let xx = x + 2; xx < x + w - 2; xx += step) {
    b.r(xx, yy, 2, 2, day);
    if (r() < 0.45) l.r(xx, yy, 2, 2, '#ffd66b');
  }
};

const SKYLINES: Record<string, SkylinePainter> = {
  hotels: (b, l, r) => {
    // the sea is open to the left; hotel towers line the shore on the right
    let x = 120;
    const cols = ['#f1ece2', '#e3ddd1', '#cfe0ea', '#f6efe4'];
    while (x < 360) {
      const w = 16 + Math.floor(r() * 20);
      const h = 34 + Math.floor(r() * 62);
      const c = cols[Math.floor(r() * cols.length)];
      b.r(x, SKY_H - h, w, h, c); b.r(x + w - 3, SKY_H - h, 3, h, '#b9b4aa');
      windowsGrid(b, l, r, x, SKY_H - h, w - 3, h, c === '#cfe0ea' ? '#8fb2cc' : '#c9c2b4');
      x += w + 1;
    }
    b.r(-66, SKY_H - 3, 206, 3, '#2a7fc8'); // far sea line
  },
  port: (b, l, r) => {
    b.r(-66, SKY_H - 3, 186, 3, '#2a7fc8');
    let x = 110;
    while (x < 360) { const w = 12 + Math.floor(r() * 12); const h = 40 + Math.floor(r() * 50); b.r(x, SKY_H - h, w, h, '#d9d6e2'); windowsGrid(b, l, r, x, SKY_H - h, w, h, '#b7b4c4', 5); x += w + 6; }
    for (let i = 0; i < 4; i++) { const hx = 100 + i * 46; for (let y = 0; y < 16; y++) { const w = Math.round(Math.sqrt(1 - ((16 - y) / 16) ** 2) * 20); b.r(hx + 20 - w, SKY_H - 30 + y, w * 2, 1, '#bfc3cf'); } b.r(hx, SKY_H - 14, 40, 14, '#e2ddd2'); }
    for (let i = 0; i < 10; i++) b.r(-40 + i * 14, SKY_H - 30 - (i % 3) * 6, 1, 30, '#e9e4da'); // marina masts
  },
  park: (b, l, r) => {
    // distant towers behind the trees: round, triangular and square
    const tower = (x: number, w: number, h: number, shape: number) => {
      for (let y = 0; y < h; y++) {
        const ww = shape === 1 ? Math.max(2, Math.round(w * (0.4 + 0.6 * (y / h)))) : w;
        b.r(x + Math.round((w - ww) / 2), SKY_H - 22 - h + y, ww, 1, shape === 0 ? '#c9d6e3' : '#d9dde6');
      }
      windowsGrid(b, l, r, x, SKY_H - 22 - h, w, h, '#aab9c9', 4);
    };
    tower(150, 18, 78, 0); tower(172, 18, 72, 1); tower(194, 18, 66, 2);
    for (let x = 60; x < 280; x += 30 + Math.floor(r() * 20)) { const h = 20 + Math.floor(r() * 30); b.r(x, SKY_H - 22 - h, 12, h, '#d4d8e2'); windowsGrid(b, l, r, x, SKY_H - 22 - h, 12, h, '#b3bccb', 4); }
    for (let x = -70; x < 360; x += 14) { const h = 14 + Math.floor(r() * 12); b.r(x, SKY_H - h, 20, h, '#3f7f4a'); b.r(x + 3, SKY_H - h - 3, 14, 4, '#3f7f4a'); b.r(x + 4, SKY_H - h - 2, 6, 2, '#5a9c5f'); }
  },
  river: (b, l, r) => {
    // the Reading power station's two striped chimneys stand where the river meets the sea
    for (const [x, h] of [[40, 96], [62, 88]] as const) {
      b.r(x, SKY_H - h, 9, h, '#e6e2da');
      for (let y = SKY_H - h; y < SKY_H - h + 30; y += 10) b.r(x, y, 9, 5, '#d9423a');
      l.r(x + 3, SKY_H - h + 2, 3, 2, '#ff5a4f');
    }
    b.r(24, SKY_H - 34, 70, 34, '#cfd2d9'); windowsGrid(b, l, r, 24, SKY_H - 34, 70, 34, '#a9aeb9', 6);
    let x = 120;
    while (x < 330) { const w = 14 + Math.floor(r() * 10); const h = 24 + Math.floor(r() * 40); b.r(x, SKY_H - 20 - h, w, h, '#d9d6e2'); windowsGrid(b, l, r, x, SKY_H - 20 - h, w, h, '#b7b4c4', 5); x += w + 8; }
    for (let x2 = -70; x2 < 360; x2 += 13) { const h = 12 + Math.floor(r() * 14); b.r(x2, SKY_H - h, 18, h, '#447f4c'); b.r(x2 + 3, SKY_H - h - 3, 12, 4, '#447f4c'); b.r(x2 + 4, SKY_H - h - 2, 5, 2, '#62a066'); }
  },
  hill: (b, l, r) => {
    // Givat HaMofaim: a broad grass hill with a stage at its foot, towers far behind
    for (let x = 150; x < 340; x += 26 + Math.floor(r() * 12)) { const h = 30 + Math.floor(r() * 40); b.r(x, SKY_H - 30 - h, 14, h, '#d4d8e2'); windowsGrid(b, l, r, x, SKY_H - 30 - h, 14, h, '#b3bccb', 4); }
    for (let x = -70; x < 360; x++) {
      const t = (x - 110) / 150;
      const h = Math.round(Math.max(0, 1 - t * t) * 58) + 6;
      b.r(x, SKY_H - h, 1, h, '#5aa556');
      b.r(x, SKY_H - h, 1, 2, '#7cc46a');
      if (h > 20 && (x * 7) % 23 === 0) b.r(x, SKY_H - h + 6, 1, h - 10, '#4f9a4c'); // terraces of the slope
    }
    b.r(80, SKY_H - 22, 60, 16, '#ffffff'); b.r(80, SKY_H - 26, 60, 4, '#2a2e3d'); b.r(84, SKY_H - 18, 52, 10, '#3a3f52');
    for (const x of [82, 136]) b.r(x, SKY_H - 34, 2, 12, '#2a2e3d');
    l.r(86, SKY_H - 25, 48, 2, '#ffd66b');
    for (let x2 = -70; x2 < 360; x2 += 15) { const h = 8 + Math.floor(r() * 10); if (x2 > 60 && x2 < 150) continue; b.r(x2, SKY_H - h, 16, h, '#3f7f4a'); b.r(x2 + 3, SKY_H - h - 2, 10, 3, '#5a9c5f'); }
  },
  cabanyal: (b, l, r) => {
    // low tiled houses, palms, the port cranes far off
    for (const x of [230, 262, 290]) { b.r(x, SKY_H - 70, 3, 70, '#c95f3a'); b.r(x - 18, SKY_H - 70, 30, 3, '#c95f3a'); b.r(x - 18, SKY_H - 67, 2, 10, '#c95f3a'); }
    let x = -70;
    while (x < 210) { const w = 16 + Math.floor(r() * 12); const h = 16 + Math.floor(r() * 18); const c = ['#f2ead8', '#e8c547', '#9fc4e6', '#f4d1c0'][Math.floor(r() * 4)]; b.r(x, SKY_H - h, w, h, c); b.r(x, SKY_H - h, w, 2, '#c9b38f'); windowsGrid(b, l, r, x, SKY_H - h, w, h, '#7a8fa8', 5); x += w; }
    b.r(200, SKY_H - 3, 160, 3, '#2a7fc8'); // the sea opens on the right
  },
  modern: (b, l, r) => {
    let x = -70;
    while (x < 360) { const w = 18 + Math.floor(r() * 16); const h = 30 + Math.floor(r() * 46); const c = ['#e9e2d2', '#d8d2c6', '#f0e6cf', '#cfd6df'][Math.floor(r() * 4)]; b.r(x, SKY_H - h, w, h, c); b.r(x + w - 3, SKY_H - h, 3, h, '#b9b1a1'); windowsGrid(b, l, r, x, SKY_H - h, w - 3, h, '#8e98a8', 4); x += w + 2; }
    for (let x2 = -70; x2 < 360; x2 += 22) { b.r(x2 + 9, SKY_H - 22, 2, 22, '#7a5236'); b.r(x2 + 2, SKY_H - 26, 16, 6, '#3f8f45'); }
  },
  oldcity: (b, l, r) => {
    let x = -70;
    while (x < 360) {
      const w = 18 + Math.floor(r() * 16); const h = 24 + Math.floor(r() * 26);
      const c = ['#e9c99a', '#f0dcb6', '#e6b88f', '#f4e6cc'][Math.floor(r() * 4)];
      b.r(x, SKY_H - h, w, h, c); b.r(x, SKY_H - h, w, 2, '#c9a679');
      windowsGrid(b, l, r, x, SKY_H - h, w, h, '#8e7a5e', 5); x += w;
    }
    // a bell tower and a tiled dome
    b.r(70, SKY_H - 96, 16, 70, '#e6c48f'); b.r(68, SKY_H - 100, 20, 6, '#c9a679'); b.r(73, SKY_H - 88, 4, 8, '#5a4a36'); b.r(79, SKY_H - 88, 4, 8, '#5a4a36');
    for (let y = 0; y < 18; y++) { const w = Math.round(Math.sqrt(1 - ((18 - y) / 18) ** 2) * 18); b.r(190 - w, SKY_H - 70 + y, w * 2, 1, y % 4 < 2 ? '#2f7fbf' : '#f0b429'); }
    b.r(172, SKY_H - 52, 36, 24, '#f0dcb6');
  },
  turia: (b, l, r) => {
    for (let x = -66; x < 360; x += 26) { b.r(x, SKY_H - 18, 22, 8, '#e3d7c1'); for (let i = 0; i < 4; i++) b.r(x + 2 + i * 5, SKY_H - 10, 3, 10, '#e3d7c1'); } // stone bridge arches
    let x = -70;
    while (x < 296) { const h = 26 + Math.floor(r() * 26); b.r(x, SKY_H - 18 - h, 16, h, '#f0dcb6'); windowsGrid(b, l, r, x, SKY_H - 18 - h, 16, h, '#a08c6c', 5); x += 18 + Math.floor(r() * 10); }
    for (let x2 = -70; x2 < 300; x2 += 12) { const h = 10 + Math.floor(r() * 10); b.r(x2, SKY_H - h - 18, 16, h, '#3f7f4a'); }
  },
  arts: (b) => {
    // white sculpted buildings over water
    const dome = (cx: number, w: number, h: number) => { for (let y = 0; y < h; y++) { const ww = Math.round(Math.sqrt(1 - ((h - y) / h) ** 2) * w); b.r(cx - ww, SKY_H - h + y, ww * 2, 1, y % 5 ? '#ffffff' : '#dfe5ee'); } };
    dome(60, 44, 34);
    for (let i = 0; i < 9; i++) b.r(108 + i * 6, SKY_H - 46 + Math.abs(4 - i) * 4, 3, 46 - Math.abs(4 - i) * 4, '#ffffff'); // a comb of ribs
    dome(210, 56, 22);
    b.r(-66, SKY_H - 4, 420, 4, '#7fd3ee');
  },
};

export interface CourseArt {
  deco: Record<string, HTMLCanvasElement>;
  fans: HTMLCanvasElement[];
  skylines: Record<string, { base: HTMLCanvasElement; lights: HTMLCanvasElement }>;
}

export function buildCourseArt(course: Course): CourseArt {
  const deco: Record<string, HTMLCanvasElement> = {};
  const keys = new Set<string>(['lamp', 'bush', 'palm']);
  for (const z of course.zones) for (const [k] of [...z.decoLeft, ...z.decoRight]) keys.add(k);
  if (course.id === 'yarkon') { keys.add('stairs'); keys.add('gordon'); }
  for (const k of keys) if (ART[k]) deco[k] = ART[k]();
  const shirts = ['#ff6b2c', '#1f62d8', '#f0b429', '#38c6a8', '#ffffff', '#d9423a'];
  const skins = ['#e2a57c', '#a8714f', '#f0c19c', '#c0805a'];
  const hairs = ['#3a2a20', '#121010', '#c88a3a', '#1f1a17'];
  const fans: HTMLCanvasElement[] = [];
  for (let i = 0; i < 8; i++) {
    const sign = i % 2 === 0 ? course.signs[(i / 2) % course.signs.length] : null;
    fans.push(fan(shirts[i % shirts.length], skins[i % skins.length], hairs[(i * 3) % hairs.length], sign, i % 3 !== 2));
  }
  const skylines: CourseArt['skylines'] = {};
  for (const z of course.zones) {
    if (skylines[z.skyline]) continue;
    const base = newCanvas(SKY_W, SKY_H);
    const lights = newCanvas(SKY_W, SKY_H);
    const mk = (c: HTMLCanvasElement): Painter => {
      const ctx = c.getContext('2d')!;
      ctx.translate(SKY_X, 0);
      return { ctx, r: (x, y, w, h, col) => { ctx.fillStyle = col; ctx.fillRect(x, y, w, h); }, p: (x, y, col) => { ctx.fillStyle = col; ctx.fillRect(x, y, 1, 1); }, t: () => undefined };
    };
    SKYLINES[z.skyline](mk(base), mk(lights), rng(z.skyline.length * 977 + 13));
    skylines[z.skyline] = { base, lights };
  }
  return { deco, fans, skylines };
}
