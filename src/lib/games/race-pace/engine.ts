/*
 * Race Pace — an original 3-lane endless runner for the Madregot running club.
 *
 * One engine for every host: the web app's game screen, the demo page and the
 * iPhone app's bundled copy. It only needs the canvas it is given: menus,
 * scores and storage belong to the host, which hears about the game through
 * `onState`.
 *
 * Everything is drawn in code at a low resolution (GAME_W x GAME_H) and scaled
 * up with nearest-neighbour by the host's CSS (`image-rendering: pixelated`).
 */

import { RGB, hex, css, mix, textWidth, drawText, drawLabel, Painter, sprite, BAYER4 } from './pixels';
import { COURSES, CourseId, Course, DecoPick, zoneAt, mirrorZone, Zone, Leg, LatLon, ForkWay, buildCourseArt, CourseArt, GROUND, SURFACE, WALK, SKY_H, SKY_W, SKY_X, Ground } from './courses';
import { gameTargetSpeed } from './scores';
/** The same rule as the web screen's, for the iPhone app's page, which gets only this engine. */
export { isNewPersonalBest } from './scores';
export { COURSES, COURSE_LIST } from './courses';
export type { CourseId, Course } from './courses';

export const GAME_W = 288;
export const GAME_H = 512;

export type GameState = 'ready' | 'running' | 'paused' | 'revive' | 'over';

export interface StateInfo {
  /** Metres run in this run so far (whole metres). */
  meters: number;
  /** Energy gels carried. */
  gels: number;
  /** Seconds left to take a gel while in `revive`. */
  reviveSecondsLeft: number;
  /** Gels used in this run. */
  gelsUsed: number;
  /** Run time in ms, pauses excluded. */
  durationMs: number;
}

export type GameAction = 'left' | 'right' | 'jump' | 'slide';

export interface RacePaceOptions {
  canvas: HTMLCanvasElement;
  /** Element that listens for swipes. Defaults to the canvas. */
  touchTarget?: HTMLElement;
  /** Listen to the keyboard on window (arrows, WASD, space). Default true. */
  keyboard?: boolean;
  onState?: (state: GameState, info: StateInfo) => void;
  /** Metres. Draws a line across the road where the runner passes it. */
  personalBest?: number | null;
  clubBest?: number | null;
  muted?: boolean;
  /** Seconds the revive offer stays up. Default 5. */
  reviveSeconds?: number;
  seed?: number;
  course?: CourseId;
  /** The club pack the player runs with. It changes only the pace readout, never how hard the game is. */
  pack?: PackId;
  /** Which runner the player runs as. */
  character?: CharacterId;
  /** No screen shake. */
  reducedMotion?: boolean;
  /** For tests and screenshots: start further along, or never crash. */
  debug?: { startAt?: number; noCrash?: boolean; gels?: number; way?: -1 | 0 | 1 };
}

export interface RacePaceHandle {
  start(): void;
  /** Use a gel to keep running. False when there is none or nothing to revive. */
  revive(): boolean;
  /** Decline the revive offer and end the run. */
  giveUp(): void;
  /** End the run now (from running, paused or revive). */
  finish(): void;
  /** Back to the start screen's world, no run. */
  reset(): void;
  pause(): void;
  resume(): void;
  act(action: GameAction): void;
  setBests(b: { personalBest?: number | null; clubBest?: number | null }): void;
  setMuted(muted: boolean): void;
  /** Width of the game picture in game pixels (height stays 512). Use the screen's aspect so nothing is cropped. */
  resize(width: number): void;
  /** Change course. Only between runs. */
  setCourse(id: CourseId): void;
  setPack(id: PackId): void;
  setCharacter(id: CharacterId): void;
  state(): GameState;
  destroy(): void;
}

/* ------------------------------------------------------------------ */
/* Projection                                                          */
/* ------------------------------------------------------------------ */

/**
 * The club's three packs. Each one reaches its own pace at top speed, but the game runs
 * at the same speed for all of them: a pack changes the readout, so no pack has it easier.
 */
export type PackId = 1 | 2 | 3;
export const PACKS: Record<PackId, { topPace: number }> = { 1: { topPace: 210 }, 2: { topPace: 220 }, 3: { topPace: 225 } };
const START_PACE = 300;
/** The pace shown for a game speed, in seconds per km, for one pack. */
export function paceFor(speed: number, pack: PackId = 1) {
  const f = Math.max(0, Math.min(1, (speed - 11) / 13));
  return Math.round(START_PACE - f * (START_PACE - PACKS[pack].topPace));
}

const HORIZON = 190;
/** Pixels between lane centres at the runner's depth. */
const L0 = 84;
const D = 3;
const F = L0 * D;
/** Camera height: puts the runner's feet at y = 470. */
const CAMH = (470 - HORIZON) / L0;
const ZMAX = 46;
const RUNNER_Y = HORIZON + CAMH * L0;

const scaleAt = (z: number) => F / (z + D);
const yAt = (z: number) => HORIZON + CAMH * scaleAt(z);

interface Palette {
  sky0: RGB; sky1: RGB; sky2: RGB; sun: RGB;
  city: RGB; cityHi: RGB;
  grass0: RGB; grass1: RGB;
  walk0: RGB; walk1: RGB;
  road0: RGB; road1: RGB; line: RGB;
  tint: RGB; dark: number; windows: number; stars: number;
}

const P = (o: Record<string, string | number>): Palette => {
  const out: Record<string, RGB | number> = {};
  for (const [k, v] of Object.entries(o)) out[k] = typeof v === 'number' ? v : hex(v);
  return out as unknown as Palette;
};

/** Time of day moves with the distance: a long run goes into the evening and the night. */
const DAY_KEYS: Array<[number, Palette]> = [
  [0, P({ sky0: '#3f8fe0', sky1: '#79bdf2', sky2: '#c6e8fb', sun: '#fff6c9', city: '#8fb3d6', cityHi: '#a9c7e3', grass0: '#5cb85a', grass1: '#52ab50', walk0: '#d6d1c6', walk1: '#ccc6ba', road0: '#5a5f6e', road1: '#555a68', line: '#f4f1e6', tint: '#ffffff', dark: 0, windows: 0, stars: 0 })],
  [3000, P({ sky0: '#3d7fd0', sky1: '#8fbde8', sky2: '#f6d9a8', sun: '#ffe08a', city: '#9aa7c4', cityHi: '#b6bdd2', grass0: '#6ab352', grass1: '#5fa64a', walk0: '#dccdb4', walk1: '#d1c1a8', road0: '#5f5d68', road1: '#595762', line: '#f6efdc', tint: '#fff3dc', dark: 0.04, windows: 0, stars: 0 })],
  [5000, P({ sky0: '#3b3f8f', sky1: '#d0628a', sky2: '#ffb36b', sun: '#ffcf6b', city: '#6a5284', cityHi: '#83659a', grass0: '#5e9150', grass1: '#558648', walk0: '#c9a99a', walk1: '#bd9e90', road0: '#544c62', road1: '#4f475c', line: '#f3dcc8', tint: '#ffd0b0', dark: 0.12, windows: 0.4, stars: 0 })],
  [7000, P({ sky0: '#0c1233', sky1: '#1c2a5c', sky2: '#3b3f78', sun: '#e8ecff', city: '#232a52', cityHi: '#2c3463', grass0: '#2c4c3f', grass1: '#284538', walk0: '#5c6076', walk1: '#565a70', road0: '#31354a', road1: '#2e3246', line: '#c9cfe6', tint: '#7d8fd6', dark: 0.36, windows: 1, stars: 1 })],
  [9000, P({ sky0: '#0c1233', sky1: '#1c2a5c', sky2: '#3b3f78', sun: '#e8ecff', city: '#232a52', cityHi: '#2c3463', grass0: '#2c4c3f', grass1: '#284538', walk0: '#5c6076', walk1: '#565a70', road0: '#31354a', road1: '#2e3246', line: '#c9cfe6', tint: '#7d8fd6', dark: 0.36, windows: 1, stars: 1 })],
  [10700, P({ sky0: '#4a5aa8', sky1: '#e48aa0', sky2: '#ffd2a0', sun: '#fff0b8', city: '#7d7aa3', cityHi: '#9692b8', grass0: '#5aa35a', grass1: '#509650', walk0: '#d2c6c0', walk1: '#c7bbb5', road0: '#585868', road1: '#535363', line: '#f4ece4', tint: '#ffe4d8', dark: 0.08, windows: 0.2, stars: 0 })],
  [12000, P({ sky0: '#3f8fe0', sky1: '#79bdf2', sky2: '#c6e8fb', sun: '#fff6c9', city: '#8fb3d6', cityHi: '#a9c7e3', grass0: '#5cb85a', grass1: '#52ab50', walk0: '#d6d1c6', walk1: '#ccc6ba', road0: '#5a5f6e', road1: '#555a68', line: '#f4f1e6', tint: '#ffffff', dark: 0, windows: 0, stars: 0 })],
];
const DAY_LEN = 12000; // one course lap is a day: morning on the beach, sunset on the hill

function paletteAt(meters: number): Palette {
  const m = meters % DAY_LEN;
  let i = 0;
  while (i < DAY_KEYS.length - 2 && DAY_KEYS[i + 1][0] <= m) i++;
  const [m0, a] = DAY_KEYS[i];
  const [m1, b] = DAY_KEYS[i + 1];
  const t = Math.min(1, Math.max(0, (m - m0) / (m1 - m0)));
  const out: Record<string, RGB | number> = {};
  for (const k of Object.keys(a) as Array<keyof Palette>) {
    const va = a[k];
    const vb = b[k];
    out[k] = typeof va === 'number' ? va + ((vb as number) - va) * t : mix(va, vb as RGB, t);
  }
  return out as unknown as Palette;
}

export interface Kit {
  jersey: string; jerseyDark: string; jerseyLight: string; jerseyText: string | null;
  skin: string; skinDark: string; hair: string; hairLight: string;
  shorts: string; shortsLight: string; band: string | null;
  upper: string; upperDark: string; midsole: string; midsoleDark: string;
  /** Extras for a club member's own look. */
  tee?: boolean; // short sleeves rather than a singlet
  cap?: string; capDark?: string; // worn backwards
  glasses?: string; lens?: string;
  beard?: string;
  sock?: string; sockDark?: string; sockHigh?: boolean; sockStripe?: string | null; sockStar?: string;
  shortsLong?: boolean;
  watch?: string;
}

export const CLUB_KIT: Kit = {
  jersey: '#1f62d8', jerseyDark: '#1548a6', jerseyLight: '#4a86f0', jerseyText: 'MADREGOT',
  skin: '#e2a57c', skinDark: '#c0805a', hair: '#3a2a20', hairLight: '#5c4332',
  shorts: '#1b2240', shortsLight: '#2d3866', band: '#ffffff',
  upper: '#f5f7fb', upperDark: '#c5cedd', midsole: '#ff8a1f', midsoleDark: '#d9600c',
};

const OTHER_KITS: Kit[] = [
  { ...CLUB_KIT, jersey: '#d9423a', jerseyDark: '#a92f29', jerseyLight: '#f06a5f', jerseyText: null, hair: '#1f1a17', hairLight: '#3b322c', band: null, midsole: '#f2f2f2', midsoleDark: '#c8c8c8', upper: '#2b2f3a', upperDark: '#1d2029' },
  { ...CLUB_KIT, jersey: '#f0b429', jerseyDark: '#c98f12', jerseyLight: '#ffd060', jerseyText: null, skin: '#a8714f', skinDark: '#87573b', hair: '#121010', hairLight: '#2c2622', band: '#d9423a', midsole: '#38c6a8', midsoleDark: '#22977f' },
  { ...CLUB_KIT, jersey: '#7c4dd6', jerseyDark: '#5c35a8', jerseyLight: '#9d74ee', jerseyText: null, skin: '#f0c19c', skinDark: '#d39d77', hair: '#c88a3a', hairLight: '#e0a95a', band: null, midsole: '#ff5fa2', midsoleDark: '#d8407f' },
];

/** Runners a player can pick. Josel and Shalev are drawn after two of the club's own runners. */
export type CharacterId = 'club' | 'josel' | 'shalev';
const JOSEL: Kit = {
  ...CLUB_KIT, jersey: '#e9dfc6', jerseyDark: '#c9bd9f', jerseyLight: '#f7f0dc', jerseyText: null, tee: true,
  skin: '#d9a07a', skinDark: '#b77f5a', hair: '#2a1e17', hairLight: '#43322a', band: null,
  cap: '#4a4d57', capDark: '#33363f', glasses: '#f4f4f6', lens: '#2f3a4c', beard: '#24190f',
  shorts: '#1d1f27', shortsLight: '#30333f', shortsLong: true,
  sock: '#f4f5fa', sockDark: '#d3d6e0', sockHigh: true, sockStripe: null, sockStar: '#1d1f27',
  upper: '#3f9fb4', upperDark: '#2c7c8f', midsole: '#2f8aa0', midsoleDark: '#1f6b7d', watch: '#2a2b35',
};
const SHALEV: Kit = {
  ...CLUB_KIT, jersey: '#f6f6f3', jerseyDark: '#d6d8dc', jerseyLight: '#ffffff', jerseyText: null, tee: true,
  skin: '#dca37d', skinDark: '#bb825c', hair: '#3a2a20', hairLight: '#5c4332', band: null,
  cap: '#33353b', capDark: '#22242a', beard: '#b0805f', // light stubble
  shorts: '#5f6670', shortsLight: '#767e8a',
  sock: '#20253f', sockDark: '#151a30', sockStripe: null,
  upper: '#7cc8e2', upperDark: '#58a9c6', midsole: '#e9f6fb', midsoleDark: '#b9d9e6', watch: '#1b1d24',
};
export const CHARACTERS: Array<{ id: CharacterId; name: string; kit: Kit }> = [
  { id: 'club', name: 'Club runner', kit: CLUB_KIT },
  { id: 'josel', name: 'Josel', kit: JOSEL },
  { id: 'shalev', name: 'Shalev', kit: SHALEV },
];
export const kitFor = (id: CharacterId | undefined) => (CHARACTERS.find((c) => c.id === id) ?? CHARACTERS[0]).kit;

const RW = 48; // runner sprite size, at the runner's depth
const RH = 76;

type RunPose = 'run0' | 'run1' | 'run2' | 'run3' | 'run4' | 'run5' | 'run6' | 'run7';
type Pose = RunPose | 'jump' | 'slide' | 'fall';
/** Eight frames make one full stride: left foot up at 2, right foot up at 6. */
const RUN_POSES: RunPose[] = ['run0', 'run1', 'run2', 'run3', 'run4', 'run5', 'run6', 'run7'];
const ALL_POSES: Pose[] = [...RUN_POSES, 'jump', 'slide', 'fall'];

/** The runner, seen from behind. Feet on the bottom row. Light comes from the top left. */
function paintRunner(p: Painter, pose: Pose, k: Kit) {
  if (pose === 'slide') return paintSlide(p, k);
  const run = pose.startsWith('run') ? Number(pose[3]) : -1;
  const ph = run >= 0 ? (run / 8) * Math.PI * 2 : 0;
  // how high each foot is off the road, and how far each arm has swung back (+) or forward (-)
  let liftL: number, liftR: number, swing: number;
  if (run >= 0) {
    liftL = Math.round(Math.max(0, Math.sin(ph)) * 12);
    liftR = Math.round(Math.max(0, -Math.sin(ph)) * 12);
    swing = Math.sin(ph); // left arm forward while the left foot is up
  } else if (pose === 'jump') { liftL = 10; liftR = 7; swing = 0; } else { liftL = 3; liftR = 12; swing = 0; }
  // the body rides highest just after push-off and lowest at mid-stance
  const by = run >= 0 ? (Math.abs(Math.cos(ph)) > 0.7 ? 1 : 0) : pose === 'jump' ? -2 : 0;
  const sway = run >= 0 ? Math.round(Math.sin(ph) * 0.8) : 0;
  const SOCK = k.sock ?? '#f4f5fa';
  const SOCK_D = k.sockDark ?? '#cfd3e0';
  const sockH = k.sockHigh ? 7 : 3;
  const SOLE = '#2a2b35';

  const shoe = (x: number, y: number, up: boolean) => {
    if (up) {
      // a lifted foot shows the camera its thick sole, rocker and outsole lugs
      p.r(x, y, 9, 2, k.upper);
      p.r(x + 6, y, 3, 2, k.upperDark);
      p.r(x - 1, y + 2, 11, 4, k.midsole);
      p.r(x - 1, y + 2, 11, 1, k.jersey); // heel counter, club blue
      p.r(x + 7, y + 3, 3, 3, k.midsoleDark);
      p.r(x, y + 4, 9, 2, SOLE);
      p.p(x + 2, y + 4, '#454857'); p.p(x + 5, y + 5, '#454857'); p.p(x + 7, y + 4, '#454857');
    } else {
      p.r(x, y, 9, 3, k.upper);
      p.r(x + 6, y, 3, 3, k.upperDark);
      p.r(x + 3, y, 3, 2, k.jersey); // heel tab
      p.r(x - 1, y + 3, 11, 4, k.midsole); // max-cushion midsole, wider than the upper
      p.r(x - 1, y + 3, 11, 1, '#ffb066');
      p.r(x + 7, y + 4, 3, 2, k.midsoleDark);
      p.r(x + 1, y + 4, 2, 1, '#ffffff'); // the swoosh-free logo dash on the heel
      p.r(x - 1, y + 7, 11, 1, SOLE);
    }
  };
  const leg = (x: number, lift: number, side: -1 | 1) => {
    const top = 50 + by;
    const bottom = 67 - lift;
    const h = bottom - top;
    // thigh, then the calf, which bulges a pixel as the knee folds
    p.r(x, top, 7, h, k.skin);
    p.r(x + 5, top, 2, h, k.skinDark);
    if (h > 10) {
      p.r(x + (side < 0 ? -1 : 7), top + Math.round(h * 0.45), 1, Math.round(h * 0.3), k.skin);
      p.r(x + 1, top + Math.round(h * 0.38), 4, 1, k.skinDark); // back of the knee
    }
    const sh = Math.min(sockH, Math.max(2, h - 2));
    p.r(x, bottom - sh, 7, sh, SOCK);
    if (k.sockStripe !== null) p.r(x, bottom - 2, 7, 1, k.sockStripe ?? k.jersey); // sock stripe
    if (k.sockStar && sh >= 5) { p.p(x + 3, bottom - sh + 1, k.sockStar); p.r(x + 2, bottom - sh + 2, 3, 1, k.sockStar); p.p(x + 3, bottom - sh + 3, k.sockStar); }
    p.r(x + 5, bottom - sh, 2, sh, SOCK_D);
    shoe(x - 1, bottom, lift >= 6);
  };
  // the planted leg is drawn last so it sits in front
  if (liftL >= liftR) { leg(15, liftL, -1); leg(27, liftR, 1); } else { leg(27, liftR, 1); leg(15, liftL, -1); }

  // shorts: split hems, waistband, a crease down the middle
  const sy = 42 + by;
  p.r(12 + sway, sy, 25, 10, k.shorts);
  p.r(12 + sway, sy, 25, 2, k.shortsLight);
  p.r(12 + sway, sy + 2, 3, 8, k.shortsLight);
  p.r(24 + sway, sy + 4, 1, 6, '#0f1428');
  p.r(12 + sway, sy + 9, 2, 1, '#0f1428'); p.r(35 + sway, sy + 9, 2, 1, '#0f1428'); // side splits
  p.r(17 + sway, sy + 3, 4, 1, k.shortsLight); // the gel pocket
  if (k.shortsLong) { p.r(13 + sway, sy + 9, 10, 6, k.shorts); p.r(26 + sway, sy + 9, 10, 6, k.shorts); p.r(13 + sway, sy + 9, 2, 6, k.shortsLight); } // tight shorts to the knee

  // arms: upper arm, elbow, forearm, hand. A forward arm is bent and short; a back arm hangs longer.
  const arm = (x: number, s: number, out: -1 | 1) => {
    const y = 23 + by;
    if (pose === 'fall') { p.r(x + out * 3, y - 6, 4, 18, k.skin); p.r(x + out * 3, y - 9, 4, 3, k.skinDark); return; }
    if (pose === 'jump') { p.r(x + out * 2, y - 2, 4, 9, k.skin); p.r(x + out * 4, y - 6, 4, 5, k.skin); p.r(x + out * 4, y - 9, 4, 3, k.skinDark); return; }
    const back = s > 0; // swung back: the hand drops below the hip
    const upper = 9;
    const fore = back ? Math.round(6 + s * 7) : Math.round(6 + s * 3);
    p.r(x, y, 4, upper, k.skin);
    p.r(x + 3, y, 1, upper, k.skinDark);
    const ex = x + (back ? 0 : out); // a bent elbow points out
    p.r(ex, y + upper, 4, Math.max(2, fore), back ? k.skin : k.skinDark);
    p.r(ex + 3, y + upper, 1, Math.max(2, fore), k.skinDark);
    const hy = y + upper + Math.max(2, fore);
    p.r(ex, hy, 4, 3, k.skinDark);
    p.p(ex + (out < 0 ? 0 : 3), hy + 1, k.skin);
  };
  arm(3 + sway, swing * -1, -1);
  arm(41 + sway, swing, 1);

  // singlet: armholes, side seams, a fold at the small of the back
  const tY = 21 + by;
  const tx = 7 + sway;
  p.r(tx, tY + 1, 34, 18, k.jersey);
  p.r(tx + 1, tY, 32, 1, k.jersey);
  p.r(tx + 2, tY + 19, 30, 3, k.jersey);
  p.r(tx, tY + 1, 2, 18, k.jerseyLight);
  p.r(tx + 2, tY + 1, 1, 6, k.jerseyLight);
  p.r(tx + 30, tY + 1, 4, 18, k.jerseyDark);
  p.r(tx + 2, tY + 21, 30, 1, k.jerseyDark);
  p.r(tx + 13, tY, 8, 2, k.jerseyDark); // back neckline
  p.r(tx + 3, tY + 15, 7, 1, k.jerseyDark); // folds where the singlet tucks in
  p.r(tx + 24, tY + 16, 6, 1, k.jerseyDark);
  p.r(tx - 1, tY + 1, 2, 4, k.skin); p.r(tx + 33, tY + 1, 2, 4, k.skinDark); // shoulders through the armholes
  if (k.jerseyText) {
    p.t(k.jerseyText, tx + 17 - textWidth(k.jerseyText) / 2, tY + 6, '#ffffff');
    p.r(tx + 6, tY + 12, 22, 1, k.jerseyLight); // a white-blue trim line under the name
  } else if (!k.tee) p.r(tx + 6, tY + 7, 22, 2, k.jerseyLight); // stripe on the other clubs' kit

  if (k.tee && pose !== 'fall' && pose !== 'jump') {
    // short sleeves over the shoulders instead of the singlet's armholes
    p.r(tx - 3, tY + 1, 6, 8, k.jersey); p.r(tx - 3, tY + 1, 2, 8, k.jerseyLight);
    p.r(tx + 31, tY + 1, 6, 8, k.jersey); p.r(tx + 35, tY + 1, 2, 8, k.jerseyDark);
  }
  if (k.watch && pose !== 'fall' && pose !== 'jump') p.r(41 + sway, 23 + by + 15, 4, 2, k.watch);
  // neck and head
  const hx = 18 + sway;
  p.r(hx + 3, 17 + by, 6, 5, k.skinDark);
  p.r(hx + 3, 17 + by, 2, 5, k.skin);
  p.r(hx, 5 + by, 12, 14, k.hair);
  p.r(hx - 1, 7 + by, 14, 10, k.hair);
  p.r(hx + 1, 5 + by, 5, 2, k.hairLight);
  p.r(hx, 7 + by, 2, 5, k.hairLight);
  p.r(hx + 3, 8 + by, 1, 4, k.hairLight); // strands catching the light
  p.r(hx + 7, 7 + by, 1, 3, k.hairLight);
  p.r(hx + 9, 13 + by, 3, 4, '#1a120d'); // shadow under the crown
  p.r(hx - 2, 11 + by, 1, 4, k.skin); // ears
  p.p(hx - 2, 12 + by, k.skinDark);
  p.r(hx + 13, 11 + by, 1, 4, k.skinDark);
  if (k.beard) { p.r(hx - 1, 15 + by, 2, 3, k.beard); p.r(hx + 11, 15 + by, 2, 3, k.beard); } // jaw, seen from behind
  if (k.glasses) { p.r(hx - 2, 10 + by, 3, 1, k.glasses); p.r(hx + 11, 10 + by, 3, 1, k.glasses); } // the arms over the ears
  if (k.cap) {
    // a cap worn backwards: the crown, then the brim pointing at the camera
    p.r(hx - 1, 4 + by, 14, 6, k.cap); p.r(hx, 3 + by, 12, 1, k.cap); p.r(hx, 4 + by, 4, 2, k.capDark ?? k.cap);
    p.r(hx + 1, 9 + by, 10, 3, k.capDark ?? k.cap); p.r(hx + 2, 12 + by, 8, 1, k.capDark ?? k.cap);
    p.r(hx + 4, 8 + by, 4, 1, '#d7dbe6'); // the strap's buckle
  }
  if (k.band) { p.r(hx - 1, 9 + by, 14, 2, k.band); p.r(hx + 9, 9 + by, 4, 2, '#d7dbe6'); p.r(hx + 10, 11 + by, 2, 3 + (run >= 0 ? run % 2 : 0), k.band); }
}

function paintSlide(p: Painter, k: Kit) {
  const o = 32; // everything sits low
  // shoes, soles to the camera, spread out in front
  for (const x of [8, 30]) {
    p.r(x, o + 34, 10, 2, k.upper);
    p.r(x, o + 36, 10, 5, k.midsole);
    p.r(x + 1, o + 37, 8, 3, '#2a2b35');
    p.r(x, o + 41, 10, 1, k.midsoleDark);
  }
  p.r(11, o + 26, 26, 9, k.shorts);
  p.r(11, o + 26, 26, 2, k.shortsLight);
  // arms out to the sides, hands on the road
  p.r(0, o + 22, 9, 4, k.skin);
  p.r(39, o + 22, 9, 4, k.skinDark);
  // singlet, leaning back
  p.r(8, o + 10, 32, 16, k.jersey);
  p.r(8, o + 10, 2, 16, k.jerseyLight);
  p.r(36, o + 10, 4, 16, k.jerseyDark);
  if (k.jerseyText) p.t(k.jerseyText, 24 - textWidth(k.jerseyText) / 2, o + 15, '#ffffff');
  // head, tipped back
  p.r(18, o, 12, 11, k.hair);
  p.r(19, o, 5, 2, k.hairLight);
  if (k.band) p.r(18, o + 3, 12, 2, k.band);
}

/** Front view for the start screen: chest text, face and the shoes. */
export function paintRunnerFront(p: Painter, k: Kit = CLUB_KIT) {
  // shoes
  for (const x of [13, 27]) {
    p.r(x, 66, 10, 4, k.upper);
    p.r(x + 2, 66, 6, 1, k.upperDark);
    p.r(x - 1, 70, 12, 5, k.midsole);
    p.r(x - 1, 74, 12, 1, k.midsoleDark);
    p.r(x - 1, 75, 12, 1, '#2a2b35');
  }
  // legs and socks
  p.r(15, 50, 7, 14, k.skin); p.r(27, 50, 7, 14, k.skin);
  p.r(15, 50, 2, 14, k.skinDark);
  const sock = k.sock ?? '#f2f2f2';
  const sh = k.sockHigh ? 8 : 3;
  p.r(15, 66 - sh, 7, sh, sock); p.r(27, 66 - sh, 7, sh, sock);
  if (k.sockStar) for (const x of [18, 30]) { p.p(x, 60, k.sockStar); p.r(x - 1, 61, 3, 1, k.sockStar); p.p(x, 62, k.sockStar); }
  // shorts
  p.r(12, 42, 25, 10, k.shorts); p.r(12, 42, 25, 2, k.shortsLight); p.r(24, 47, 1, 5, '#0f1428');
  if (k.shortsLong) { p.r(13, 52, 10, 5, k.shorts); p.r(26, 52, 10, 5, k.shorts); }
  // arms
  p.r(3, 23, 4, 20, k.skin); p.r(3, 43, 4, 3, k.skinDark);
  p.r(41, 23, 4, 20, k.skinDark); p.r(41, 43, 4, 3, k.skinDark);
  if (k.watch) p.r(3, 38, 4, 2, k.watch);
  // top
  p.r(7, 22, 34, 18, k.jersey); p.r(8, 21, 32, 1, k.jersey); p.r(9, 40, 30, 3, k.jersey);
  p.r(7, 22, 2, 18, k.jerseyLight); p.r(37, 22, 4, 18, k.jerseyDark);
  if (k.tee) { p.r(2, 21, 7, 8, k.jersey); p.r(39, 21, 7, 8, k.jerseyDark); p.r(20, 21, 8, 2, k.skin); p.r(31, 26, 3, 3, '#2a2b35'); } // sleeves, a round neck, a small logo
  else { p.r(19, 21, 10, 3, k.skin); p.r(21, 24, 6, 1, k.skin); } // v-neck
  if (k.jerseyText) p.t(k.jerseyText, 24 - textWidth(k.jerseyText) / 2, 28, '#ffffff');
  // head
  p.r(21, 18, 6, 4, k.skinDark);
  p.r(18, 6, 12, 13, k.skin);
  p.r(17, 8, 14, 9, k.skin);
  p.r(18, 4, 12, 4, k.hair); p.r(17, 6, 2, 5, k.hair); p.r(29, 6, 2, 5, k.hair);
  if (k.cap) { p.r(17, 3, 14, 5, k.cap); p.r(18, 2, 12, 1, k.cap); p.r(17, 7, 14, 1, k.capDark ?? k.cap); }
  if (k.band) p.r(17, 8, 14, 2, k.band);
  if (k.beard) { p.r(17, 13, 2, 5, k.beard); p.r(29, 13, 2, 5, k.beard); p.r(18, 16, 12, 3, k.beard); p.r(21, 15, 6, 1, k.beard); }
  if (k.glasses) {
    // white wraparound sunglasses
    p.r(17, 10, 14, 4, k.glasses); p.r(18, 11, 5, 2, k.lens ?? '#2f3a4c'); p.r(25, 11, 5, 2, k.lens ?? '#2f3a4c');
  } else { p.r(20, 12, 2, 2, '#1b1f36'); p.r(26, 12, 2, 2, '#1b1f36'); } // eyes
  if (k.beard) { p.r(22, 17, 4, 1, '#f2e6dc'); } // a smile through the beard
  else { p.r(22, 16, 4, 1, k.skinDark); p.r(21, 15, 1, 1, k.skinDark); p.r(26, 15, 1, 1, k.skinDark); }
}

/** Side view of the shoe, for the kit card. Chunky rocker midsole, wordmark on the midsole. */
export function paintShoeSide(p: Painter, k: Kit = CLUB_KIT, mark = 'HOKA') {
  // upper: high padded heel collar on the left, toe box low on the right
  p.r(3, 1, 9, 2, k.upper);
  p.r(2, 3, 16, 2, k.upper);
  p.r(2, 5, 26, 2, k.upper);
  p.r(2, 7, 33, 2, k.upper);
  p.r(2, 9, 37, 2, k.upper);
  p.r(3, 1, 3, 9, k.jersey); // heel tab
  for (let i = 0; i < 5; i++) p.r(14 + i * 3, 3 + Math.floor(i * 0.9), 2, 2, k.jersey); // laces
  p.r(28, 7, 9, 4, k.upperDark); // toe overlay
  // max-cushion midsole: thick under the heel, rockered up at the toe
  p.r(1, 11, 34, 8, k.midsole);
  p.r(35, 11, 4, 6, k.midsole);
  p.r(39, 11, 2, 4, k.midsole);
  p.r(1, 18, 34, 1, k.midsoleDark);
  p.r(1, 19, 33, 2, '#2a2b35');
  p.r(34, 17, 5, 2, '#2a2b35');
  p.r(39, 15, 2, 2, '#2a2b35');
  if (mark) p.t(mark, 18 - textWidth(mark) / 2, 13, '#ffffff');
}

/* ---- obstacles and props ---- */

const OB = {
  hurdle: () => sprite(70, 34, (p) => {
    for (let x = 0; x < 70; x += 10) { p.r(x, 4, 5, 6, '#ffffff'); p.r(x + 5, 4, 5, 6, '#1d2033'); }
    p.r(0, 9, 70, 1, '#9aa0b4');
    for (const x of [5, 62]) { p.r(x, 10, 3, 22, '#c8ccd8'); p.r(x + 2, 10, 1, 22, '#8d93a8'); p.r(x - 4, 31, 11, 3, '#e04a3f'); }
  }),
  table: () => sprite(74, 38, (p) => {
    for (let i = 0; i < 6; i++) {
      const x = 4 + i * 11;
      p.r(x, 2, 7, 7, '#ffffff'); p.r(x + 1, 3, 5, 2, '#4cb4f0'); p.r(x + 5, 2, 2, 7, '#d8dce6');
    }
    p.r(0, 9, 74, 4, '#ffffff'); p.r(0, 13, 74, 8, '#1f62d8'); p.r(0, 13, 74, 1, '#4a86f0');
    p.t('WATER', 37 - textWidth('WATER') / 2, 15, '#ffffff');
    for (const x of [4, 66]) { p.r(x, 21, 4, 17, '#7a5236'); p.r(x + 3, 21, 1, 17, '#5c3c27'); }
  }),
  banner: () => sprite(84, 86, (p) => {
    for (const x of [1, 78]) { p.r(x, 0, 5, 86, '#e6e8ef'); p.r(x + 4, 0, 1, 86, '#a4a9bc'); p.r(x - 2, 82, 9, 4, '#5b6073'); }
    p.r(6, 4, 72, 36, '#ff6b2c'); p.r(6, 4, 72, 3, '#ff9a60'); p.r(6, 37, 72, 3, '#cc4d17');
    p.t('DUCK!', 42 - textWidth('DUCK!', 2) / 2, 12, '#ffffff', 2);
    for (let x = 10; x < 74; x += 8) p.r(x, 28, 4, 4, '#ffd8c2');
  }),
  porta: () => sprite(54, 96, (p) => {
    p.r(2, 0, 50, 10, '#f2f4f8'); p.r(2, 8, 50, 2, '#c6ccd9');
    p.r(4, 10, 46, 86, '#2aa879'); p.r(4, 10, 3, 86, '#45c793'); p.r(44, 10, 6, 86, '#1d8460');
    p.r(10, 18, 34, 76, '#239469'); p.r(10, 18, 34, 2, '#3db886');
    for (let y = 24; y < 34; y += 3) p.r(16, y, 22, 1, '#196b4f');
    p.r(17, 42, 20, 9, '#ffffff'); p.t('WC', 27 - textWidth('WC') / 2, 44, '#1d8460');
    p.r(38, 58, 3, 8, '#dfe3ec');
  }),
  gel: () => sprite(16, 24, (p) => {
    // an energy gel sachet: crimped top with a tear notch, glossy pouch, the club's lightning mark
    p.r(1, 0, 14, 4, '#dfe3ec'); for (let x = 1; x < 15; x += 2) p.p(x, 3, '#aab1c2');
    p.r(11, 0, 2, 2, '#aab1c2');
    p.r(0, 4, 16, 18, '#9bee3b'); p.r(0, 4, 3, 18, '#c4ff72'); p.r(12, 4, 4, 18, '#6cc21f');
    p.r(3, 5, 2, 9, '#e6ffc2'); // gloss
    p.r(2, 22, 12, 2, '#6cc21f');
    p.t('GEL', 8 - textWidth('GEL') / 2, 7, '#1b3a12');
    p.r(8, 13, 3, 2, '#1b3a12'); p.r(6, 15, 4, 2, '#1b3a12'); p.r(5, 17, 3, 2, '#1b3a12'); // a bolt
  }),
};

/* ------------------------------------------------------------------ */
/* Sound                                                               */
/* ------------------------------------------------------------------ */

class Sfx {
  ctx: AudioContext | null = null;
  muted = false;
  unlock() {
    if (this.ctx) { void this.ctx.resume?.(); return; }
    try {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) this.ctx = new AC();
    } catch { this.ctx = null; }
  }
  tone(f0: number, f1: number, dur: number, type: OscillatorType = 'square', vol = 0.06, delay = 0) {
    if (this.muted || !this.ctx) return;
    try {
      const t = this.ctx.currentTime + delay;
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(this.ctx.destination);
      o.start(t);
      o.stop(t + dur + 0.02);
    } catch { /* sound is a nicety */ }
  }
  jump() { this.tone(320, 640, 0.14); }
  slide() { this.tone(420, 160, 0.16, 'triangle', 0.08); }
  lane() { this.tone(520, 560, 0.05, 'triangle', 0.04); }
  gel() { this.tone(660, 990, 0.08, 'square', 0.05); this.tone(990, 1320, 0.1, 'square', 0.05, 0.08); }
  crash() { this.tone(200, 50, 0.4, 'sawtooth', 0.09); }
  km() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, f, 0.09, 'square', 0.05, i * 0.08)); }
  revive() { [392, 523, 659].forEach((f, i) => this.tone(f, f * 1.01, 0.1, 'triangle', 0.08, i * 0.07)); }
}

/* ------------------------------------------------------------------ */
/* World                                                               */
/* ------------------------------------------------------------------ */

type ObType = 'hurdle' | 'table' | 'banner' | 'porta' | 'runner';
interface Obstacle { kind: 'ob'; type: ObType; lane: number; z: number; v: number; kit: number; hit: boolean }
interface Gel { kind: 'gel'; lane: number; z: number; high: boolean; taken: boolean }
interface Deco { kind: 'deco'; side: -1 | 1; z: number; img: HTMLCanvasElement; off: number; lamp: boolean }
interface Arch { kind: 'arch'; z: number; km: number; label?: string }
interface Mark { kind: 'mark'; z: number; label: 'PB' | 'CLUB' }
interface Fork { kind: 'fork'; z: number }
type Thing = Obstacle | Gel | Deco | Arch | Mark | Fork;

/** A stretch of a branching course, laid out in world metres as the runner goes. */
interface Seg { from: number; to: number; zone: Zone; label: string; leg: Leg | null; line: string }
/** Metres of plain park after a fork, before the way you picked begins. */
const JUNCTION = 60;
const WAY_COLOR: Record<string, string> = { 'SMALL LOOP': '#2aa879', 'BIG LOOP': '#ff8a1f', HOME: '#3aa0ff' };

/** How far each thing reaches along the road, in world units, for collisions. */
const DEPTH: Record<ObType, number> = { hurdle: 0.25, table: 0.45, banner: 0.25, porta: 0.7, runner: 0.4 };
/** Jump height (sprite pixels) that clears a low obstacle. */
const CLEAR: Partial<Record<ObType, number>> = { hurdle: 28, table: 34 };

const JUMP_T = 0.62;
const JUMP_H = 60;
const SLIDE_T = 0.62;
const LANE_T = 0.13;
const MAX_GELS = 3;

/** A stable 0..1 value for an integer, for world-fixed texture. */
function hash(n: number) {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRacePace(opts: RacePaceOptions): RacePaceHandle {
  const canvas = opts.canvas;
  let W = GAME_W;
  let CX = W / 2;
  const xAt = (laneX: number, z: number) => CX + laneX * scaleAt(z);
  canvas.width = GAME_W;
  canvas.height = GAME_H;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;

  const sfx = new Sfx();
  sfx.muted = !!opts.muted;
  const reviveSeconds = opts.reviveSeconds ?? 5;
  let rnd = mulberry32(opts.seed ?? Date.now());

  // sprite sheets
  const runnerSprites = (k: Kit) => {
    const out = {} as Record<Pose, HTMLCanvasElement>;
    for (const pose of ALL_POSES) out[pose] = sprite(RW, RH, (p) => paintRunner(p, pose, k));
    return out;
  };
  let hero = runnerSprites(kitFor(opts.character));
  const others = OTHER_KITS.map(runnerSprites);
  const obImg: Record<Exclude<ObType, 'runner'>, HTMLCanvasElement> = { hurdle: OB.hurdle(), table: OB.table(), banner: OB.banner(), porta: OB.porta() };
  const gelImg = OB.gel();
  let course: Course = COURSES[opts.course ?? 'yarkon'] ?? COURSES.yarkon;
  let pack: PackId = PACKS[opts.pack ?? 1] ? (opts.pack ?? 1) : 1;
  let art: CourseArt = buildCourseArt(course);
  const archCache = new Map<number, HTMLCanvasElement>();
  const archImg = (km: number, named?: string) => {
    const key = named ? -1000 - named.length : km;
    let img = archCache.get(key);
    if (!img) {
      const label = named ?? (km === 0 ? 'START' : `KM ${km}`);
      img = sprite(320, 120, (p) => {
        for (const x of [0, 296]) { p.r(x, 0, 24, 120, '#1f62d8'); p.r(x, 0, 6, 120, '#4a86f0'); p.r(x + 18, 0, 6, 120, '#1548a6'); }
        p.r(24, 6, 272, 34, '#ffffff'); p.r(24, 36, 272, 4, '#c5cedd');
        p.t(label, 160 - textWidth(label, 4) / 2, 13, '#1f62d8', 4);
        for (let x = 30; x < 290; x += 24) { p.r(x, 40, 12, 6, '#ff6b2c'); p.r(x + 12, 40, 12, 6, '#f0b429'); }
      });
      archCache.set(key, img);
    }
    return img;
  };

  const clouds = [
    ...Array.from({ length: 4 }, (_, i) => ({ x: i * 97 + 30, y: 92 + (i * 23) % 40, w: 22 + (i * 7) % 12, far: true })),
    ...Array.from({ length: 4 }, (_, i) => ({ x: i * 110 + 10, y: 26 + (i * 37) % 52, w: 40 + (i * 13) % 24, far: false })),
  ];
  const stars = Array.from({ length: 60 }, (_, i) => ({ x: (i * 73) % SKY_W, y: (i * 41) % (HORIZON - 40), tw: i % 3 }));

  // state
  let state: GameState = 'ready';
  let dist = 0;
  let speed = 0;
  let lane = 0;
  let laneX = 0;
  let laneFrom = 0;
  let laneT = 1;
  let jumpT = -1;
  let slideT = -1;
  let gels = 0;
  let gelsUsed = 0;
  let things: Thing[] = [];
  let nextRow = 0;
  let nextDeco = 0;
  let nextGelAt = 0;
  let invuln = 0;
  let crashT = 0;
  let reviveLeft = 0;
  let shake = 0;
  let runTime = 0;
  let animT = 0;
  let lastStep = -1;
  let lastKm = 0;
  let flash = '';
  let place = '';
  let placeT = 0;
  let placeId = '';
  let flashT = 0;
  let personalBest = opts.personalBest ?? null;
  let clubBest = opts.clubBest ?? null;
  let passedPb = false;
  let passedClub = false;
  const particles: Array<{ x: number; y: number; vx: number; vy: number; life: number; c: string }> = [];

  const info = (): StateInfo => ({ meters: Math.floor(dist), gels, reviveSecondsLeft: Math.ceil(reviveLeft), gelsUsed, durationMs: Math.round(runTime * 1000) });
  const setState = (s: GameState) => { state = s; opts.onState?.(s, info()); };

  // ---- the route, for a course that branches (Park Hayarkon) ----
  let segs: Seg[] = [];
  let routeEnd = 0;
  let forkAt = -1;
  let way = '';
  const zoneById = (id: string) => course.zones.find((z) => z.id === id) ?? course.zones[0];
  function pushLegs(ids: string[], color: string) {
    const r = course.route!;
    for (const id of ids) {
      const leg = r.legs[id];
      const z0 = zoneById(leg.zone);
      const zone = leg.reverse ? mirrorZone(z0) : z0;
      segs.push({ from: routeEnd, to: routeEnd + leg.length, zone, label: leg.label ?? zone.label, leg, line: color });
      routeEnd += leg.length;
    }
  }
  function pushFork() {
    forkAt = routeEnd;
    things.push({ kind: 'fork', z: forkAt });
    const last = segs[segs.length - 1];
    segs.push({ from: routeEnd, to: routeEnd + JUNCTION, zone: last.zone, label: '', leg: null, line: '#3aa0ff' });
    routeEnd += JUNCTION;
  }
  function buildRoute() {
    segs = []; routeEnd = 0; forkAt = -1; way = '';
    if (!course.route) return;
    pushLegs(course.route.start, '#3aa0ff');
    if (course.route.fork.length) pushFork();
  }
  /** A course without a fork runs lap after lap: the finish line, then the start again. */
  function extendLaps() {
    const r = course.route;
    if (!r || r.fork.length) return;
    while (routeEnd - dist < ZMAX + 300) {
      things.push({ kind: 'arch', z: routeEnd, km: 0, label: r.finish });
      pushLegs(r.start, '#3aa0ff');
    }
  }
  /** Take the way the runner's lane points to, and lay it out after the junction. */
  function takeFork(choice: ForkWay, quiet = false) {
    const r = course.route!;
    forkAt = -1;
    way = choice.sign;
    pushLegs(choice.legs, WAY_COLOR[choice.sign] ?? '#3aa0ff');
    if (choice.loop) pushFork();
    else {
      things.push({ kind: 'arch', z: routeEnd, km: 0 }); // home: the start line again
      pushLegs(r.start, '#3aa0ff');
      pushFork();
    }
    if (!quiet) { flash = choice.sign === 'HOME' ? 'HOME!' : `${choice.sign}!`; flashT = 1.6; sfx.km(); }
  }
  function forkWayFor(l: number) {
    const ways = course.route!.fork;
    return ways.find((w) => w.lane === l) ?? ways[0];
  }
  function segAt(m: number): Seg | null {
    if (!segs.length) return null;
    for (let i = segs.length - 1; i >= 0; i--) if (segs[i].from <= m) return m < segs[i].to || i === segs.length - 1 ? segs[i] : segs[i + 1] ?? segs[i];
    return segs[0];
  }
  /** What the ground looks like at world metre m. */
  function zoneHere(m: number): Zone {
    const sg = segAt(m);
    return sg ? sg.zone : zoneAt(course, m);
  }
  /** Where the stretch that holds metre m began. */
  function zoneStart(m: number): number {
    const sg = segAt(m);
    if (sg) return sg.from;
    const len = course.length;
    const z = zoneAt(course, m);
    return m - ((((m % len) + len) % len) - z.from);
  }

  function resetWorld() {
    dist = 0; speed = 0; lane = 0; laneX = 0; laneFrom = 0; laneT = 1; jumpT = -1; slideT = -1;
    gels = 0; gelsUsed = 0; things = []; nextRow = 40; nextDeco = 0; nextGelAt = 180 + rnd() * 120;
    invuln = 0; crashT = 0; reviveLeft = 0; shake = 0; runTime = 0; lastKm = 0; flash = ''; flashT = 0; place = ''; placeT = 0; placeId = '';
    passedPb = false; passedClub = false; particles.length = 0;
    buildRoute();
    if (course.id === 'yarkon') {
      // the club's start: the Gordon beach stairs down to the sand
      things.push({ kind: 'deco', side: -1, z: 1.5, img: art.deco.gordon, off: 2.25, lamp: false });
      for (const z of [4, 8.5, 13]) things.push({ kind: 'deco', side: -1, z, img: art.deco.stairs, off: 2.8, lamp: false });
    }
    nextDeco = 0;
    while (nextDeco < ZMAX + 10) nextDeco = spawnDeco(nextDeco);
    things.push({ kind: 'arch', z: 7, km: 0 });
    addMarks();
  }

  function addMarks() {
    things = things.filter((t) => t.kind !== 'mark');
    if (personalBest && personalBest > 50) things.push({ kind: 'mark', z: personalBest, label: 'PB' });
    if (clubBest && clubBest > 50 && clubBest !== personalBest) things.push({ kind: 'mark', z: clubBest, label: 'CLUB' });
  }

  function pickDeco(list: DecoPick[]) {
    const total = list.reduce((a, d) => a + d[1], 0);
    let r = rnd() * total;
    for (const d of list) { r -= d[1]; if (r <= 0) return d; }
    return list[0];
  }

  function spawnDeco(z: number) {
    const zone = zoneHere(z);
    for (const side of [-1, 1] as const) {
      const [key, , o0, o1] = pickDeco(side < 0 ? zone.decoLeft : zone.decoRight);
      const img = key === 'fan' ? art.fans[Math.floor(rnd() * art.fans.length)] : art.deco[key];
      if (!img) continue;
      things.push({ kind: 'deco', side, z: z + rnd() * 2, img, off: o0 + rnd() * (o1 - o0), lamp: key === 'lamp' });
    }
    return z + (zone.id === 'city' ? 2.2 : 2.6) + rnd() * 2.2;
  }


  function spawnRow(z: number) {
    if (forkAt >= 0 && Math.abs(z - forkAt) < 16) return; // a clear run at the fork, so the choice is free
    const m = z;
    const hard = Math.min(1, m / 3500);
    // a slower runner ahead keeps their lane: work out where each will be when we reach this row
    const busy = new Set<number>();
    const eta = (z - dist) / Math.max(8, speed || 11);
    for (const t of things) if (t.kind === 'ob' && t.type === 'runner' && Math.abs(t.z + t.v * eta - z) < 7) busy.add(t.lane);
    const open = [-1, 0, 1].filter((l) => !busy.has(l));
    if (!open.length) return;
    const free = open[Math.floor(rnd() * open.length)];
    const types: ObType[] = ['hurdle', 'table', 'banner', 'porta', 'runner'];
    const weights = [3, 2, 2.2, 1.6 + hard, m > 400 ? 1.2 : 0];
    const pick = (): ObType => {
      const total = weights.reduce((a, b) => a + b, 0);
      let r = rnd() * total;
      for (let i = 0; i < types.length; i++) { r -= weights[i]; if (r <= 0) return types[i]; }
      return 'hurdle';
    };
    const count = m < 250 ? 1 : rnd() < 0.35 + hard * 0.4 ? 2 : 1;
    const lanes = open.filter((l) => l !== free);
    while (lanes.length > count) lanes.splice(Math.floor(rnd() * lanes.length), 1);
    // sometimes block every lane with things that can all be jumped, or all slid under
    if (m > 900 && !busy.size && rnd() < 0.12 + hard * 0.1) {
      const t: ObType = rnd() < 0.5 ? 'hurdle' : 'banner';
      for (const l of [-1, 0, 1]) things.push({ kind: 'ob', type: t, lane: l, z, v: 0, kit: 0, hit: false });
      return;
    }
    for (const l of lanes) {
      const type = pick();
      const v = type === 'runner' ? 4 + rnd() * 2 : 0;
      things.push({ kind: 'ob', type, lane: l, z: type === 'runner' ? z + 6 : z, v, kit: Math.floor(rnd() * others.length), hit: false });
    }
    if (dist + 40 > nextGelAt && gels + countGels() < MAX_GELS) {
      const high = rnd() < 0.4;
      things.push({ kind: 'gel', lane: free, z: z + 0.1, high, taken: false });
      nextGelAt = z + 450 + rnd() * 450;
    }
  }
  const countGels = () => things.filter((t) => t.kind === 'gel' && !t.taken).length;

  /* ---- input ---- */

  function act(a: GameAction) {
    if (state !== 'running') return;
    if (a === 'left' || a === 'right') {
      const next = Math.max(-1, Math.min(1, lane + (a === 'left' ? -1 : 1)));
      if (next !== lane) { laneFrom = laneX; lane = next; laneT = 0; sfx.lane(); }
    } else if (a === 'jump') {
      if (jumpT < 0) { jumpT = 0; slideT = -1; sfx.jump(); }
    } else if (a === 'slide') {
      if (jumpT >= 0) jumpT = Math.max(jumpT, JUMP_T * 0.75); // drop out of the air fast
      slideT = 0; sfx.slide();
    }
  }

  const keyMap: Record<string, GameAction> = {
    ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
    ArrowUp: 'jump', KeyW: 'jump', Space: 'jump', ArrowDown: 'slide', KeyS: 'slide',
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (state === 'running') { e.preventDefault(); pause(); } else if (state === 'paused') { e.preventDefault(); resume(); }
      return;
    }
    const a = keyMap[e.code];
    if (!a) return;
    if (state === 'running') { e.preventDefault(); act(a); }
  };
  if (opts.keyboard !== false) window.addEventListener('keydown', onKey);

  const target = opts.touchTarget ?? canvas;
  let sx = 0, sy = 0, swiping = false;
  const onDown = (e: PointerEvent) => { sx = e.clientX; sy = e.clientY; swiping = true; };
  const onMove = (e: PointerEvent) => {
    if (!swiping) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    const min = 22;
    if (Math.abs(dx) < min && Math.abs(dy) < min) return;
    if (Math.abs(dx) > Math.abs(dy)) act(dx < 0 ? 'left' : 'right');
    else act(dy < 0 ? 'jump' : 'slide');
    swiping = false;
  };
  const onUp = () => { swiping = false; };
  target.addEventListener('pointerdown', onDown);
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', onUp);
  target.addEventListener('pointercancel', onUp);
  const onVis = () => { if (document.hidden && state === 'running') pause(); };
  document.addEventListener('visibilitychange', onVis);

  /* ---- simulation ---- */

  function jumpHeight() {
    if (jumpT < 0) return 0;
    const u = jumpT / JUMP_T;
    return 4 * JUMP_H * u * (1 - u);
  }

  function crash() {
    crashT = 0.7;
    shake = opts.reducedMotion ? 0 : 0.35;
    try { navigator.vibrate?.(80); } catch { /* not every device */ }
    sfx.crash();
    for (let i = 0; i < 14; i++) particles.push({ x: xAt(laneX, 0), y: RUNNER_Y - 30, vx: (rnd() - 0.5) * 160, vy: -rnd() * 160, life: 0.6, c: i % 2 ? '#ffffff' : '#ff8a1f' });
  }

  function update(dt: number) {
    animT += dt;
    if (state === 'running' && jumpT < 0 && slideT < 0 && !opts.reducedMotion) {
      // a little puff each time a foot lands
      const f = Math.floor(animT * (12 + speed * 0.7)) % 8;
      if ((f === 0 || f === 4) && f !== lastStep) {
        const fx = xAt(laneX, 0) + (f === 0 ? 6 : -6);
        for (let i = 0; i < 3; i++) particles.push({ x: fx + (rnd() - 0.5) * 8, y: RUNNER_Y - 1, vx: (rnd() - 0.5) * 30, vy: -20 - rnd() * 30, life: 0.25, c: '#ece6da' });
      }
      lastStep = f;
    }
    if (flashT > 0) flashT -= dt;
    if (placeT > 0) placeT -= dt;
    if (state === 'running') {
      // name the real place as the runner arrives in it
      const sg = segAt(dist + 6);
      const z = zoneHere(dist + 6);
      const key = sg ? String(sg.from) : z.id;
      const label = sg ? sg.label : z.label;
      if (key !== placeId) { if (label && (placeId || dist < 30)) { place = label; placeT = 2.4; } placeId = key; }
      if (forkAt >= 0 && forkAt - dist < 70 && forkAt - dist > 60 && !(placeT > 0)) { place = 'PICK YOUR WAY'; placeT = 2.4; }
    }
    if (shake > 0) shake -= dt;
    for (const p of particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 420 * dt; p.life -= dt; }
    for (let i = particles.length - 1; i >= 0; i--) if (particles[i].life <= 0) particles.splice(i, 1);

    if (state === 'ready') { dist += 2.2 * dt; recycle(); return; }
    if (state === 'revive') {
      const before = Math.ceil(reviveLeft);
      reviveLeft -= dt;
      if (Math.ceil(reviveLeft) !== before) opts.onState?.('revive', info());
      if (reviveLeft <= 0) endRun();
      return;
    }
    if (state !== 'running') return;

    if (crashT > 0) {
      crashT -= dt;
      speed *= 0.9;
      dist += speed * dt;
      if (crashT <= 0) {
        if (gels > 0) { reviveLeft = reviveSeconds; setState('revive'); }
        else endRun();
      }
      return;
    }

    runTime += dt;
    const target = gameTargetSpeed(dist);
    speed += (target - speed) * Math.min(1, dt * 1.5);
    dist += speed * dt;
    if (invuln > 0) invuln -= dt;

    if (laneT < 1) { laneT = Math.min(1, laneT + dt / LANE_T); const e = 1 - (1 - laneT) ** 3; laneX = laneFrom + (lane - laneFrom) * e; }
    if (jumpT >= 0) { jumpT += dt; if (jumpT >= JUMP_T) { jumpT = -1; dust(); } }
    if (slideT >= 0) { slideT += dt; if (slideT >= SLIDE_T) slideT = -1; }

    const km = Math.floor(dist / 1000);
    if (forkAt >= 0 && dist >= forkAt) takeFork(forkWayFor(opts.debug?.way ?? lane));
    extendLaps();
    if (km > lastKm) { lastKm = km; flash = `KM ${km}!`; flashT = 1.6; sfx.km(); confetti(); }
    if (personalBest && !passedPb && dist > personalBest) { passedPb = true; flash = 'NEW PB!'; flashT = 1.8; sfx.km(); confetti(); }
    else if (clubBest && !passedClub && dist > clubBest) { passedClub = true; flash = 'CLUB BEST!'; flashT = 2; sfx.km(); confetti(); }

    while (nextRow < dist + ZMAX) {
      spawnRow(nextRow);
      const gap = Math.max(10, 17 - dist / 450) + rnd() * 6;
      nextRow += gap;
      if (Math.floor(nextRow / 1000) > Math.floor((nextRow - gap) / 1000)) {
        const k = Math.floor(nextRow / 1000);
        things.push({ kind: 'arch', z: k * 1000, km: k });
        nextRow = Math.max(nextRow, k * 1000 + 8);
      }
    }
    recycle();

    // collisions
    const h = jumpHeight();
    const sliding = slideT >= 0;
    for (const t of things) {
      if (t.kind === 'ob') {
        if (t.v) t.z += t.v * dt;
        const rel = t.z - dist;
        if (t.hit || Math.abs(rel) > DEPTH[t.type] + 0.25) continue;
        if (Math.abs(laneX - t.lane) > 0.55) continue;
        let safe = false;
        if (t.type === 'hurdle' || t.type === 'table') safe = h >= (CLEAR[t.type] ?? 0);
        else if (t.type === 'banner') safe = sliding;
        if (!safe && invuln <= 0 && !opts.debug?.noCrash) { t.hit = true; crash(); return; }
      } else if (t.kind === 'gel' && !t.taken) {
        const rel = t.z - dist;
        if (Math.abs(rel) < 0.5 && Math.abs(laneX - t.lane) < 0.5 && (!t.high || h > 20)) {
          t.taken = true;
          gels = Math.min(MAX_GELS, gels + 1);
          sfx.gel();
          for (let i = 0; i < 10; i++) particles.push({ x: xAt(laneX, 0), y: RUNNER_Y - 40 - h, vx: (rnd() - 0.5) * 120, vy: -rnd() * 120, life: 0.5, c: '#c4ff72' });
          opts.onState?.('running', info());
        }
      }
    }
  }

  function recycle() {
    things = things.filter((t) => {
      const rel = t.z - dist;
      if (t.kind === 'mark') return rel > -3;
      return rel > -3;
    });
    while (nextDeco < dist + ZMAX + 4) nextDeco = spawnDeco(nextDeco);
  }

  function dust() {
    for (let i = 0; i < 6; i++) particles.push({ x: xAt(laneX, 0) + (rnd() - 0.5) * 20, y: RUNNER_Y, vx: (rnd() - 0.5) * 60, vy: -rnd() * 40, life: 0.35, c: '#e9e3d6' });
  }
  function confetti() {
    const cols = ['#ff6b2c', '#f0b429', '#1f62d8', '#ffffff', '#9bee3b'];
    for (let i = 0; i < 40; i++) particles.push({ x: rnd() * W, y: 60 + rnd() * 40, vx: (rnd() - 0.5) * 80, vy: -40 - rnd() * 80, life: 1.4, c: cols[i % cols.length] });
  }

  function endRun() {
    crashT = 0;
    setState('over');
  }

  /* ---- drawing ---- */

  // the sky gradient is dithered once per palette step and reused between frames
  const skyCanvas = document.createElement('canvas');
  skyCanvas.width = SKY_W;
  skyCanvas.height = HORIZON;
  const skyCanvasCtx = skyCanvas.getContext('2d')!;
  let skyKey = '';
  function paintSkyGradient(pal: Palette) {
    const key = [pal.sky0, pal.sky1, pal.sky2].map((c) => c.map((v) => v | 0).join(',')).join('|');
    if (key === skyKey) return;
    skyKey = key;
    const img = skyCanvasCtx.createImageData(SKY_W, HORIZON);
    const d = img.data;
    const STEPS = 14;
    const at = (t: number) => (t < 0.55 ? mix(pal.sky0, pal.sky1, t / 0.55) : mix(pal.sky1, pal.sky2, (t - 0.55) / 0.45));
    for (let y = 0; y < HORIZON; y++) {
      const t = (y / (HORIZON - 1)) ** 0.9 * STEPS;
      const lo = Math.floor(t);
      const f = t - lo;
      const c0 = at(lo / STEPS);
      const c1 = at(Math.min(STEPS, lo + 1) / STEPS);
      for (let x = 0; x < SKY_W; x++) {
        const c = f > BAYER4[(y & 3) * 4 + (x & 3)] ? c1 : c0;
        const i = (y * SKY_W + x) * 4;
        d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
      }
    }
    skyCanvasCtx.putImageData(img, 0, 0);
  }

  /** A puffy cloud: lit from above, shaded underneath, built from round lobes. */
  function cloud(x: number, y: number, w: number, top: string, shade: string, rim: string) {
    const lobes: Array<[number, number, number]> = [[0.2, 0.55, 0.22], [0.42, 0.3, 0.3], [0.66, 0.42, 0.24], [0.85, 0.62, 0.16]];
    const h = Math.round(w * 0.34);
    for (let row = 0; row < h; row++) {
      let x0 = Infinity; let x1 = -Infinity;
      for (const [cx, cy, r] of lobes) {
        const dy = (row / h - cy) / (r * 1.2);
        if (Math.abs(dy) > 1) continue;
        const half = Math.sqrt(1 - dy * dy) * r * w;
        x0 = Math.min(x0, cx * w - half); x1 = Math.max(x1, cx * w + half);
      }
      if (row / h > 0.62) { x0 = Math.max(x0, w * 0.06); x1 = Math.min(x1, w * 0.97); } // a flat base
      if (x1 <= x0) continue;
      ctx.fillStyle = row < 2 ? rim : row / h > 0.66 ? shade : top;
      ctx.fillRect(Math.round(x + x0), y + row, Math.round(x1 - x0), 1);
    }
  }

  function drawSky(pal: Palette) {
    paintSkyGradient(pal);
    const pan = -laneX * 3; // the far sky barely moves when you change lanes
    ctx.drawImage(skyCanvas, Math.round(CX - SKY_W / 2 + pan * 0.3), 0);
    if (pal.stars > 0.05) {
      ctx.globalAlpha = pal.stars;
      for (const s of stars) {
        const tw = (Math.floor(animT * 2) + s.tw) % 3;
        ctx.fillStyle = tw ? '#ffffff' : '#9fb0ff';
        const sx = Math.round(s.x - SKY_X + pan * 0.3);
        ctx.fillRect(sx, s.y, 1, 1);
        if (s.tw === 0 && tw === 1) { ctx.globalAlpha = pal.stars * 0.5; ctx.fillRect(sx - 1, s.y, 3, 1); ctx.fillRect(sx, s.y - 1, 1, 3); ctx.globalAlpha = pal.stars; }
      }
      ctx.globalAlpha = 1;
    }
    // sun / moon, sinking through the evening, with a dithered halo
    const m = (dist / (course.dayScale ?? 1)) % DAY_LEN;
    const sunY = 40 + Math.min(1, m / 6000) * 120 - (m > 10000 ? (m - 10000) / 2000 * 120 : 0);
    const sunX = Math.round(CX + 70 + pan * 0.4);
    const r = 13;
    const night = pal.stars > 0.5;
    const disc = (rad: number, color: string, alpha: number) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      for (let dy = -rad; dy <= rad; dy++) {
        const w = Math.round(Math.sqrt(rad * rad - dy * dy));
        ctx.fillRect(sunX - w, Math.round(sunY + dy), w * 2, 1);
      }
      ctx.globalAlpha = 1;
    };
    const glow = css(mix(pal.sun, pal.sky2, 0.35));
    disc(r + 14, glow, night ? 0.06 : 0.12 + pal.dark * 0.4);
    disc(r + 6, glow, night ? 0.12 : 0.22);
    disc(r, css(pal.sun), 1);
    if (night) {
      // craters on the moon
      ctx.fillStyle = css(mix(pal.sun, pal.sky1, 0.25));
      ctx.fillRect(sunX - 6, Math.round(sunY - 4), 4, 3); ctx.fillRect(sunX + 3, Math.round(sunY + 2), 3, 3); ctx.fillRect(sunX - 2, Math.round(sunY + 6), 2, 2);
    } else {
      ctx.fillStyle = css(mix(pal.sun, [255, 255, 255], 0.6));
      ctx.fillRect(sunX - 7, Math.round(sunY - 8), 5, 2); ctx.fillRect(sunX - 9, Math.round(sunY - 6), 2, 4); // a highlight
    }
    // two layers of clouds drift at different speeds
    const top = css(mix([255, 255, 255], pal.sun, 0.18 + pal.dark));
    const shade = css(mix(mix([255, 255, 255], pal.sky1, 0.45), [40, 40, 80], pal.dark));
    const rim = css(mix([255, 255, 255], pal.sun, 0.05));
    ctx.globalAlpha = night ? 0.22 : 0.92;
    for (const c of clouds) {
      const speedX = c.far ? 1.5 : 4;
      const span = W + c.w * 2;
      const x = ((c.x - animT * speedX + pan * (c.far ? 0.5 : 1)) % span + span) % span - c.w;
      if (c.far) ctx.globalAlpha = night ? 0.15 : 0.55;
      else ctx.globalAlpha = night ? 0.22 : 0.92;
      cloud(Math.round(x), c.y, c.w, top, shade, rim);
    }
    ctx.globalAlpha = 1;
    // what stands on the horizon follows the course, fading from one zone to the next
    const ahead = dist + 25;
    const now = zoneHere(ahead);
    const before = zoneHere(ahead - 160);
    const into = ahead < 160 ? 1 : Math.min(1, Math.max(0, (ahead - zoneStart(ahead)) / 160));
    drawHills(pal, pan);
    if (before.skyline !== now.skyline && into < 1) paintSkyline(before.skyline, pal, 1, pan);
    paintSkyline(now.skyline, pal, before.skyline !== now.skyline ? into : 1, pan);
  }

  /** Low hills far behind the skyline, the farthest layer of the parallax. */
  const hillLine = Array.from({ length: SKY_W + 40 }, (_, x) => Math.round(10 + Math.sin(x * 0.021) * 6 + Math.sin(x * 0.057 + 1.3) * 3 + Math.sin(x * 0.11) * 1.5));
  function drawHills(pal: Palette, pan: number) {
    const ox = Math.round(CX - SKY_W / 2 + pan * 0.5) - 20;
    ctx.fillStyle = css(mix(mix(pal.city, pal.sky2, 0.55), pal.grass0, 0.25));
    for (let i = 0; i < hillLine.length; i++) {
      const x = ox + i;
      if (x < 0 || x >= W) continue;
      ctx.fillRect(x, HORIZON - 6 - hillLine[i], 1, hillLine[i] + 6);
    }
  }

  /** Haze where the ground meets the sky: far things fade into the air. */
  function drawHaze(pal: Palette) {
    const c = css(pal.sky2);
    ctx.fillStyle = c;
    for (let i = 0; i < 26; i++) {
      ctx.globalAlpha = 0.5 * (1 - i / 26) ** 1.6;
      ctx.fillRect(0, HORIZON - 4 + i, W, 1);
    }
    ctx.globalAlpha = 1;
  }

  const skyTmp = document.createElement('canvas');
  skyTmp.width = SKY_W;
  skyTmp.height = SKY_H;
  const skyCtx = skyTmp.getContext('2d')!;
  function paintSkyline(key: string, pal: Palette, alpha: number, pan = 0) {
    const sk = art.skylines[key];
    if (!sk || alpha <= 0) return;
    skyCtx.globalCompositeOperation = 'source-over';
    skyCtx.clearRect(0, 0, SKY_W, SKY_H);
    skyCtx.drawImage(sk.base, 0, 0);
    skyCtx.globalCompositeOperation = 'source-atop';
    skyCtx.fillStyle = css(pal.sky2);
    skyCtx.globalAlpha = 0.22;
    skyCtx.fillRect(0, 0, SKY_W, SKY_H);
    skyCtx.globalAlpha = Math.min(0.72, pal.dark * 1.9);
    skyCtx.fillStyle = '#0a1030';
    skyCtx.fillRect(0, 0, SKY_W, SKY_H);
    skyCtx.globalAlpha = 1;
    ctx.globalAlpha = alpha;
    const sx = Math.round(CX - SKY_W / 2 + Math.max(-(SKY_W - W) / 2, Math.min((SKY_W - W) / 2, pan)));
    ctx.drawImage(skyTmp, sx, HORIZON - SKY_H);
    if (pal.windows > 0.05) { ctx.globalAlpha = alpha * pal.windows; ctx.drawImage(sk.lights, sx, HORIZON - SKY_H); }
    ctx.globalAlpha = 1;
  }

  const WAVE: Record<string, string> = { sea: '#7cc4f2', river: '#6fb8c2', lake: '#79b6d2', pool: '#a3e6f8' };
  function span(side: -1 | 1, from: number, to: number, y: number, color: string) {
    const a = side < 0 ? CX - to : CX + from;
    const b = side < 0 ? CX - from : CX + to;
    const x0 = Math.max(0, Math.round(a));
    const x1 = Math.min(W, Math.round(b));
    if (x1 <= x0) return;
    ctx.fillStyle = color;
    ctx.fillRect(x0, y, x1 - x0, 1);
  }
  function water(kind: 'sea' | 'river' | 'lake' | 'pool', wz: number, side: number) {
    const ripple = ((wz * 0.5 + animT * (kind === 'pool' ? 0.3 : 0.7) + side * 0.4) % 2.6 + 2.6) % 2.6 < 0.3;
    if (ripple) return WAVE[kind];
    return GROUND[kind][Math.floor(wz / 7) % 2];
  }
  function side(g: Ground, sd: -1 | 1, y: number, s: number, wz: number, edge: number) {
    const far = 999;
    const alt = (pair: string[], len: number) => pair[Math.floor(wz / len) % 2];
    if (g === 'grass' || g === 'sand' || g === 'plaza') span(sd, edge, far, y, alt(GROUND[g], g === 'plaza' ? 2 : 6));
    else if (g === 'sea') {
      span(sd, edge, edge + 1.2 * s, y, alt(GROUND.sand, 4));
      span(sd, edge + 1.2 * s, edge + 1.32 * s, y, ((wz * 0.4 + animT * 0.5) % 3) < 1.6 ? GROUND.foam : GROUND.sand[0]);
      span(sd, edge + 1.32 * s, far, y, water('sea', wz, sd));
    } else if (g === 'river') {
      span(sd, edge, edge + 0.7 * s, y, alt(GROUND.grass, 6));
      span(sd, edge + 0.7 * s, edge + 0.82 * s, y, GROUND.bank);
      span(sd, edge + 0.82 * s, edge + 2.7 * s, y, water('river', wz, sd));
      span(sd, edge + 2.7 * s, edge + 2.82 * s, y, GROUND.bank);
      span(sd, edge + 2.82 * s, far, y, alt(GROUND.grass, 6));
    } else if (g === 'lake') {
      // the park's lake: a strip of lawn, a stone edge, then open water to the far shore
      span(sd, edge, edge + 0.6 * s, y, alt(GROUND.grass, 6));
      span(sd, edge + 0.6 * s, edge + 0.7 * s, y, '#cfc7b6');
      span(sd, edge + 0.7 * s, far, y, water('lake', wz, sd));
    } else if (g === 'pool') span(sd, edge, far, y, water('pool', wz, sd));
  }

  // lighter and darker versions of the ground colours, for texture
  const toneCache = new Map<string, string>();
  const tone = (c: string, amt: number) => {
    const key = c + amt;
    let v = toneCache.get(key);
    if (!v) { v = css(amt > 0 ? mix(hex(c), [255, 255, 255], amt) : mix(hex(c), [10, 14, 34], -amt)); toneCache.set(key, v); }
    return v;
  };
  /** Speckles fixed to the world: a row of the ground always shows the same grit, so it scrolls with you. */
  function grit(wz: number, s: number, y: number, from: number, to: number, side: -1 | 1, base: string, n: number, salt: number) {
    if (s < 3) return;
    const row = Math.floor(wz * 9);
    const size = Math.max(1, Math.round(0.035 * s));
    for (let i = 0; i < n; i++) {
      const h = hash(row * 31 + i * 7 + salt);
      const u = from + (to - from) * hash(row * 17 + i * 13 + salt * 3);
      const x = side < 0 ? CX - u * s : CX + u * s;
      if (x < -4 || x > W + 4) continue;
      ctx.fillStyle = h < 0.5 ? tone(base, 0.1) : tone(base, -0.12);
      ctx.fillRect(Math.round(x), y, size, 1);
    }
  }

  function drawGround() {
    for (let y = HORIZON; y < GAME_H; y++) {
      const s = (y + 0.5 - HORIZON) / CAMH;
      const z = F / s - D;
      const wz = z + dist;
      const zone = zoneHere(wz);
      const race = segs.length ? (segAt(wz)?.line ?? '#3aa0ff') : '#3aa0ff';
      const roadHalf = 1.55 * s;
      const walk = 0.5 * s;
      const edge = roadHalf + walk;
      side(zone.left, -1, y, s, wz, edge);
      side(zone.right, 1, y, s, wz, edge);
      // texture on the land beside the road
      for (const sd of [-1, 1] as const) {
        const g = sd < 0 ? zone.left : zone.right;
        if (g === 'grass' || g === 'sand' || g === 'plaza') grit(wz, s, y, 2.05, 6, sd, GROUND[g][0], g === 'plaza' ? 3 : 5, sd < 0 ? 11 : 29);
        else if (g === 'sea' || g === 'river' || g === 'lake' || g === 'pool') {
          // glints on the water
          const row = Math.floor(wz * 5 + animT * 2);
          if (s > 2 && hash(row * 3 + sd) < 0.35) {
            const u = 3 + hash(row * 7 + sd) * 4;
            ctx.fillStyle = '#ffffff';
            ctx.globalAlpha = 0.7;
            ctx.fillRect(Math.round(CX + sd * u * s), y, Math.max(1, Math.round(0.12 * s)), 1);
            ctx.globalAlpha = 1;
          }
        }
      }
      const wc = WALK[zone.walk];
      const seam = zone.walk === 'planks' ? (wz / 0.7) % 1 < 0.18 : (wz / 2) % 1 < 0.1;
      ctx.fillStyle = seam ? wc[1] : wc[0];
      ctx.fillRect(Math.round(CX - edge), y, Math.round(2 * edge), 1);
      // the pavement's outer kerb and a little grit
      ctx.fillStyle = tone(wc[0], -0.18);
      const kerb = Math.max(1, Math.round(0.05 * s));
      ctx.fillRect(Math.round(CX - edge), y, kerb, 1);
      ctx.fillRect(Math.round(CX + edge - kerb), y, kerb, 1);
      grit(wz, s, y, 1.65, 2.0, -1, wc[0], 1, 5);
      grit(wz, s, y, 1.65, 2.0, 1, wc[0], 1, 6);
      const curb = Math.max(1, Math.round(0.09 * s));
      if (zone.walk === 'rail') ctx.fillStyle = '#9aa6b8';
      else ctx.fillStyle = Math.floor(wz / 1.5) % 2 ? '#ffffff' : '#1f62d8';
      ctx.fillRect(Math.round(CX - roadHalf - curb), y, curb, 1);
      ctx.fillRect(Math.round(CX + roadHalf), y, curb, 1);
      const [ra, rb, line] = SURFACE[zone.surface];
      let road = Math.floor(wz / 5) % 2 ? ra : rb;
      if (zone.surface === 'planks') road = (wz / 0.6) % 1 < 0.16 ? '#7a5634' : ra;
      else if (zone.surface === 'tiles') road = Math.floor(wz / 1.2) % 2 ? ra : rb;
      ctx.fillStyle = road;
      ctx.fillRect(Math.round(CX - roadHalf), y, Math.round(2 * roadHalf), 1);
      if (zone.surface === 'tiles' && (wz / 1.2) % 1 < 0.06) { ctx.fillStyle = '#a98a7c'; ctx.fillRect(Math.round(CX - roadHalf), y, Math.round(2 * roadHalf), 1); }
      if (zone.surface === 'tiles') {
        // the promenade's tile joints run along the road too
        ctx.fillStyle = '#a98a7c';
        for (const u of [-1.03, 0, 1.03]) ctx.fillRect(Math.round(CX + u * s), y, 1, 1);
      }
      if (zone.surface === 'asphalt' || zone.surface === 'path' || zone.surface === 'carpet') {
        // worn, darker strips where feet land in each lane
        ctx.fillStyle = tone(road, -0.07);
        const ww = Math.round(0.36 * s);
        for (const u of [-1, 0, 1]) ctx.fillRect(Math.round(CX + u * s - ww / 2), y, ww, 1);
      }
      // a soft shadow along both kerbs
      ctx.fillStyle = tone(road, -0.16);
      const ao = Math.max(1, Math.round(0.06 * s));
      ctx.fillRect(Math.round(CX - roadHalf), y, ao, 1);
      ctx.fillRect(Math.round(CX + roadHalf - ao), y, ao, 1);
      if (zone.surface !== 'planks') grit(wz, s, y, 0, 1.5, (Math.floor(wz * 9) & 1 ? 1 : -1) as -1 | 1, road, 3, 41);
      if (wz % 6 < 3) {
        const lw = Math.max(1, Math.round(0.05 * s));
        ctx.fillStyle = line;
        ctx.fillRect(Math.round(CX - 0.5 * s - lw / 2), y, lw, 1);
        ctx.fillRect(Math.round(CX + 0.5 * s - lw / 2), y, lw, 1);
      }
      if (zone.surface === 'asphalt' || zone.surface === 'path') {
        // the painted line that marks the way: blue for the course, the loop's own colour on a loop
        ctx.fillStyle = race;
        ctx.fillRect(Math.round(CX + 0.18 * s), y, Math.max(1, Math.round(0.035 * s)), 1);
      }
    }
  }

  function blit(img: HTMLCanvasElement, laneX0: number, z: number, lift = 0, alpha = 1) {
    const s = scaleAt(z) / L0;
    const w = Math.max(1, Math.round(img.width * s));
    const h = Math.max(1, Math.round(img.height * s));
    const x = Math.round(xAt(laneX0, z) - w / 2);
    const y = Math.round(yAt(z) - h - lift * s);
    const fade = Math.min(1, Math.max(0, (ZMAX - z) / 8)) * alpha;
    if (fade <= 0) return;
    ctx.globalAlpha = fade;
    ctx.drawImage(img, x, y, w, h);
    ctx.globalAlpha = 1;
  }

  function shadow(laneX0: number, z: number, w: number, alpha = 0.25) {
    const s = scaleAt(z) / L0;
    const x = xAt(laneX0, z);
    const y = yAt(z);
    ctx.fillStyle = `rgba(16,20,40,${alpha})`;
    const ww = Math.round(w * s);
    ctx.fillRect(Math.round(x - ww / 2), Math.round(y - 2 * s), ww, Math.max(1, Math.round(3 * s)));
    ctx.fillRect(Math.round(x - ww / 2 + 2 * s), Math.round(y + s), Math.round(ww - 4 * s), Math.max(1, Math.round(2 * s)));
  }

  function drawMark(t: Mark, rel: number) {
    const y = Math.round(yAt(rel));
    const s = scaleAt(rel);
    const half = 1.55 * s;
    const color = t.label === 'PB' ? '#ffffff' : '#f0b429';
    ctx.fillStyle = color;
    const thick = Math.max(1, Math.round(0.12 * s));
    for (let x = -half; x < half; x += 0.3 * s) ctx.fillRect(Math.round(CX + x), y, Math.max(1, Math.round(0.18 * s)), thick);
    const sc = s > 40 ? 2 : 1;
    if (s > 8) {
      const label = t.label === 'PB' ? 'YOUR PB' : 'CLUB BEST';
      drawLabel(ctx, label, CX - half - 2 - textWidth(label, sc), y - 6 * sc, color, sc);
    }
  }

  function drawArch(t: Arch, rel: number) {
    const img = archImg(t.km, t.label);
    const s = scaleAt(rel) / L0;
    const w = Math.round(img.width * s);
    const h = Math.round(img.height * s);
    ctx.drawImage(img, Math.round(CX - w / 2), Math.round(yAt(rel) - h), w, h);
  }

  /** The sign over the road at a fork: one panel above each lane. */
  let forkImg: HTMLCanvasElement | null = null;
  function drawFork(rel: number) {
    if (!course.route) return;
    if (!forkImg) {
      const ways = course.route.fork;
      forkImg = sprite(320, 130, (p) => {
        for (const x of [0, 296]) { p.r(x, 0, 24, 130, '#4a5168'); p.r(x, 0, 6, 130, '#6b7390'); p.r(x + 18, 0, 6, 130, '#353b50'); }
        p.r(24, 4, 272, 6, '#4a5168');
        for (const w of ways) {
          const cx = 160 + w.lane * L0;
          const col = WAY_COLOR[w.sign] ?? '#1f62d8';
          p.r(cx - 38, 10, 76, 46, col); p.r(cx - 38, 10, 76, 3, '#ffffff');
          const words = w.sign.split(' ');
          words.forEach((wd, i) => p.t(wd, cx - textWidth(wd, 2) / 2, 18 + i * 13 - (words.length === 1 ? -6 : 0), '#ffffff', 2));
          // an arrow down to the lane
          p.r(cx - 3, 58, 6, 10, col); p.r(cx - 9, 66, 18, 3, col); p.r(cx - 6, 69, 12, 3, col); p.r(cx - 3, 72, 6, 3, col);
        }
      });
    }
    const s = scaleAt(rel) / L0;
    const w = Math.round(forkImg.width * s);
    const h = Math.round(forkImg.height * s);
    ctx.drawImage(forkImg, Math.round(CX - w / 2), Math.round(yAt(rel) - h), w, h);
  }

  function runnerPose(): Pose {
    if (crashT > 0 || state === 'revive' || state === 'over') return 'fall';
    if (slideT >= 0) return 'slide';
    if (jumpT >= 0) return 'jump';
    if (state === 'ready') return (['run0', 'run4'] as Pose[])[Math.floor(animT * 3) % 2];
    const rate = 12 + speed * 0.7;
    return RUN_POSES[Math.floor(animT * rate) % 8];
  }

  function drawRunner() {
    const pose = runnerPose();
    const img = hero[pose];
    const h = jumpHeight();
    const x = Math.round(xAt(laneX, 0) - img.width / 2);
    const y = Math.round(RUNNER_Y - img.height + 1 - h);
    // a soft oval shadow that shrinks while airborne
    const sw = 32 - h * 0.25;
    const sx = xAt(laneX, 0);
    ctx.fillStyle = 'rgba(16,20,40,0.3)';
    ctx.fillRect(Math.round(sx - sw / 2 + 3), RUNNER_Y - 3, Math.round(sw - 6), 1);
    ctx.fillRect(Math.round(sx - sw / 2), RUNNER_Y - 2, Math.round(sw), 3);
    ctx.fillRect(Math.round(sx - sw / 2 + 3), RUNNER_Y + 1, Math.round(sw - 6), 1);
    if (invuln > 0 && Math.floor(invuln * 12) % 2) return;
    ctx.drawImage(img, x, y);
  }

  /* ---- the little map in the corner, for a course with a route ---- */
  const MAP_W = 72;
  const MAP_H = 48;
  /** Two maps: the whole route, and the park close up so the two loops read. */
  let mapImg: Record<string, HTMLCanvasElement> | null = null;
  let mapProj: ((p: LatLon) => [number, number]) | null = null;
  const projs: Record<string, (p: LatLon) => [number, number]> = {};
  function mapProjection(pts: LatLon[]) {
    const lat0 = Math.min(...pts.map((p) => p[0])); const lat1 = Math.max(...pts.map((p) => p[0]));
    const lon0 = Math.min(...pts.map((p) => p[1])); const lon1 = Math.max(...pts.map((p) => p[1]));
    const kx = Math.cos((lat0 * Math.PI) / 180);
    const sc = Math.min((MAP_W - 8) / ((lon1 - lon0) * kx), (MAP_H - 8) / (lat1 - lat0));
    const ox = (MAP_W - (lon1 - lon0) * kx * sc) / 2;
    const oy = (MAP_H - (lat1 - lat0) * sc) / 2;
    return (p: LatLon): [number, number] => [ox + (p[1] - lon0) * kx * sc, MAP_H - oy - (p[0] - lat0) * sc];
  }
  function drawPath(c: CanvasRenderingContext2D, path: LatLon[], color: string) {
    c.fillStyle = color;
    for (let i = 1; i < path.length; i++) {
      const [x0, y0] = mapProj!(path[i - 1]); const [x1, y1] = mapProj!(path[i]);
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
      for (let k = 0; k <= n; k++) c.fillRect(Math.round(x0 + ((x1 - x0) * k) / n), Math.round(y0 + ((y1 - y0) * k) / n), 1, 1);
    }
  }
  function buildMap(mode: 'all' | 'zoom') {
    const r = course.route!;
    const mp = r.map;
    const zoomIds = mp.zoomLegs ?? [];
    // the close-up fits the loops themselves; the overview fits the whole route
    const loopPts = r.fork.filter((w) => w.loop).flatMap((w) => w.legs.flatMap((id) => r.legs[id].path));
    const pts = mode === 'all' || !zoomIds.length ? Object.values(r.legs).flatMap((l) => l.path) : loopPts.length ? loopPts : zoomIds.flatMap((id) => r.legs[id].path);
    mapProj = mapProjection(pts);
    projs[mode] = mapProj;
    const c = document.createElement('canvas');
    c.width = MAP_W; c.height = MAP_H;
    const m = c.getContext('2d')!;
    m.fillStyle = 'rgba(14,20,48,0.78)'; m.fillRect(0, 0, MAP_W, MAP_H);
    // the sea, on its side of the coastline
    const coast = mp.coast.map(mapProj);
    m.fillStyle = '#2f6fb8';
    for (let y = 0; y < MAP_H; y++) {
      let x = y < coast[0][1] ? coast[0][0] : coast[coast.length - 1][0];
      for (let i = 1; i < coast.length; i++) {
        const [xa, ya] = coast[i - 1]; const [xb, yb] = coast[i];
        if ((y - ya) * (y - yb) <= 0 && ya !== yb) x = xa + ((y - ya) / (yb - ya)) * (xb - xa);
      }
      if (mp.seaSide === 'west') m.fillRect(0, y, Math.max(0, Math.round(x) - 1), 1);
      else m.fillRect(Math.round(x) + 1, y, MAP_W, 1);
    }
    m.fillStyle = '#2f6b3c';
    for (const pk of mp.parks ?? []) {
      const [px, py] = mapProj(pk.at);
      const rr = mode === 'zoom' ? pk.r * 3 : pk.r;
      for (let dy = -rr; dy <= rr; dy++) { const w = Math.round(Math.sqrt(rr * rr - dy * dy) * 2.4); m.fillRect(Math.round(px - w), Math.round(py + dy), w * 2, 1); }
    }
    if (mp.water) drawPath(m, mp.water.path, mp.water.color);
    for (const id of r.start) drawPath(m, r.legs[id].path, '#e6e9f5');
    // the bigger loop first, so the smaller one stays visible where they share a path
    const loopWays = r.fork.filter((w) => w.loop).sort((a, b) => b.legs.reduce((n, id) => n + r.legs[id].length, 0) - a.legs.reduce((n, id) => n + r.legs[id].length, 0));
    for (const w of loopWays) for (const id of w.legs) drawPath(m, r.legs[id].path, WAY_COLOR[w.sign] ?? '#ffffff');
    if (mode === 'zoom') {
      const loops = r.fork.filter((w) => w.loop);
      loops.forEach((w, i) => drawText(m, w.sign.split(' ')[0], i ? MAP_W - textWidth(w.sign.split(' ')[0]) - 2 : 2, i ? 2 : MAP_H - 7, WAY_COLOR[w.sign] ?? '#ffffff'));
    }
    return c;
  }
  /** Where along a leg's map path the runner is, 0..1. */
  function pointOn(path: LatLon[], f: number): LatLon {
    const lens = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i][0], p[1] - path[i][1]));
    let want = Math.max(0, Math.min(1, f)) * lens.reduce((a, b) => a + b, 0);
    for (let i = 0; i < lens.length; i++) {
      if (want <= lens[i] || i === lens.length - 1) { const t = lens[i] ? Math.min(1, want / lens[i]) : 0; return [path[i][0] + (path[i + 1][0] - path[i][0]) * t, path[i][1] + (path[i + 1][1] - path[i][1]) * t]; }
      want -= lens[i];
    }
    return path[path.length - 1];
  }
  function drawMap() {
    if (!course.route) return;
    if (!mapImg) mapImg = { all: buildMap('all'), zoom: buildMap('zoom') };
    const sg = segAt(dist);
    const r = course.route;
    const zoomIds = r.map.zoomLegs ?? [];
    const near = zoomIds.length > 0 && (sg?.leg ? zoomIds.some((id) => r.legs[id] === sg.leg) : forkAt >= 0 || !!way);
    const mode = near ? 'zoom' : 'all';
    mapProj = projs[mode];
    const x0 = W - MAP_W - 6;
    const y0 = 30;
    ctx.drawImage(mapImg[mode], x0, y0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x0 - 1, y0 - 1, MAP_W + 2, 1); ctx.fillRect(x0 - 1, y0 + MAP_H, MAP_W + 2, 1);
    ctx.fillRect(x0 - 1, y0, 1, MAP_H); ctx.fillRect(x0 + MAP_W, y0, 1, MAP_H);
    let here: LatLon = course.route.legs[course.route.start[0]].path[0];
    if (sg?.leg) here = pointOn(sg.leg.path, (dist - sg.from) / (sg.to - sg.from));
    else if (sg) { const prev = segs[segs.indexOf(sg) - 1]; if (prev?.leg) here = prev.leg.path[prev.leg.path.length - 1]; }
    const [hx, hy] = mapProj!(here);
    const blink = Math.floor(animT * 4) % 2;
    ctx.fillStyle = blink ? '#ffffff' : '#fff16b';
    ctx.fillRect(Math.round(x0 + hx) - 1, Math.round(y0 + hy) - 1, 3, 3);
    ctx.fillStyle = '#1b1f36';
    ctx.fillRect(Math.round(x0 + hx), Math.round(y0 + hy), 1, 1);
    if (way && sg?.leg && WAY_COLOR[sg.label]) drawLabel(ctx, sg.label, x0, y0 + MAP_H + 4, WAY_COLOR[sg.label], 1);
  }

  function drawHud() {
    const m = Math.floor(dist);
    const txt = `${m}M`;
    drawLabel(ctx, txt, 10, 10, '#ffffff', 3);
    // the game's speed, read out as a running pace
    const pace = paceFor(speed, pack);
    drawLabel(ctx, `${Math.floor(pace / 60)}:${String(pace % 60).padStart(2, '0')} /KM  PACK ${pack}`, 10, 30, '#ffffff', 1);
    if (personalBest) drawLabel(ctx, `PB ${Math.floor(personalBest)}M`, 10, 39, '#c8d4ff', 1);
    if (clubBest) drawLabel(ctx, `CLUB ${Math.floor(clubBest)}M`, 10, 47, '#ffd98a', 1);
    // gels carried
    for (let i = 0; i < MAX_GELS; i++) {
      const x = W - 12 - (MAX_GELS - 1 - i) * 13;
      ctx.globalAlpha = i < gels ? 1 : 0.28;
      ctx.drawImage(gelImg, x - 6, 8, 11, 16);
      ctx.globalAlpha = 1;
    }
    drawMap();
    if (placeT > 0 && place && !(flashT > 0)) {
      ctx.globalAlpha = Math.min(1, placeT * 2, (2.4 - placeT) * 4);
      const pw = textWidth(place, 2) + 14;
      ctx.fillStyle = 'rgba(20,26,51,0.55)';
      ctx.fillRect(Math.round(CX - pw / 2), 100, pw, 18);
      drawLabel(ctx, place, CX - textWidth(place, 2) / 2, 104, '#ffffff', 2);
      ctx.globalAlpha = 1;
    }
    if (flashT > 0 && flash) {
      const sc = 4;
      const bounce = Math.round(Math.max(0, flashT - 1.3) * 30);
      drawLabel(ctx, flash, CX - textWidth(flash, sc) / 2, 120 - bounce, '#fff16b', sc, '#1f2a6b');
    }
  }

  function render() {
    const pal = paletteAt(dist / (course.dayScale ?? 1));
    ctx.save();
    if (shake > 0) ctx.translate(Math.round((rnd() - 0.5) * 6), Math.round((rnd() - 0.5) * 6));
    drawSky(pal);
    drawGround();

    const list = things.map((t) => ({ t, rel: t.z - dist })).filter((o) => o.rel < ZMAX && o.rel > -2.5);
    list.sort((a, b) => b.rel - a.rel);
    let runnerDrawn = false;
    for (const { t, rel } of list) {
      if (!runnerDrawn && rel < 0) { drawRunner(); runnerDrawn = true; }
      if (rel < -D + 0.6) continue;
      if (t.kind === 'deco') blit(t.img, t.side * t.off, rel);
      else if (t.kind === 'arch') drawArch(t, rel);
      else if (t.kind === 'fork') drawFork(rel);
      else if (t.kind === 'mark') drawMark(t, rel);
      else if (t.kind === 'gel') {
        if (t.taken) continue;
        const bobY = Math.sin(animT * 6 + t.z) * 3;
        shadow(t.lane, rel, 14, 0.2);
        // a soft green glow, so a gel reads from far down the road
        {
          const s = scaleAt(rel) / L0;
          const gx = xAt(t.lane, rel);
          const gy = yAt(rel) - ((t.high ? 34 : 8) + bobY + 12) * s;
          const fade = Math.min(1, Math.max(0, (ZMAX - rel) / 8));
          ctx.fillStyle = '#c4ff72';
          for (const [rad, a] of [[20, 0.12], [13, 0.18]] as const) {
            ctx.globalAlpha = a * fade * (0.8 + 0.2 * Math.sin(animT * 8 + t.z));
            const rr = rad * s;
            for (let dy = -rr; dy <= rr; dy += Math.max(1, s)) {
              const w = Math.sqrt(Math.max(0, rr * rr - dy * dy));
              ctx.fillRect(Math.round(gx - w), Math.round(gy + dy), Math.round(w * 2), Math.max(1, Math.round(s)));
            }
          }
          ctx.globalAlpha = 1;
        }
        blit(gelImg, t.lane, rel, (t.high ? 34 : 8) + bobY);
        if (Math.floor(animT * 4 + t.z) % 4 === 0) {
          const s = scaleAt(rel) / L0;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(Math.round(xAt(t.lane, rel) + 8 * s), Math.round(yAt(rel) - (t.high ? 60 : 34) * s), Math.max(1, Math.round(2 * s)), Math.max(1, Math.round(2 * s)));
        }
      } else if (t.kind === 'ob') {
        if (t.type === 'runner') {
          const set = others[t.kit];
          const pose = RUN_POSES[Math.floor(animT * 18 + t.kit * 3) % 8];
          shadow(t.lane, rel, 30);
          blit(set[pose], t.lane, rel);
        } else {
          shadow(t.lane, rel, t.type === 'porta' ? 50 : 60, 0.18);
          blit(obImg[t.type], t.lane, rel);
        }
      }
    }
    if (!runnerDrawn) drawRunner();
    drawHaze(pal);

    for (const p of particles) {
      ctx.globalAlpha = Math.min(1, p.life * 4);
      ctx.fillStyle = p.c;
      ctx.fillRect(Math.round(p.x), Math.round(p.y), 2, 2);
    }
    ctx.globalAlpha = 1;
    // wind streaks at the sides once the pace is quick
    const quick = Math.max(0, Math.min(1, (speed - 15) / 9));
    if (quick > 0 && state === 'running' && !opts.reducedMotion) {
      ctx.fillStyle = '#ffffff';
      for (let i = 0; i < 6; i++) {
        const k = hash(i * 977 + Math.floor(animT * 7));
        if (k > 0.5 + quick * 0.3) continue;
        const x = i < 3 ? 6 + hash(i * 31) * 40 : W - 46 + hash(i * 31) * 40;
        const y = HORIZON + 60 + ((animT * 700 + i * 83) % (GAME_H - HORIZON - 60));
        ctx.globalAlpha = 0.25 * quick;
        ctx.fillRect(Math.round(x), Math.round(y), 1, 10 + Math.round(quick * 14));
      }
      ctx.globalAlpha = 1;
    }

    if (pal.dark > 0.01) {
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = css(mix([255, 255, 255], pal.tint, Math.min(1, pal.dark * 2)));
      ctx.fillRect(0, HORIZON - 70, W, GAME_H);
      ctx.globalCompositeOperation = 'source-over';
      // lamp light pools on the pavement
      ctx.globalCompositeOperation = 'lighter';
      for (const { t, rel } of list) {
        if (t.kind !== 'deco' || !t.lamp || rel < 0 || rel > 30) continue;
        const s = scaleAt(rel);
        const x = xAt(t.side * (t.off - 0.6), rel);
        const y = yAt(rel);
        ctx.fillStyle = `rgba(255,214,107,${0.12 * pal.dark * 2})`;
        ctx.fillRect(Math.round(x - 0.9 * s), Math.round(y - 0.12 * s), Math.round(1.8 * s), Math.max(1, Math.round(0.24 * s)));
        ctx.fillRect(Math.round(x - 0.6 * s), Math.round(y - 0.22 * s), Math.round(1.2 * s), Math.max(1, Math.round(0.44 * s)));
      }
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.restore();
    if (state !== 'ready') drawHud();
  }

  /* ---- loop ---- */

  let raf = 0;
  let last = 0;
  let alive = true;
  const frame = (t: number) => {
    if (!alive) return;
    const dt = last ? Math.min(0.05, (t - last) / 1000) : 0;
    last = t;
    if (state !== 'paused') update(dt);
    render();
    raf = requestAnimationFrame(frame);
  };
  resetWorld();
  raf = requestAnimationFrame(frame);

  function start() {
    sfx.unlock();
    rnd = mulberry32((opts.seed ?? Date.now()) + Math.floor(Math.random() * 1e6));
    resetWorld();
    if (opts.debug?.startAt) { dist = opts.debug.startAt; nextRow = dist + 26; nextDeco = dist; things = []; buildRoute(); while (forkAt >= 0 && forkAt < dist) takeFork(forkWayFor(opts.debug.way ?? 0), true); extendLaps(); things = things.filter((t) => t.z > dist); lastKm = Math.floor(dist / 1000); passedPb = !!personalBest && dist > personalBest; passedClub = !!clubBest && dist > clubBest; while (nextDeco < dist + ZMAX + 10) nextDeco = spawnDeco(nextDeco); addMarks(); }
    if (opts.debug?.gels) gels = Math.min(MAX_GELS, opts.debug.gels);
    speed = 8;
    setState('running');
  }
  function revive() {
    if (state !== 'revive' || gels <= 0) return false;
    gels--; gelsUsed++;
    things = things.filter((t) => !(t.kind === 'ob' && t.z - dist < 16 && t.z - dist > -3));
    invuln = 1.6; speed = Math.max(speed, 10); jumpT = -1; slideT = -1;
    sfx.revive();
    for (let i = 0; i < 18; i++) particles.push({ x: xAt(laneX, 0), y: RUNNER_Y - 40, vx: (rnd() - 0.5) * 140, vy: -rnd() * 160, life: 0.7, c: '#c4ff72' });
    setState('running');
    return true;
  }
  function giveUp() { if (state === 'revive') endRun(); }
  function finish() { if (state === 'running' || state === 'paused' || state === 'revive') endRun(); }
  function reset() { resetWorld(); setState('ready'); }
  function pause() { if (state === 'running') setState('paused'); }
  function resume() { if (state === 'paused') { last = 0; setState('running'); } }

  return {
    start, revive, giveUp, finish, reset, pause, resume, act,
    setBests(b) {
      if (b.personalBest !== undefined) personalBest = b.personalBest;
      if (b.clubBest !== undefined) clubBest = b.clubBest;
      if (state === 'ready') addMarks();
    },
    setMuted(m) { sfx.muted = m; },
    resize(width) {
      const w = Math.max(232, Math.min(420, Math.round(width)));
      if (w === W) return;
      W = w; CX = W / 2; canvas.width = W;
      ctx.imageSmoothingEnabled = false;
    },
    setPack(id) { if (PACKS[id]) pack = id; },
    setCharacter(id) { if (CHARACTERS.some((c) => c.id === id)) hero = runnerSprites(kitFor(id)); },
    setCourse(id) {
      if (state === 'running' || state === 'revive' || !COURSES[id] || id === course.id) return;
      course = COURSES[id];
      art = buildCourseArt(course);
      forkImg = null;
      mapImg = null;
      resetWorld();
      if (state !== 'ready') setState('ready');
    },
    state: () => state,
    destroy() {
      alive = false;
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
      target.removeEventListener('pointerdown', onDown);
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      document.removeEventListener('visibilitychange', onVis);
      void sfx.ctx?.close?.();
    },
  };
}

/** Draw a painted sprite (front view, shoe) into a canvas the host owns, for menus. */
export function renderPortrait(canvas: HTMLCanvasElement, what: 'runner' | 'shoe', kit: Kit | CharacterId = CLUB_KIT) {
  if (typeof kit === 'string') kit = kitFor(kit);
  const img = what === 'runner' ? sprite(RW, RH, (p) => paintRunnerFront(p, kit)) : sprite(42, 21, (p) => paintShoeSide(p, kit));
  canvas.width = img.width;
  canvas.height = img.height;
  const c = canvas.getContext('2d')!;
  c.imageSmoothingEnabled = false;
  c.clearRect(0, 0, img.width, img.height);
  c.drawImage(img, 0, 0);
}

/** Every pose of a kit's runner, from behind. Used by the start screen and by tests. */
export function runnerPoses(kit: Kit = CLUB_KIT): Record<string, HTMLCanvasElement> {
  const out: Record<string, HTMLCanvasElement> = {};
  for (const pose of ALL_POSES) out[pose] = sprite(RW, RH, (p) => paintRunner(p, pose, kit));
  return out;
}
