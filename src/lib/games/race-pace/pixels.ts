/* Pixel helpers shared by the Race Pace engine and its courses. */

/* ------------------------------------------------------------------ */
/* Colour                                                              */
/* ------------------------------------------------------------------ */

export type RGB = [number, number, number];
export const hex = (h: string): RGB => {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
export const css = (c: RGB) => `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
export const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/* ------------------------------------------------------------------ */
/* Bitmap font (3x5)                                                   */
/* ------------------------------------------------------------------ */

export const GLYPHS: Record<string, string> = {
  '0': '111101101101111', '1': '010110010010111', '2': '111001111100111', '3': '111001111001111',
  '4': '101101111001001', '5': '111100111001111', '6': '111100111101111', '7': '111001010010010',
  '8': '111101111101111', '9': '111101111001111',
  A: '010101111101101', B: '110101110101110', C: '011100100100011', D: '110101101101110',
  E: '111100110100111', F: '111100110100100', G: '011100101101011', H: '101101111101101',
  I: '111010010010111', J: '001001001101010', K: '101101110101101', L: '100100100100111',
  M: '101111111101101', N: '110101101101101', O: '111101101101111', P: '110101110100100',
  Q: '010101101110011', R: '110101110101101', S: '011100010001110', T: '111010010010010',
  U: '101101101101111', V: '101101101101010', W: '101101111111101', X: '101101010101101',
  Y: '101101010010010', Z: '111001010100111',
  ' ': '000000000000000', '!': '010010010000010', ',': '000000000010100', '.': '000000000000010',
  '-': '000000111000000', x: '000101010101000', ':': '000010000010000', '+': '000010111010000',
  '/': '001001010100100',
};

export function textWidth(s: string, scale = 1) {
  return s.length ? (s.length * 4 - 1) * scale : 0;
}

export function drawText(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, color: string, scale = 1) {
  ctx.fillStyle = color;
  let cx = Math.round(x);
  const cy = Math.round(y);
  for (const ch of s) {
    const g = GLYPHS[ch] ?? GLYPHS[ch.toUpperCase()] ?? GLYPHS[' '];
    for (let i = 0; i < 15; i++) {
      if (g[i] === '1') ctx.fillRect(cx + (i % 3) * scale, cy + Math.floor(i / 3) * scale, scale, scale);
    }
    cx += 4 * scale;
  }
}

/** Text with a 1px dark shadow-outline, for the HUD. */
export function drawLabel(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, color: string, scale = 1, shadow = '#141a33') {
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [1, 1]]) drawText(ctx, s, x + dx, y + dy, shadow, scale);
  drawText(ctx, s, x, y, color, scale);
}

/* ------------------------------------------------------------------ */
/* Sprites, painted in code                                            */
/* ------------------------------------------------------------------ */

export type Painter = {
  r: (x: number, y: number, w: number, h: number, c: string) => void;
  p: (x: number, y: number, c: string) => void;
  t: (s: string, x: number, y: number, c: string, scale?: number) => void;
  ctx: CanvasRenderingContext2D;
};

export function newCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** 4x4 ordered-dither thresholds, 0..1: blends two colours without banding. */
export const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

/**
 * Light the shape from the top left: pixels on an upper or left edge are lifted,
 * pixels on a lower or right edge sink. Inner detail is left alone.
 */
export function rimLight(d: Uint8ClampedArray, W: number, H: number, light = 0.18, dark = 0.22) {
  const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && d[(y * W + x) * 4 + 3] > 128;
  const lift: number[] = [];
  const sink: number[] = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!solid(x, y)) continue;
    const lt = !solid(x - 1, y) || !solid(x, y - 1);
    const rb = !solid(x + 1, y) || !solid(x, y + 1);
    if (lt && !rb) lift.push(y * W + x);
    else if (rb && !lt) sink.push(y * W + x);
  }
  for (const i of lift) for (let c = 0; c < 3; c++) d[i * 4 + c] += (255 - d[i * 4 + c]) * light;
  for (const i of sink) { d[i * 4] *= 1 - dark; d[i * 4 + 1] *= 1 - dark; d[i * 4 + 2] *= 1 - dark * 0.7; }
}

/**
 * Paint a sprite, light its edges, then give it a 1px outline. The outline is
 * "selective": a dark line tinted by the colour it borders, which reads cleaner
 * than one flat ink colour.
 */
export function sprite(w: number, h: number, paint: (p: Painter) => void, outline: string | null = '#1b1f36'): HTMLCanvasElement {
  const pad = outline ? 1 : 0;
  const c = newCanvas(w + pad * 2, h + pad * 2);
  const ctx = c.getContext('2d')!;
  ctx.translate(pad, pad);
  const painter: Painter = {
    ctx,
    r: (x, y, ww, hh, col) => { ctx.fillStyle = col; ctx.fillRect(x, y, ww, hh); },
    p: (x, y, col) => { ctx.fillStyle = col; ctx.fillRect(x, y, 1, 1); },
    t: (s, x, y, col, scale = 1) => drawText(ctx, s, x, y, col, scale),
  };
  paint(painter);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (outline) {
    const img = ctx.getImageData(0, 0, c.width, c.height);
    const d = img.data;
    const W = c.width;
    const H = c.height;
    const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && d[(y * W + x) * 4 + 3] > 128;
    const [or, og, ob] = hex(outline);
    const marks: Array<[number, number]> = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (solid(x, y)) continue;
      // the neighbour whose colour tints this outline pixel
      const n = solid(x, y + 1) ? (y + 1) * W + x : solid(x, y - 1) ? (y - 1) * W + x : solid(x - 1, y) ? y * W + x - 1 : solid(x + 1, y) ? y * W + x + 1 : -1;
      if (n >= 0) marks.push([y * W + x, n]);
    }
    rimLight(d, W, H);
    for (const [i, n] of marks) {
      d[i * 4] = or + (d[n * 4] - or) * 0.28;
      d[i * 4 + 1] = og + (d[n * 4 + 1] - og) * 0.28;
      d[i * 4 + 2] = ob + (d[n * 4 + 2] - ob) * 0.28;
      d[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }
  return c;
}
