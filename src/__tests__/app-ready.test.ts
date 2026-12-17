import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The signal the app-open splash waits for (lib/app-ready). If it is lost, the
 * splash sits on its fallback timer; if it fires after an unmount, the splash
 * sets state on a screen that is gone. `ready` is module state, so every test
 * loads a fresh copy.
 */
const EVENT = 'mc:app-ready';
let target: EventTarget;
const load = () => import('@/lib/app-ready');

beforeEach(() => {
  vi.resetModules();
  target = new EventTarget();
  vi.stubGlobal('window', target);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('markAppReady', () => {
  it('dispatches the event once, however many screens raise it', async () => {
    const { markAppReady } = await load();
    const heard = vi.fn();
    target.addEventListener(EVENT, heard);
    markAppReady();
    markAppReady();
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('does nothing on the server, and does not use up the signal', async () => {
    const { markAppReady, onAppReady } = await load();
    vi.stubGlobal('window', undefined);
    expect(() => markAppReady()).not.toThrow();

    vi.stubGlobal('window', target);
    const fn = vi.fn();
    onAppReady(fn);
    expect(fn).not.toHaveBeenCalled();
    markAppReady();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('onAppReady', () => {
  it('waits for the signal, then calls every listener without arguments', async () => {
    const { markAppReady, onAppReady } = await load();
    const a = vi.fn();
    const b = vi.fn();
    onAppReady(a);
    onAppReady(b);
    expect(a).not.toHaveBeenCalled();
    expect(b).not.toHaveBeenCalled();
    markAppReady();
    expect(a.mock.calls).toEqual([[]]);
    expect(b.mock.calls).toEqual([[]]);
  });

  it('calls a late listener synchronously and returns a harmless unsubscribe', async () => {
    const { markAppReady, onAppReady } = await load();
    markAppReady();
    const late = vi.fn();
    const off = onAppReady(late);
    expect(late.mock.calls).toEqual([[]]);
    expect(() => off()).not.toThrow();
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('never calls a listener that unsubscribed first, and leaves the others alone', async () => {
    const { markAppReady, onAppReady } = await load();
    const gone = vi.fn();
    const stays = vi.fn();
    const off = onAppReady(gone);
    onAppReady(stays);
    off();
    off();
    markAppReady();
    expect(gone).not.toHaveBeenCalled();
    expect(stays).toHaveBeenCalledTimes(1);
  });

  it('keeps two subscriptions of the same function separate', async () => {
    const { markAppReady, onAppReady } = await load();
    const fn = vi.fn();
    const offFirst = onAppReady(fn);
    onAppReady(fn);
    offFirst();
    markAppReady();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  // StrictMode mounts, unmounts and mounts again before the signal arrives.
  it('calls a remounted listener once', async () => {
    const { markAppReady, onAppReady } = await load();
    const fn = vi.fn();
    onAppReady(fn)();
    const off = onAppReady(fn);
    markAppReady();
    off();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('is already ready inside a listener, so subscribing or marking there is safe', async () => {
    const { markAppReady, onAppReady } = await load();
    const nested = vi.fn();
    const outer = vi.fn(() => { markAppReady(); onAppReady(nested); });
    onAppReady(outer);
    markAppReady();
    expect(outer).toHaveBeenCalledTimes(1);
    expect(nested).toHaveBeenCalledTimes(1);
  });
});
