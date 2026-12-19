// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLUB_BG_SRC, LOGO_KINDS, STORY_H, STORY_W, drawStory, logoImage, renderExport, smoothRoute, toPngBlob,
  type StoryAssets, type StoryScene,
} from '@/lib/pack-stories/render';
import { initialState, type PackRun, type PackSession, type StoryState } from '@/lib/pack-stories/model';

/**
 * lib/pack-stories/render.ts against a recording 2D context (happy-dom has no canvas): the route smoothing,
 * the logo recolouring and its cache, which background is drawn, the pill/caption/card text per layout and
 * variant, the export sizes, and the PNG promise. The model rules are in packStories.test.ts.
 */

type Call = { fn: string; args: unknown[] };
let calls: Call[] = [];
let contexts = 0;

function recorder(): CanvasRenderingContext2D {
  contexts += 1;
  const state: Record<string | symbol, unknown> = {};
  return new Proxy(state, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'measureText') return (s: string) => ({ width: String(s).length * 20 });
      if (k === 'createLinearGradient') return (...args: unknown[]) => { calls.push({ fn: 'createLinearGradient', args }); return { addColorStop: () => undefined }; };
      return (...args: unknown[]) => { calls.push({ fn: String(k), args }); };
    },
    set(t, k, v) { t[k] = v; if (k === 'globalCompositeOperation' || k === 'fillStyle') calls.push({ fn: `set:${String(k)}`, args: [v] }); return true; },
  }) as unknown as CanvasRenderingContext2D;
}

beforeEach(() => {
  calls = [];
  contexts = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => recorder()) as never);
});
afterEach(() => { vi.restoreAllMocks(); });

const img = (w: number, h: number): HTMLImageElement => {
  const im = document.createElement('img');
  Object.defineProperty(im, 'naturalWidth', { value: w });
  Object.defineProperty(im, 'naturalHeight', { value: h });
  return im;
};

const texts = () => calls.filter((c) => c.fn === 'fillText').map((c) => String(c.args[0]));
const drawn = () => calls.filter((c) => c.fn === 'drawImage').map((c) => c.args[0]);

const run = (over: Partial<PackRun> = {}): PackRun => ({
  id: 'r1', name: 'Dana Levi', pack: 2, src: 'rsvp', dup: false, start: '06:05',
  dist: 10_000, dur: 3000, pace: 300, hr: null,
  laps: [[1000, 290], [1000, 300], [1000, 310], [1000, 280]],
  route: [[0, 0], [0.5, 0.2], [1, 0.4], [0.6, 1]],
  ...over,
});
const session = (runs: PackRun[] = [run()]): PackSession => ({ date: '2026-09-22', label: 'אימון שלישי · 22.9', runs });
const scene = (S: StoryState = initialState(), sess = session(), assets: Partial<StoryAssets> = {}): StoryScene => ({
  S, sess, assets: { clubBg: null, myBg: null, logos: {}, ...assets },
});
const canvas = (w = STORY_W, h = STORY_H) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

describe('smoothRoute', () => {
  it('leaves 0, 1 and 2 points alone', () => {
    expect(smoothRoute([])).toEqual([]);
    expect(smoothRoute([[1, 2]])).toEqual([[1, 2]]);
    expect(smoothRoute([[0, 0], [1, 1]])).toEqual([[0, 0], [1, 1]]);
  });

  it('keeps both ends exactly and the length unchanged', () => {
    const pts: Array<[number, number]> = Array.from({ length: 12 }, (_, i) => [i, i % 2 ? 1 : 0]);
    const out = smoothRoute(pts);
    expect(out).toHaveLength(pts.length);
    expect(out[0]).toEqual(pts[0]);
    expect(out[out.length - 1]).toEqual(pts[pts.length - 1]);
  });

  it('averages a centred window of up to 7 points, clamped at the edges', () => {
    const pts: Array<[number, number]> = Array.from({ length: 10 }, (_, i) => [i * 10, 0]);
    const out = smoothRoute(pts);
    // i=1: j 0..4 → mean x 20; i=5: j 2..8 → mean x 50.
    expect(out[1][0]).toBeCloseTo(20);
    expect(out[5][0]).toBeCloseTo(50);
    // i=8: j 5..9 → mean x 70.
    expect(out[8][0]).toBeCloseTo(70);
  });

  it('flattens GPS zig-zag without bending a straight line', () => {
    const zig: Array<[number, number]> = Array.from({ length: 20 }, (_, i) => [i, i % 2 ? 1 : -1]);
    const out = smoothRoute(zig);
    for (let i = 4; i < 16; i++) expect(Math.abs(out[i][1])).toBeLessThan(0.2);
    const line: Array<[number, number]> = Array.from({ length: 9 }, (_, i) => [i, 2 * i]);
    for (const [x, y] of smoothRoute(line).slice(3, 6)) expect(y).toBeCloseTo(2 * x);
  });

  it('does not touch its input', () => {
    const pts: Array<[number, number]> = [[0, 0], [5, 9], [1, 1], [7, 3]];
    const copy = pts.map((p) => [...p]);
    smoothRoute(pts);
    expect(pts).toEqual(copy);
  });
});

describe('logoImage', () => {
  it('no image for the kind: null', () => {
    expect(logoImage({ clubBg: null, myBg: null, logos: {} }, 'badge', 'white')).toBeNull();
    expect(logoImage({ clubBg: null, myBg: null, logos: {} }, 'none', 'black')).toBeNull();
  });

  it('white is the asset itself, with no canvas made', () => {
    const im = img(200, 100);
    expect(logoImage({ clubBg: null, myBg: null, logos: { badge: im } }, 'badge', 'white')).toBe(im);
    expect(contexts).toBe(0);
  });

  it('black is the same shape recoloured #111 with source-in, at the image size', () => {
    const im = img(240, 120);
    const out = logoImage({ clubBg: null, myBg: null, logos: { stairs: im } }, 'stairs', 'black') as HTMLCanvasElement;
    expect(out).toBeInstanceOf(HTMLCanvasElement);
    expect([out.width, out.height]).toEqual([240, 120]);
    expect(drawn()).toEqual([im]);
    expect(calls.find((c) => c.fn === 'set:globalCompositeOperation')?.args).toEqual(['source-in']);
    expect(calls.filter((c) => c.fn === 'set:fillStyle').pop()?.args).toEqual(['#111']);
    expect(calls.find((c) => c.fn === 'fillRect')?.args).toEqual([0, 0, 240, 120]);
  });

  it('the recoloured logo is cached per image', () => {
    const im = img(10, 10);
    const assets: StoryAssets = { clubBg: null, myBg: null, logos: { wordmark: im } };
    const a = logoImage(assets, 'wordmark', 'black');
    const b = logoImage(assets, 'wordmark', 'black');
    expect(a).toBe(b);
    expect(contexts).toBe(1);
    expect(logoImage({ ...assets, logos: { wordmark: img(10, 10) } }, 'wordmark', 'black')).not.toBe(a);
  });
});

describe('constants', () => {
  it('a 9:16 story and one width per logo shape, none = 0', () => {
    expect(STORY_W / STORY_H).toBeCloseTo(9 / 16);
    expect(LOGO_KINDS.none.w).toBe(0);
    expect(LOGO_KINDS.none.src).toBeUndefined();
    for (const k of ['badge', 'stairs', 'wordmark'] as const) expect(LOGO_KINDS[k].src).toMatch(/^\/images\/.+\.png$/);
    expect(CLUB_BG_SRC).toMatch(/^\/images\//);
  });
});

describe('drawStory', () => {
  it('scales to the canvas it is given', () => {
    drawStory(canvas(540, 960), scene(), 2);
    expect(calls.find((c) => c.fn === 'scale')?.args).toEqual([0.5, 0.5]);
  });

  it('background: club by default, mine when chosen and present, else club; clear draws none', () => {
    const club = img(1000, 1000), mine = img(800, 1600);
    drawStory(canvas(), scene(initialState(), session(), { clubBg: club, myBg: mine }), 2);
    expect(drawn()[0]).toBe(club);

    calls = [];
    const S = initialState(); S.bg = 'mine';
    drawStory(canvas(), scene(S, session(), { clubBg: club, myBg: mine }), 2);
    expect(drawn()[0]).toBe(mine);

    calls = [];
    drawStory(canvas(), scene(S, session(), { clubBg: club, myBg: null }), 2);
    expect(drawn()[0]).toBe(club);

    calls = [];
    S.bg = 'clear';
    drawStory(canvas(), scene(S, session(), { clubBg: club, myBg: mine }), 2);
    expect(drawn()).not.toContain(club);
    expect(drawn()).not.toContain(mine);
    expect(calls.some((c) => c.fn === 'createLinearGradient')).toBe(false);
  });

  it('chart layout: the pill names the pack and the session; the card is drawn for full', () => {
    drawStory(canvas(), scene(), 2);
    expect(texts()).toContain('דבוקה 2 · אימון שלישי · 22.9');
    expect(texts()).toContain('ניתוח אימון');
  });

  it('chart layout, noMap: no card', () => {
    drawStory(canvas(), scene(), 2, 'noMap');
    expect(texts()).not.toContain('ניתוח אימון');
  });

  it('chart off for the pack, or no run with laps: no card', () => {
    const S = initialState(); S.packs[2].chart = false;
    drawStory(canvas(), scene(S), 2);
    expect(texts()).not.toContain('ניתוח אימון');

    calls = [];
    drawStory(canvas(), scene(initialState(), session([run({ laps: [] })])), 2);
    expect(texts()).not.toContain('ניתוח אימון');
  });

  it('hiding the pill drops its text; a caption is drawn', () => {
    const S = initialState(); S.show.pill = false; S.packs[2].caption = 'בוקר טוב';
    drawStory(canvas(), scene(S), 2);
    expect(texts().some((t) => t.startsWith('דבוקה'))).toBe(false);
    expect(texts()).toContain('בוקר טוב');
  });

  it('the card names the run only when chartName is on', () => {
    drawStory(canvas(), scene(), 2);
    expect(texts()).not.toContain('Dana Levi');
    calls = [];
    const S = initialState(); S.show.chartName = true;
    drawStory(canvas(), scene(S), 2);
    expect(texts()).toContain('Dana Levi');
  });

  it('summary layout: short pill, the date without "אימון ", route drawn unless noMap', () => {
    const S = initialState(); S.layout = 'summary';
    drawStory(canvas(), scene(S), 2);
    expect(texts()).toContain('דבוקה 2');
    expect(texts()).toContain('שלישי 22.9');
    const arcs = calls.filter((c) => c.fn === 'arc').length;
    expect(arcs).toBe(4); // start and end dots, two rings each

    calls = [];
    drawStory(canvas(), scene(S), 2, 'noMap');
    expect(calls.filter((c) => c.fn === 'arc')).toHaveLength(0);
  });

  it('a pack with no runners still draws, with "–" placeholders', () => {
    drawStory(canvas(), scene(initialState(), session([])), 3);
    expect(texts()).toContain('דבוקה 3 · אימון שלישי · 22.9');
    expect(texts().some((t) => t.includes('–'))).toBe(true);
    expect(texts()).not.toContain('ניתוח אימון');
  });

  it('the logo on the card is always the black one', () => {
    const white = img(300, 150);
    drawStory(canvas(), scene(initialState(), session(), { logos: { badge: white } }), 2);
    const images = drawn();
    expect(images).toContain(white); // the story's own (white) logo
    expect(images.some((d) => d instanceof HTMLCanvasElement)).toBe(true); // the recoloured one, on the card
  });
});

describe('renderExport', () => {
  it('full and noMap are 1080×1920', () => {
    for (const v of ['full', 'noMap'] as const) {
      const c = renderExport(scene(), 2, v);
      expect([c.width, c.height]).toEqual([STORY_W, STORY_H]);
    }
  });

  it('splits is the card plus its margin, and draws only the card', () => {
    const c = renderExport(scene(), 2, 'splits');
    expect([c.width, c.height]).toEqual([980, 550]);
    expect(texts()).toContain('ניתוח אימון');
    expect(texts().some((t) => t.startsWith('דבוקה'))).toBe(false);
  });

  it('splits with no laps is an empty card-sized canvas', () => {
    const c = renderExport(scene(initialState(), session([run({ laps: [] })])), 2, 'splits');
    expect([c.width, c.height]).toEqual([980, 550]);
    expect(texts()).toEqual([]);
  });
});

describe('toPngBlob', () => {
  it('resolves with the PNG blob', async () => {
    const c = canvas(2, 2);
    const blob = new Blob(['x'], { type: 'image/png' });
    const spy = vi.fn((cb: BlobCallback, type?: string) => { expect(type).toBe('image/png'); cb(blob); });
    c.toBlob = spy as never;
    await expect(toPngBlob(c)).resolves.toBe(blob);
  });

  it('rejects when the browser gives no blob', async () => {
    const c = canvas(2, 2);
    c.toBlob = ((cb: BlobCallback) => cb(null)) as never;
    await expect(toPngBlob(c)).rejects.toThrow('toBlob failed');
  });
});
