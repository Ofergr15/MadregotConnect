import { afterEach, describe, expect, it, vi } from 'vitest';
import { isFramed } from '@/lib/framed';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('isFramed', () => {
  it('is false for a top-level window', () => {
    const win: Record<string, unknown> = {};
    win.self = win;
    win.top = win;
    vi.stubGlobal('window', win);
    expect(isFramed()).toBe(false);
  });

  it('is true when the window sits inside another one', () => {
    vi.stubGlobal('window', { self: {}, top: {} });
    expect(isFramed()).toBe(true);
  });

  it('treats a cross-origin parent (reading top throws) as framed', () => {
    const win = { self: {} } as Record<string, unknown>;
    Object.defineProperty(win, 'top', {
      get() {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    vi.stubGlobal('window', win);
    expect(isFramed()).toBe(true);
  });

  it('is false on the server, where there is no window', () => {
    vi.stubGlobal('window', undefined);
    expect(isFramed()).toBe(false);
  });
});
