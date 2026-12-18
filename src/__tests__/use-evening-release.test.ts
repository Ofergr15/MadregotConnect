// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

const h = vi.hoisted(() => ({ open: false, superUser: false, useIsSuperUser: vi.fn() }));
vi.mock('@/lib/impersonation', () => ({ useIsSuperUser: h.useIsSuperUser }));
// A getter, so each test can put the compile-time switch in either position.
vi.mock('@/lib/whats-new/evening', () => ({ get EVENING_OPEN() { return h.open; } }));

import { useEveningRelease } from '@/lib/use-evening-release';

beforeEach(() => {
  h.open = false;
  h.superUser = false;
  h.useIsSuperUser.mockReset().mockImplementation(() => h.superUser);
});

afterEach(cleanup);

describe('useEveningRelease', () => {
  it.each([
    { open: false, superUser: false, expected: false },
    { open: false, superUser: true, expected: true },
    { open: true, superUser: false, expected: true },
    { open: true, superUser: true, expected: true },
  ])('switch open=$open, super user=$superUser → $expected', ({ open, superUser, expected }) => {
    h.open = open;
    h.superUser = superUser;
    expect(renderHook(() => useEveningRelease()).result.current).toBe(expected);
  });

  it('before the switch, follows the super-user answer when it arrives late and when it is withdrawn', () => {
    const { result, rerender } = renderHook(() => useEveningRelease());
    expect(result.current).toBe(false);
    h.superUser = true;
    rerender();
    expect(result.current).toBe(true);
    h.superUser = false;
    rerender();
    expect(result.current).toBe(false);
  });

  it('once open, stays on whatever the super-user answer does', () => {
    h.open = true;
    const { result, rerender } = renderHook(() => useEveningRelease());
    for (const superUser of [true, false]) {
      h.superUser = superUser;
      rerender();
      expect(result.current).toBe(true);
    }
  });

  it.each([false, true])('calls the super-user hook on every render (open=%s), so the hook order never changes', (open) => {
    h.open = open;
    const { rerender } = renderHook(() => useEveningRelease());
    const first = h.useIsSuperUser.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    rerender();
    expect(h.useIsSuperUser.mock.calls.length).toBeGreaterThan(first);
  });

  it('is open for a member with the switch as shipped', async () => {
    const shipped = await vi.importActual<typeof import('@/lib/whats-new/evening')>('@/lib/whats-new/evening');
    h.open = shipped.EVENING_OPEN;
    expect(renderHook(() => useEveningRelease()).result.current).toBe(true);
  });
});
