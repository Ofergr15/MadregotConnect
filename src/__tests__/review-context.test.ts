import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_VERSION } from '@/lib/version';
import {
  collectReviewContext, compressImage, dataUrlBytes, describeDevice, formatBytes, reviewContextRows,
} from '@/lib/review-context';

// The browser-facing half of src/lib/review-context.ts (the snapshot and the image
// shrinker, on stubbed globals) plus edge cases of the pure helpers. The helpers'
// main cases live in reviewContext.test.ts. All data here is synthetic.

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('describeDevice: browsers that also carry another browser\'s token', () => {
  it.each([
    ['Edge on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0', 'Windows PC · Edge'],
    ['legacy Edge', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0.3538.102 Safari/537.36 Edge/18.19042', 'Windows PC · Edge'],
    ['Edge on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/120.0.0.0 Mobile/15E148 Safari/605.1.15', 'iPhone · iOS 17.4 · Edge'],
    ['Edge on Android', 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 EdgA/120.0.0.0', 'Android phone · Android 14 · Edge'],
    ['Firefox on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/121.0 Mobile/15E148 Safari/605.1.15', 'iPhone · iOS 17.4 · Firefox'],
    ['Firefox on Linux', 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0', 'Other · Firefox'],
  ])('%s', (_name, ua, expected) => {
    expect(describeDevice(ua)).toBe(expected);
  });

  it('reads the iOS version of an iPad that admits to being one', () => {
    expect(describeDevice('Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1'))
      .toBe('iPad · iOS 12.5 · Safari');
  });

  it('names no browser for a home-screen web view, whose UA has none', () => {
    expect(describeDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'))
      .toBe('iPhone · iOS 17.4');
  });
});

describe('collectReviewContext', () => {
  const input = { page: '/dashboard/plan', pageLabel: 'Plan', locale: 'he' };

  function stubBrowser(opts: { displayMode?: boolean; iosStandalone?: boolean; noMatchMedia?: boolean } = {}) {
    vi.stubGlobal('window', {
      innerWidth: 390,
      innerHeight: 844,
      matchMedia: opts.noMatchMedia
        ? undefined
        : (q: string) => ({ matches: q === '(display-mode: standalone)' && opts.displayMode === true }),
    });
    vi.stubGlobal('navigator', { userAgent: IPHONE, standalone: opts.iosStandalone });
  }

  it('returns null off the browser', () => {
    vi.stubGlobal('window', undefined);
    expect(collectReviewContext(input)).toBeNull();
  });

  it('snapshots the whole context', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-02T03:04:05.000Z'));
    stubBrowser();
    expect(collectReviewContext(input)).toEqual({
      ...input,
      appVersion: APP_VERSION,
      device: 'iPhone · iOS 17.4 · Safari',
      standalone: false,
      viewport: '390×844',
      at: '2026-01-02T03:04:05.000Z',
    });
  });

  it('reads standalone from display-mode, or from the iOS-only navigator flag', () => {
    stubBrowser({ displayMode: true });
    expect(collectReviewContext(input)?.standalone).toBe(true);
    stubBrowser({ iosStandalone: true });
    expect(collectReviewContext(input)?.standalone).toBe(true);
  });

  it('survives a browser without matchMedia', () => {
    stubBrowser({ noMatchMedia: true });
    expect(collectReviewContext(input)?.standalone).toBe(false);
  });

  it('keeps a null page null', () => {
    stubBrowser();
    expect(collectReviewContext({ page: null, pageLabel: null, locale: 'en' }))
      .toMatchObject({ page: null, pageLabel: null, locale: 'en' });
  });
});

describe('reviewContextRows', () => {
  it('lists every reading in display order, without locale or timestamp', () => {
    const labels = { page: 'P', version: 'V', device: 'D', screen: 'S', mode: 'M' };
    expect(reviewContextRows({
      page: '/feed', pageLabel: 'Feed', appVersion: '1.2.3', device: 'iPhone', standalone: true,
      viewport: '390×844', locale: 'he', at: '2026-01-02T03:04:05.000Z',
    }, labels)).toEqual([
      { label: 'P', value: 'Feed' },
      { label: 'V', value: '1.2.3' },
      { label: 'D', value: 'iPhone' },
      { label: 'S', value: '390×844' },
      { label: 'M', value: 'PWA' },
    ]);
    expect(reviewContextRows({}, labels)).toEqual([]);
  });
});

describe('compressImage', () => {
  const ORIGINAL = `data:image/png;base64,${'A'.repeat(400)}`;
  const SMALL = 'data:image/jpeg;base64,BBBB';
  const file = {} as File; // only ever handed to the stubbed FileReader

  let env: {
    readFails: boolean; decodeFails: boolean; noContext: boolean;
    width: number; height: number; encoded: string;
  };
  let canvas: { width: number; height: number; getContext: () => unknown; toDataURL: ReturnType<typeof vi.fn> };
  let drawImage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    env = { readFails: false, decodeFails: false, noContext: false, width: 1179, height: 2556, encoded: SMALL };
    drawImage = vi.fn();
    canvas = {
      width: 0,
      height: 0,
      getContext: () => (env.noContext ? null : { drawImage }),
      toDataURL: vi.fn(() => env.encoded),
    };
    vi.stubGlobal('FileReader', class {
      result: string | null = null;
      onload?: () => void;
      onerror?: () => void;
      readAsDataURL() {
        queueMicrotask(() => {
          if (env.readFails) return this.onerror?.();
          this.result = ORIGINAL;
          this.onload?.();
        });
      }
    });
    vi.stubGlobal('Image', class {
      width = env.width;
      height = env.height;
      onload?: () => void;
      onerror?: () => void;
      set src(_url: string) {
        queueMicrotask(() => (env.decodeFails ? this.onerror?.() : this.onload?.()));
      }
    });
    vi.stubGlobal('document', { createElement: () => canvas });
  });

  it('scales the long edge to 1280 and encodes as JPEG', async () => {
    expect(await compressImage(file)).toBe(SMALL);
    expect([canvas.width, canvas.height]).toEqual([590, 1280]);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 590, 1280);
    expect(canvas.toDataURL).toHaveBeenCalledWith('image/jpeg', 0.7);
  });

  it('honours a custom edge and quality, on a landscape image', async () => {
    Object.assign(env, { width: 2000, height: 1000 });
    await compressImage(file, 500, 0.4);
    expect([canvas.width, canvas.height]).toEqual([500, 250]);
    expect(canvas.toDataURL).toHaveBeenCalledWith('image/jpeg', 0.4);
  });

  it('never upscales a small image', async () => {
    Object.assign(env, { width: 300, height: 200 });
    await compressImage(file);
    expect([canvas.width, canvas.height]).toEqual([300, 200]);
  });

  it('keeps the original when re-encoding made it bigger', async () => {
    env.encoded = `data:image/jpeg;base64,${'B'.repeat(800)}`;
    expect(await compressImage(file)).toBe(ORIGINAL);
  });

  it('keeps the original when the canvas encodes to nothing', async () => {
    // A zero-sized or over-limit canvas answers "data:," instead of throwing. It is
    // shorter than any image, so a length check alone swaps the screenshot for it.
    env.encoded = 'data:,';
    expect(await compressImage(file)).toBe(ORIGINAL);
  });

  it('keeps the original when there is no 2d context or the image cannot be decoded', async () => {
    env.noContext = true;
    expect(await compressImage(file)).toBe(ORIGINAL);
    env.noContext = false;
    env.decodeFails = true;
    expect(await compressImage(file)).toBe(ORIGINAL);
  });

  it('rejects when the file itself cannot be read', async () => {
    env.readFails = true;
    await expect(compressImage(file)).rejects.toThrow('read-failed');
  });
});

describe('dataUrlBytes / formatBytes edges', () => {
  it('measures empty, unpadded and double-padded payloads', () => {
    expect(dataUrlBytes('')).toBe(0);
    expect(dataUrlBytes('data:image/png;base64,')).toBe(0);
    expect(dataUrlBytes('data:image/png;base64,YWJj')).toBe(3); // "abc"
    expect(dataUrlBytes('data:image/png;base64,YQ==')).toBe(1); // "a"
  });

  it('switches unit exactly at 1 KB and 1 MB', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
  });
});
