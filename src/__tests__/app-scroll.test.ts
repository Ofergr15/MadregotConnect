// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  APP_SCROLL_ID,
  RESTORE_DEADLINE_MS,
  appScrollTop,
  consumeBackNavigation,
  forgetAppScroll,
  getAppScroller,
  nextRestoreStep,
  noteBackNavigation,
  recallAppScroll,
  rememberAppScroll,
  restoreAppScroll,
  scrollAppToTop,
} from '@/lib/app-scroll';

/**
 * The DOM half of app-scroll: finding the scroller, reading it, and the restore
 * loop that follows content as it loads. The pure half (offset memory, back
 * intent, the per-frame verdict) is in appScrollMemory.test.ts; only the exact
 * boundaries it leaves open are pinned here.
 */

/** <main> with a layout: happy-dom has none, so clamp scrollTop the way a browser does. */
function mountScroller(scrollHeight: number, clientHeight = 800) {
  const el = document.createElement('main');
  el.id = APP_SCROLL_ID;
  const box = { scrollHeight, top: 0 };
  Object.defineProperties(el, {
    scrollHeight: { get: () => box.scrollHeight },
    clientHeight: { get: () => clientHeight },
    scrollTop: {
      get: () => box.top,
      set: (v: number) => {
        box.top = Math.max(0, Math.min(v, box.scrollHeight - clientHeight));
      },
    },
  });
  document.body.appendChild(el);
  return { el, grow: (height: number) => { box.scrollHeight = height; } };
}

beforeEach(() => {
  document.body.innerHTML = '';
  forgetAppScroll();
  consumeBackNavigation();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('getAppScroller', () => {
  it('finds the shell container by its id', () => {
    const { el } = mountScroller(4000);
    expect(getAppScroller()).toBe(el);
  });

  it('is null outside the app shell', () => {
    expect(getAppScroller()).toBeNull();
  });

  it('is null on the server', () => {
    vi.stubGlobal('document', undefined);
    expect(getAppScroller()).toBeNull();
  });
});

describe('appScrollTop', () => {
  it('reads the container, not the window', () => {
    const { el } = mountScroller(4000);
    el.scrollTop = 640;
    vi.stubGlobal('scrollY', 77);
    expect(appScrollTop()).toBe(640);
  });

  // Pull-to-refresh asks "am I at the top?": a container at 0 is an answer, not
  // a reason to fall through to the window.
  it('trusts a container that sits at zero', () => {
    mountScroller(4000);
    vi.stubGlobal('scrollY', 77);
    expect(appScrollTop()).toBe(0);
  });

  it('falls back to the window, then to the document element', () => {
    vi.stubGlobal('scrollY', 250);
    expect(appScrollTop()).toBe(250);

    vi.stubGlobal('scrollY', 0);
    vi.spyOn(document.documentElement, 'scrollTop', 'get').mockReturnValue(90);
    expect(appScrollTop()).toBe(90);
  });

  it('is zero on an unscrolled page and on the server', () => {
    expect(appScrollTop()).toBe(0);
    vi.stubGlobal('document', undefined);
    vi.stubGlobal('window', undefined);
    expect(appScrollTop()).toBe(0);
  });
});

describe('scrollAppToTop', () => {
  it('scrolls the container smoothly by default and leaves the window alone', () => {
    const { el } = mountScroller(4000);
    const scrollTo = vi.spyOn(el, 'scrollTo').mockImplementation(() => {});
    const windowScrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    scrollAppToTop();
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: 'smooth' });
    expect(windowScrollTo).not.toHaveBeenCalled();
  });

  it('jumps when asked not to animate', () => {
    const { el } = mountScroller(4000);
    const scrollTo = vi.spyOn(el, 'scrollTo').mockImplementation(() => {});
    scrollAppToTop(false);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: 'auto' });
  });

  it('scrolls the window outside the app shell', () => {
    const windowScrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    scrollAppToTop();
    expect(windowScrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: 'smooth' });
  });

  it('does nothing on the server', () => {
    vi.stubGlobal('document', undefined);
    vi.stubGlobal('window', undefined);
    expect(() => scrollAppToTop()).not.toThrow();
  });
});

describe('restoreAppScroll', () => {
  let frames: Map<number, () => void>;

  /** Run the frame that is waiting, `ms` after the previous one. */
  function nextFrame(ms = 16) {
    vi.setSystemTime(Date.now() + ms);
    const due = [...frames.values()];
    frames.clear();
    due.forEach((run) => run());
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
    frames = new Map();
    let id = 0;
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => {
      frames.set(++id, run);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => frames.delete(handle));
  });

  it('lands in one step when the content is already tall enough', () => {
    const { el } = mountScroller(4000);
    restoreAppScroll(1200);
    expect(el.scrollTop).toBe(1200);
    expect(frames.size).toBe(0);
  });

  it('follows the content as it loads, then stops', () => {
    const { el, grow } = mountScroller(900);
    restoreAppScroll(1200);
    expect(el.scrollTop).toBe(100);

    grow(1500);
    nextFrame();
    expect(el.scrollTop).toBe(700);
    expect(frames.size).toBe(1);

    grow(4000);
    nextFrame();
    expect(el.scrollTop).toBe(1200);
    expect(frames.size).toBe(0);
  });

  it('gives up at the default deadline when the content never arrives', () => {
    const { el } = mountScroller(900);
    restoreAppScroll(1200);
    nextFrame(RESTORE_DEADLINE_MS - 1);
    expect(frames.size).toBe(1);
    nextFrame(1);
    expect(frames.size).toBe(0);
    expect(el.scrollTop).toBe(100);
  });

  it('honours a caller-supplied deadline', () => {
    mountScroller(900);
    restoreAppScroll(1200, 50);
    expect(frames.size).toBe(1);
    nextFrame(50);
    expect(frames.size).toBe(0);
  });

  it('leaves the list where the user scrolled it mid-restore', () => {
    const { el, grow } = mountScroller(900);
    restoreAppScroll(1200);
    grow(4000);
    el.scrollTop = 30;
    nextFrame();
    expect(el.scrollTop).toBe(30);
    expect(frames.size).toBe(0);
  });

  it('stops when cancelled, so the next screen is not scrolled', () => {
    const { el, grow } = mountScroller(900);
    const cancel = restoreAppScroll(1200);
    cancel();
    expect(frames.size).toBe(0);
    grow(4000);
    nextFrame();
    expect(el.scrollTop).toBe(100);
  });

  it('ignores a frame that still fires after the cancel', () => {
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const { el, grow } = mountScroller(900);
    restoreAppScroll(1200)();
    grow(4000);
    nextFrame();
    expect(el.scrollTop).toBe(100);
    expect(frames.size).toBe(0);
  });

  it.each([0, -50])('resets straight to the top for a target of %i', (target) => {
    const { el } = mountScroller(4000);
    el.scrollTop = 900;
    const cancel = restoreAppScroll(target);
    expect(el.scrollTop).toBe(0);
    expect(frames.size).toBe(0);
    expect(cancel).not.toThrow();
  });

  it('is a no-op with a usable canceller outside the app shell', () => {
    const cancel = restoreAppScroll(1200);
    expect(frames.size).toBe(0);
    expect(cancel).not.toThrow();
  });
});

describe('exact boundaries of the pure half', () => {
  it('remembers 24 screens and drops only the oldest at the 25th', () => {
    for (let i = 1; i <= 24; i++) rememberAppScroll(`/s-${i}`, i);
    expect(recallAppScroll('/s-1')).toBe(1);
    rememberAppScroll('/s-25', 25);
    expect(recallAppScroll('/s-1')).toBe(0);
    expect(recallAppScroll('/s-2')).toBe(2);
  });

  it('forgets every screen when called without a key', () => {
    rememberAppScroll('/a', 10);
    rememberAppScroll('/b', 20);
    forgetAppScroll();
    expect([recallAppScroll('/a'), recallAppScroll('/b')]).toEqual([0, 0]);
  });

  it('expires a back intent at exactly one second, and spends it', () => {
    noteBackNavigation(5_000);
    expect(consumeBackNavigation(6_000)).toBe(false);
    expect(consumeBackNavigation(5_001)).toBe(false);
  });

  it('reads a 4px drift as the clamp and 5px as the user', () => {
    const box = { scrollHeight: 4000, clientHeight: 800 };
    expect(nextRestoreStep(1200, { ...box, at: 104 }, 16, 1500, 100)).toEqual({ set: 1200, retry: false });
    expect(nextRestoreStep(1200, { ...box, at: 105 }, 16, 1500, 100)).toEqual({ set: 105, retry: false });
  });
});

describe('edges neither file pinned yet', () => {
  // Re-remembering a known screen is a renewal, not a 25th screen.
  it('renewing a screen at the cap evicts nobody, and moves it to the back', () => {
    for (let i = 1; i <= 24; i++) rememberAppScroll(`/s-${i}`, i);
    rememberAppScroll('/s-1', 100);
    expect(recallAppScroll('/s-1')).toBe(100);
    expect(recallAppScroll('/s-2')).toBe(2);
    rememberAppScroll('/s-25', 25);
    expect(recallAppScroll('/s-2')).toBe(0);
    expect(recallAppScroll('/s-1')).toBe(100);
  });

  it('forgetting a screen it never saw is harmless', () => {
    rememberAppScroll('/feed', 10);
    expect(() => forgetAppScroll('/never')).not.toThrow();
    expect(recallAppScroll('/feed')).toBe(10);
  });

  it('a second back intent re-arms the window from its own time', () => {
    noteBackNavigation(1_000);
    noteBackNavigation(1_800);
    expect(consumeBackNavigation(2_500)).toBe(true);
  });

  it('a back intent stamped at time 0 reads as never declared', () => {
    noteBackNavigation(0);
    expect(consumeBackNavigation(10)).toBe(false);
  });

  it('stops retrying exactly at the deadline, not one frame after', () => {
    const short = { at: 100, scrollHeight: 900, clientHeight: 800 };
    expect(nextRestoreStep(1200, short, 1499, 1500, 100).retry).toBe(true);
    expect(nextRestoreStep(1200, short, 1500, 1500, 100).retry).toBe(false);
  });

  it('a takeover ends the retry even while the content is still short', () => {
    const short = { at: 40, scrollHeight: 900, clientHeight: 800 };
    expect(nextRestoreStep(1200, short, 16, 1500, 100)).toEqual({ set: 40, retry: false });
  });

  it('holds an unreachable target at the end of the content until the deadline', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 2_000_000 });
    const frames: Array<() => void> = [];
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const { el } = mountScroller(1000);
    restoreAppScroll(Number.MAX_SAFE_INTEGER, 100);
    expect(el.scrollTop).toBe(200);
    expect(frames).toHaveLength(1);
    vi.setSystemTime(Date.now() + 100);
    frames.shift()!();
    expect(el.scrollTop).toBe(200);
    expect(frames).toHaveLength(0);
  });
});
