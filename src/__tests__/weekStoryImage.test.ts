// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * lib/reports/week-story-image.ts against a recording 2D context (happy-dom has no canvas): the five looks,
 * the backgrounds and their fall-backs, the logo per look and its size, the RTL/LTR layout of dates and number
 * cells, the label wrap, the body deltas, the days chart, the hit-map hand-off and the export format. The model
 * (picks, values, deltas) is in weekStoryModel.test.ts; this is only what ends up on the canvas.
 */

const share = vi.hoisted(() => ({
  loadImage: vi.fn(),
  drawCover: vi.fn(),
}));
const hit = vi.hoisted(() => ({ recordHitMap: vi.fn() }));

vi.mock('@/lib/feed/share-image', async (orig) => ({
  ...(await orig<typeof import('@/lib/feed/share-image')>()),
  loadImage: share.loadImage,
  drawCover: share.drawCover,
  resolveFontStack: () => 'TestFont',
}));
vi.mock('@/lib/share/hit-map', () => ({ recordHitMap: hit.recordHitMap }));

import { BRAND_SRC, renderWeekStory, type WeekStoryInput } from '@/lib/reports/week-story-image';
import { initialStoryState, type WeekStoryState } from '@/lib/reports/week-story';
import type { Last7Report } from '@/lib/reports/last-7-days';

type Call = { fn: string; args: unknown[] };
let calls: Call[] = [];
let noContext = false;
let blobOut: Blob | null = new Blob(['x']);
let exported: { type?: string; quality?: unknown } = {};

function recorder(): CanvasRenderingContext2D {
  const state: Record<string | symbol, unknown> = {};
  return new Proxy(state, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'measureText') return (s: string) => ({ width: String(s).length * 20 });
      if (k === 'createLinearGradient' || k === 'createRadialGradient') {
        return (...args: unknown[]) => {
          const stops: unknown[] = [];
          calls.push({ fn: String(k), args: [...args, stops] });
          return { addColorStop: (at: number, c: string) => { stops.push([at, c]); } };
        };
      }
      return (...args: unknown[]) => { calls.push({ fn: String(k), args }); };
    },
    set(t, k, v) { t[k] = v; calls.push({ fn: `set:${String(k)}`, args: [v] }); return true; },
  }) as unknown as CanvasRenderingContext2D;
}

const logoImg = (w = 300, h = 100) => {
  const im = document.createElement('img');
  Object.defineProperty(im, 'naturalWidth', { value: w });
  Object.defineProperty(im, 'naturalHeight', { value: h });
  return im;
};

beforeEach(() => {
  calls = [];
  noContext = false;
  blobOut = new Blob(['x']);
  exported = {};
  share.loadImage.mockReset().mockImplementation(async () => logoImg());
  share.drawCover.mockReset();
  hit.recordHitMap.mockReset().mockImplementation(() => () => ({ logo: { x0: 1, y0: 2, x1: 3, y1: 4 } }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => (noContext ? null : recorder())) as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb: BlobCallback, type?: string, quality?: unknown) {
    exported = { type, quality };
    cb(blobOut);
  });
  if (!('fonts' in document)) Object.defineProperty(document, 'fonts', { value: { ready: Promise.resolve() }, configurable: true });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const day = (i: number, km: number, seconds = km * 300) => ({
  date: `2026-12-${String(10 + i).padStart(2, '0')}`, weekday: i, km, seconds, runs: km ? 1 : 0, elevation: 0, calories: 0, runsList: [],
});
const report = (over: Partial<Last7Report> = {}): Last7Report => ({
  days: [day(0, 10), day(1, 0), day(2, 5), day(3, 0), day(4, 12), day(5, 0), day(6, 8)] as unknown as Last7Report['days'],
  from: '2026-12-10', to: '2026-12-16',
  km: 35, seconds: 10_500, runs: 4, elevation: 120, calories: 2400, paceSeconds: 300,
  sleepSeconds: 7 * 3600, restingHr: 52,
  ...over,
});
const stateFor = (r: Last7Report, lang: 'he' | 'en', over: Partial<WeekStoryState> = {}): WeekStoryState =>
  ({ ...initialStoryState(r, lang), ...over });
const input = (over: Partial<WeekStoryInput> = {}, st: Partial<WeekStoryState> = {}, lang: 'he' | 'en' = 'he'): WeekStoryInput => {
  const r = over.report ?? report();
  return { report: r, athleteName: 'Dana Levi', state: stateFor(r, lang, st), ...over };
};

const texts = () => calls.filter(c => c.fn === 'fillText').map(c => String(c.args[0]));
const textAt = (s: string) => calls.find(c => c.fn === 'fillText' && c.args[0] === s);
const sets = (k: string) => calls.filter(c => c.fn === `set:${k}`).map(c => c.args[0]);
const logoDraws = () => calls.filter(c => c.fn === 'drawImage');
const linear = () => calls.filter(c => c.fn === 'createLinearGradient');
const radial = () => calls.filter(c => c.fn === 'createRadialGradient');

describe('renderWeekStory — export and canvas', () => {
  it('a coloured card is a JPEG at 0.92 on a 1080×1920 canvas', async () => {
    const created: HTMLCanvasElement[] = [];
    const make = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = make(tag);
      if (tag === 'canvas') created.push(el as HTMLCanvasElement);
      return el;
    }) as never);
    const blob = await renderWeekStory(input());
    expect(blob).toBe(blobOut);
    expect(exported).toEqual({ type: 'image/jpeg', quality: 0.92 });
    expect([created[0].width, created[0].height]).toEqual([1080, 1920]);
  });

  it('a sticker is a transparent PNG with no background painted', async () => {
    await renderWeekStory(input({}, { background: 'sticker' }));
    expect(exported.type).toBe('image/png');
    expect(linear()).toHaveLength(0);
    expect(radial()).toHaveLength(0);
    expect(share.drawCover).not.toHaveBeenCalled();
  });

  it('no 2D context: throws before drawing', async () => {
    noContext = true;
    await expect(renderWeekStory(input())).rejects.toThrow('Canvas not supported');
    expect(share.loadImage).not.toHaveBeenCalled();
  });

  it('a failed export rejects', async () => {
    blobOut = null;
    await expect(renderWeekStory(input())).rejects.toThrow('Canvas export failed');
  });

  it('sets the card direction from the language', async () => {
    await renderWeekStory(input());
    expect(sets('direction')[0]).toBe('rtl');
    calls = [];
    await renderWeekStory(input({}, {}, 'en'));
    expect(sets('direction')[0]).toBe('ltr');
  });
});

describe('renderWeekStory — backgrounds', () => {
  it('club: the 160° gradient with its three stops and two soft lights', async () => {
    await renderWeekStory(input({}, { background: 'club' }));
    const g = linear()[0].args;
    expect(g.slice(0, 4)).toEqual([1080 * 0.33, 0, 1080 * 0.67, 1920]);
    expect(g[4]).toEqual([[0, '#2f45ff'], [0.45, '#1f22b8'], [1, '#1b1150']]);
    expect(radial()).toHaveLength(2);
  });

  it('sunset and night: their own stops and no lights', async () => {
    await renderWeekStory(input({}, { background: 'sunset' }));
    expect(linear()[0].args[4]).toEqual([[0, '#FF8A3D'], [0.45, '#FF5315'], [1, '#8a1f3d']]);
    expect(radial()).toHaveLength(0);
    calls = [];
    await renderWeekStory(input({}, { background: 'night' }));
    expect(linear()[0].args[4]).toEqual([[0, '#23263a'], [1, '#0b0d1d']]);
    expect(radial()).toHaveLength(0);
  });

  it('photo with the athlete\'s own picture: decoded as a bitmap, drawn to cover, then shaded', async () => {
    const bitmap = { width: 2000, height: 1000 };
    const decode = vi.fn(async () => bitmap);
    vi.stubGlobal('createImageBitmap', decode);
    const photo = new Blob(['p']);
    await renderWeekStory(input({ photo }, { background: 'photo' }));
    expect(decode).toHaveBeenCalledWith(photo);
    expect(share.drawCover).toHaveBeenCalledWith(expect.anything(), bitmap, 2000, 1000);
    expect(linear()[0].args.slice(0, 4)).toEqual([0, 0, 0, 1920]);
    expect(linear()[0].args[4]).toEqual([[0, 'rgba(0,0,0,0.25)'], [1, 'rgba(0,0,0,0.6)']]);
    expect(radial()).toHaveLength(0);
  });

  it('photo without a picture: the club photo, sized by its natural size', async () => {
    const club = logoImg(1600, 900);
    share.loadImage.mockImplementation(async (src: string) => (src === '/images/runners-group.jpg' ? club : logoImg()));
    await renderWeekStory(input({}, { background: 'photo' }));
    expect(share.loadImage).toHaveBeenCalledWith('/images/runners-group.jpg');
    expect(share.drawCover).toHaveBeenCalledWith(expect.anything(), club, 1600, 900);
  });

  it('a photo that will not decode falls back to the club colours', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('bad'); }));
    await renderWeekStory(input({ photo: new Blob(['p']) }, { background: 'photo' }));
    expect(share.drawCover).not.toHaveBeenCalled();
    expect(linear()[0].args[4]).toEqual([[0, '#2f45ff'], [0.45, '#1f22b8'], [1, '#1b1150']]);
    expect(radial()).toHaveLength(2);
    expect(exported.type).toBe('image/jpeg');
  });
});

describe('renderWeekStory — logo', () => {
  it('each look loads its own logo unless one is picked', async () => {
    const want = { totals: 'wordmark', days: 'stairs', bar: 'badge', body: 'wordmark', minimal: 'badge' } as const;
    for (const [look, brand] of Object.entries(want)) {
      share.loadImage.mockClear();
      await renderWeekStory(input({}, { look: look as WeekStoryState['look'] }));
      expect(share.loadImage).toHaveBeenCalledWith(BRAND_SRC[brand]);
    }
    share.loadImage.mockClear();
    await renderWeekStory(input({}, { look: 'totals', brand: 'stairs' }));
    expect(share.loadImage).toHaveBeenCalledWith('/images/stairs-white.png');
  });

  it('wordmark is 68px tall, the marks 136px, width kept to the aspect, centred', async () => {
    await renderWeekStory(input({}, { look: 'totals' }));
    const [, x, , w, h] = logoDraws()[0].args as number[];
    expect([w, h]).toEqual([204, 68]);
    expect(x).toBe((1080 - 204) / 2);
    calls = [];
    await renderWeekStory(input({}, { look: 'days' }));
    expect((logoDraws()[0].args as number[]).slice(3)).toEqual([408, 136]);
  });

  it('a logo that fails to load is left out and the card still renders', async () => {
    share.loadImage.mockRejectedValue(new Error('404'));
    await expect(renderWeekStory(input())).resolves.toBe(blobOut);
    expect(logoDraws()).toHaveLength(0);
    expect(texts()).toContain('35.0');
  });
});

describe('renderWeekStory — title, dates and name', () => {
  it('Hebrew: title, the range newest-first, name line; numbers drawn LTR', async () => {
    await renderWeekStory(input());
    expect(texts()).toContain('השבוע שלי');
    expect(texts()).toContain('16.12 – 10.12');
    expect(texts()).toContain('Dana Levi · madregot.app');
    // The range is drawn inside a save/ltr/restore.
    const at = calls.findIndex(c => c.fn === 'fillText' && c.args[0] === '16.12 – 10.12');
    const before = calls.slice(0, at).filter(c => c.fn === 'set:direction').map(c => c.args[0]);
    expect(before[before.length - 1]).toBe('ltr');
  });

  it('English: the range oldest-first', async () => {
    await renderWeekStory(input({}, {}, 'en'));
    expect(texts()).toContain('My week');
    expect(texts()).toContain('10.12 – 16.12');
  });

  it('a blank title, dates off and name off draw none of them', async () => {
    await renderWeekStory(input({}, { title: '   ', dates: false, name: false }));
    expect(texts().some(t => t.includes('madregot.app') || t.includes('–') && t.includes('.12'))).toBe(false);
    expect(texts()).not.toContain('   ');
  });

  it('no athlete name: just the site; the title is trimmed', async () => {
    await renderWeekStory(input({ athleteName: '  ' }, { title: '  Hi  ' }));
    expect(texts()).toContain('madregot.app');
    expect(texts()).toContain('Hi');
  });
});

describe('renderWeekStory — totals', () => {
  it('eight picks: four big cells, a divider, four small cells', async () => {
    // Sleep and the resting pulse are the athlete's own tap: the card opens on the other six.
    const st = initialStoryState(report(), 'he');
    expect(st.picks.totals).toEqual(['km', 'runs', 'time', 'pace', 'elev', 'cal']);
    await renderWeekStory(input({}, { look: 'totals', picks: { ...st.picks, totals: [...st.picks.totals, 'sleep', 'rhr'] } }));
    for (const v of ['35.0', '4', '5:00', '120', '2,400', '52']) expect(texts()).toContain(v);
    const divider = calls.filter(c => c.fn === 'fillRect' && c.args[0] === 80 && c.args[3] === 2);
    expect(divider).toHaveLength(1);
  });

  it('four picks or fewer: no divider', async () => {
    const r = report();
    const st = initialStoryState(r, 'he');
    await renderWeekStory(input({}, { look: 'totals', picks: { ...st.picks, totals: ['km', 'runs', 'time', 'pace'] } }));
    expect(calls.filter(c => c.fn === 'fillRect' && c.args[0] === 80 && c.args[3] === 2)).toHaveLength(0);
  });

  it('RTL puts the first pick on the right; LTR on the left', async () => {
    await renderWeekStory(input({}, { look: 'totals' }));
    expect(textAt('35.0')!.args[1]).toBeGreaterThan(textAt('4')!.args[1] as number);
    calls = [];
    await renderWeekStory(input({}, { look: 'totals' }, 'en'));
    expect(textAt('35.0')!.args[1]).toBeLessThan(textAt('4')!.args[1] as number);
  });

  it('a label wider than its cell breaks at a space onto two lines', async () => {
    // The resting pulse is on a picture only when it was picked.
    const st = initialStoryState(report(), 'he');
    await renderWeekStory(input({}, { look: 'totals', picks: { ...st.picks, totals: [...st.picks.totals, 'sleep', 'rhr'] } }));
    // "דופק מנוחה ממוצע" in the row of four: 3 words, cut after 2.
    expect(texts()).toContain('דופק מנוחה');
    expect(texts()).toContain('ממוצע');
    expect(texts()).not.toContain('דופק מנוחה ממוצע');
    const a = textAt('דופק מנוחה')!.args[2] as number;
    const b = textAt('ממוצע')!.args[2] as number;
    expect(b - a).toBe(48);
    // A one-word label never splits.
    expect(texts()).toContain('ריצות');
  });
});

describe('renderWeekStory — days', () => {
  it('seven weekday labels and a value on each day with a run', async () => {
    await renderWeekStory(input({}, { look: 'days', sleepStrip: false }));
    for (const d of ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳']) expect(texts()).toContain(d);
    for (const v of ['10', '5', '12', '8']) expect(texts()).toContain(v);
    expect(texts()).not.toContain('0');
  });

  it('bar values off: no numbers over the bars', async () => {
    await renderWeekStory(input({}, { look: 'days', barValues: false, sleepStrip: false }));
    expect(texts()).not.toContain('12');
  });

  it('time metric: minutes with the language\'s mark', async () => {
    await renderWeekStory(input({}, { look: 'days', chartMetric: 'time', sleepStrip: false }));
    expect(texts()).toContain('60׳');
    calls = [];
    await renderWeekStory(input({}, { look: 'days', chartMetric: 'time', sleepStrip: false }, 'en'));
    expect(texts()).toContain('60m');
  });

  it('average line: dashed, with the average and its label', async () => {
    await renderWeekStory(input({}, { look: 'days', avgLine: true, sleepStrip: false }));
    expect(calls.filter(c => c.fn === 'setLineDash').map(c => c.args[0])).toEqual([[16, 12], []]);
    expect(texts()).toContain('5'); // (10+5+12+8)/7 = 5
    expect(texts()).toContain('ממוצע');
  });

  it('sleep strip: dashed for an unrecorded night, solid for a recorded one, plus the legend', async () => {
    const nights = [{ date: '2026-12-10', sleep_seconds: 8 * 3600, resting_hr: null }];
    await renderWeekStory(input({ nights }, { look: 'days', sleepStrip: true }));
    expect(sets('fillStyle')).toContain('#B7ACFF');
    expect(sets('globalAlpha')).toContain(1);
    expect(sets('fillStyle')).toContain('rgba(255,255,255,0.35)');
    expect(texts()).toContain('פס סגול = כמה ישנת בכל לילה, בהיר = יותר');
  });

  it('a week of zeroes still draws seven stub bars and no values', async () => {
    const r = report({ days: report().days.map(d => ({ ...d, km: 0, seconds: 0 })) });
    await renderWeekStory(input({ report: r }, { look: 'days', sleepStrip: false }));
    expect(sets('fillStyle').filter(f => f === 'rgba(255,255,255,0.25)')).toHaveLength(7);
  });
});

describe('renderWeekStory — body', () => {
  const prev = report({ sleepSeconds: 6 * 3600, restingHr: 55 });

  it('two tiles with labels, values and both deltas', async () => {
    await renderWeekStory(input({ previous: prev }, { look: 'body' }));
    expect(texts()).toContain('שינה בממוצע');
    expect(texts()).toContain('דופק מנוחה ממוצע');
    expect(texts()).toContain('+1:00');
    expect(texts()).toContain('↓ 3');
    expect(texts().filter(t => t === 'משבוע שעבר')).toHaveLength(2);
    expect(sets('fillStyle').filter(f => f === '#7CF5C4')).toHaveLength(2);
  });

  it('a worse week shows the warning colour', async () => {
    await renderWeekStory(input({ previous: report({ sleepSeconds: 8 * 3600, restingHr: 50 }) }, { look: 'body' }));
    expect(sets('fillStyle').filter(f => f === '#FFB3B3')).toHaveLength(2);
  });

  it('deltas off or no previous week: no delta text', async () => {
    await renderWeekStory(input({ previous: prev }, { look: 'body', deltas: false }));
    expect(texts()).not.toContain('משבוע שעבר');
    calls = [];
    await renderWeekStory(input({}, { look: 'body' }));
    expect(texts()).not.toContain('משבוע שעבר');
  });

  it('only the tiles the week has', async () => {
    const r = report({ restingHr: null });
    await renderWeekStory(input({ report: r }, { look: 'body' }));
    expect(texts()).toContain('שינה בממוצע');
    expect(texts()).not.toContain('דופק מנוחה ממוצע');
  });
});

describe('renderWeekStory — bar and minimal', () => {
  it('bar: the dark rounded bar and four cells', async () => {
    await renderWeekStory(input({}, { look: 'bar' }));
    expect(sets('fillStyle')).toContain('rgba(10,12,30,0.55)');
    for (const v of ['35.0', '4']) expect(texts()).toContain(v);
    // The bar look has no name line.
    expect(texts()).not.toContain('Dana Levi · madregot.app');
  });

  it('minimal: one big number and "<label> this week"', async () => {
    await renderWeekStory(input({}, { look: 'minimal' }, 'en'));
    expect(texts()).toContain('35.0');
    expect(texts()).toContain('km this week');
    expect(calls.filter(c => c.fn === 'set:font').map(c => c.args[0])).toContain('900 336px TestFont');
  });

  it('minimal with no pick falls back to km', async () => {
    const r = report();
    const st = initialStoryState(r, 'he');
    await renderWeekStory(input({}, { look: 'minimal', picks: { ...st.picks, minimal: [] } }));
    expect(texts()).toContain('ק״מ השבוע');
  });

  it('the `look` override draws another look with the same state', async () => {
    await renderWeekStory(input({ look: 'minimal' }, { look: 'totals' }, 'en'));
    expect(texts()).toContain('km this week');
  });
});

describe('renderWeekStory — hit map', () => {
  it('no callback: nothing is recorded', async () => {
    await renderWeekStory(input());
    expect(hit.recordHitMap).not.toHaveBeenCalled();
  });

  it('records after the background and hands the map back', async () => {
    const onHitMap = vi.fn();
    await renderWeekStory(input({ onHitMap }));
    expect(onHitMap).toHaveBeenCalledWith({ logo: { x0: 1, y0: 2, x1: 3, y1: 4 } });
    const known = hit.recordHitMap.mock.calls[0][1];
    expect(known).toMatchObject({
      title: 'השבוע שלי', date: '16.12 – 10.12', lines: ['Dana Levi · madregot.app'], width: 1080, height: 1920,
    });
  });

  it('what is off is passed as off; the mark test only knows the loaded logo', async () => {
    const logo = logoImg();
    share.loadImage.mockResolvedValue(logo);
    await renderWeekStory(input({ onHitMap: vi.fn() }, { title: ' ', dates: false, name: false }));
    const known = hit.recordHitMap.mock.calls[0][1];
    expect(known).toMatchObject({ title: null, date: null, lines: [] });
    expect(known.isMark(logo)).toBe(true);
    expect(known.isMark(logoImg())).toBe(false);
  });
});
