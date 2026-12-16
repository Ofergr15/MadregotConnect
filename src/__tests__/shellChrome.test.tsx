// @vitest-environment happy-dom
/**
 * shell-chrome: a screen can fold the phone header away only while it is mounted and active,
 * and two screens at once must not un-hide it early.
 */
import { afterEach, describe, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useHideShellHeader, useShellHeaderHidden } from '@/lib/shell-chrome';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Reader() {
  return <span data-testid="r">{String(useShellHeaderHidden())}</span>;
}
function Hider({ active }: { active: boolean }) {
  useHideShellHeader(active);
  return null;
}

const mounted: Array<{ root: Root; el: HTMLElement }> = [];
function mount(node: React.ReactElement) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => root.render(node));
  mounted.push({ root, el });
  return { root, el };
}
afterEach(() => {
  for (const m of mounted.splice(0)) { act(() => m.root.unmount()); m.el.remove(); }
});

describe('shell header flag', () => {
  it('is visible by default', () => {
    const { el } = mount(<Reader />);
    expect(el.textContent).toBe('false');
  });

  it('hides while an active screen is mounted and returns on unmount', () => {
    const reader = mount(<Reader />);
    const screen = mount(<Hider active />);
    expect(reader.el.textContent).toBe('true');
    act(() => screen.root.unmount());
    expect(reader.el.textContent).toBe('false');
  });

  it('an inactive screen does not hide it, and toggling active does', () => {
    const reader = mount(<Reader />);
    const screen = mount(<Hider active={false} />);
    expect(reader.el.textContent).toBe('false');
    act(() => screen.root.render(<Hider active />));
    expect(reader.el.textContent).toBe('true');
    act(() => screen.root.render(<Hider active={false} />));
    expect(reader.el.textContent).toBe('false');
  });

  it('stays hidden until the last screen is gone', () => {
    const reader = mount(<Reader />);
    const a = mount(<Hider active />);
    const b = mount(<Hider active />);
    act(() => a.root.unmount());
    expect(reader.el.textContent).toBe('true');
    act(() => b.root.unmount());
    expect(reader.el.textContent).toBe('false');
  });
});
