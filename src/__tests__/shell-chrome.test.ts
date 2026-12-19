// @vitest-environment happy-dom
/**
 * shell-chrome edge cases. The basic contract (default, unmount, toggle, two screens) is in
 * shellChrome.test.tsx; this file covers the server snapshot, readers that mount late or leave,
 * StrictMode's double effects, handing over between screens, and needless re-renders.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { StrictMode, createElement as h } from 'react';
import { renderToString } from 'react-dom/server';
import { cleanup, render, renderHook } from '@testing-library/react';
import { useHideShellHeader, useShellHeaderHidden } from '@/lib/shell-chrome';

const hide = (active = true) =>
  renderHook(({ on }: { on: boolean }) => useHideShellHeader(on), { initialProps: { on: active } });
const read = () => renderHook(() => useShellHeaderHidden());

function Reader() {
  return h('span', null, String(useShellHeaderHidden()));
}
function Screen() {
  useHideShellHeader(true);
  return null;
}

afterEach(() => {
  cleanup();
  // The flag is module-level: a count left behind would fold the header for good.
  const after = read();
  expect(after.result.current).toBe(false);
  after.unmount();
});

describe('useShellHeaderHidden', () => {
  it('renders the header on the server, even while a client screen holds the flag', () => {
    hide();
    expect(renderToString(h(Reader))).toBe('<span>false</span>');
  });

  it('a reader that mounts after the screen sees the header already hidden', () => {
    hide();
    expect(read().result.current).toBe(true);
  });

  it('tells every mounted reader', () => {
    const a = read();
    const b = read();
    const screen = hide();
    expect([a.result.current, b.result.current]).toEqual([true, true]);
    screen.unmount();
    expect([a.result.current, b.result.current]).toEqual([false, false]);
  });

  it('a reader that left is no longer updated, and the others still are', () => {
    const gone = read();
    const stays = read();
    gone.unmount();
    hide();
    expect(gone.result.current).toBe(false);
    expect(stays.result.current).toBe(true);
  });

  it('does not re-render the shell when a second screen joins or leaves', () => {
    let renders = 0;
    const reader = renderHook(() => {
      renders += 1;
      return useShellHeaderHidden();
    });
    hide();
    const before = renders;
    const second = hide();
    second.unmount();
    expect(renders).toBe(before);
    expect(reader.result.current).toBe(true);
  });
});

describe('useHideShellHeader', () => {
  it('counts a screen once however often it re-renders', () => {
    const reader = read();
    const screen = hide();
    screen.rerender({ on: true });
    screen.rerender({ on: true });
    screen.unmount();
    expect(reader.result.current).toBe(false);
  });

  it('an inactive screen leaving does not release another screen’s hold', () => {
    const reader = read();
    hide();
    const idle = hide(false);
    idle.unmount();
    expect(reader.result.current).toBe(true);
  });

  it('a screen that went inactive before unmounting releases only once', () => {
    const reader = read();
    const screen = hide();
    screen.rerender({ on: false });
    screen.unmount();
    expect(reader.result.current).toBe(false);
    // A double release would leave the count at -1, and this screen could not hide the header.
    hide();
    expect(reader.result.current).toBe(true);
  });

  it('stays balanced under StrictMode, which runs the effect twice', () => {
    const reader = read();
    const screen = render(h(StrictMode, null, h(Screen)));
    expect(reader.result.current).toBe(true);
    screen.unmount();
    expect(reader.result.current).toBe(false);
  });

  it('stays hidden when one hiding screen replaces another in the same commit', () => {
    const reader = read();
    const page = render(h(Screen, { key: 'home' }));
    page.rerender(h(Screen, { key: 'progress' }));
    expect(reader.result.current).toBe(true);
    page.unmount();
    expect(reader.result.current).toBe(false);
  });
});
