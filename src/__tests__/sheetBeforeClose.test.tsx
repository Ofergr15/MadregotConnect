// @vitest-environment happy-dom
// The shared sheet's `beforeClose`: Escape and a tap outside ask it first, and "no" leaves the sheet open. Without it the sheet closes as before.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sheet } from '@/components/ui/Sheet';

afterEach(cleanup);
const open = async (beforeClose?: () => boolean) => {
  const onOpenChange = vi.fn();
  render(<Sheet open onOpenChange={onOpenChange} beforeClose={beforeClose} title="T"><textarea id="typed" /></Sheet>);
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeTruthy());
  return onOpenChange;
};
const escape = () => act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }); });

describe('beforeClose', () => {
  it('no: Escape leaves it open, a dragged drawer goes back to its place; yes: it closes', async () => {
    let may = false; const ask = vi.fn(() => may);
    const closed = await open(ask);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    dialog.style.transform = 'translate3d(0, 200px, 0)';
    await escape();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();
    expect(document.querySelector('#typed')).toBeTruthy();
    expect(dialog.style.transform).toBe('translate3d(0, 0, 0)');
    may = true;
    await escape();
    expect(closed).toHaveBeenCalledWith(false);
  });
  it('not given: closes as before', async () => {
    const closed = await open();
    await escape();
    expect(closed).toHaveBeenCalledWith(false);
  });
});
