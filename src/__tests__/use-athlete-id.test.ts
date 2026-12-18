// @vitest-environment happy-dom
/**
 * The hook half of lib/use-athlete-id.ts, in a DOM. useAthleteId.test.ts covers `readAthleteId`
 * in plain node. The point of the hook is that the id is known on render #1 (so the SWR key is
 * real and the warm cache can answer) and then stays put for the life of the component.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { readAthleteId, useAthleteId } from '@/lib/use-athlete-id';

const ID = '11111111-1111-1111-1111-111111111111';
const OTHER_ID = '22222222-2222-2222-2222-222222222222';

/** Renders the hook and records what every render pass returned, the first one included. */
function renderRecorded() {
  const seen: string[] = [];
  const view = renderHook(() => {
    const id = useAthleteId();
    seen.push(id);
    return id;
  });
  return { ...view, seen };
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('readAthleteId', () => {
  it('reads the live value on every call', () => {
    expect(readAthleteId()).toBe('');
    localStorage.setItem('athlete_id', ID);
    expect(readAthleteId()).toBe(ID);
    localStorage.removeItem('athlete_id');
    expect(readAthleteId()).toBe('');
  });

  it('reads only the athlete_id key', () => {
    localStorage.setItem('coach_email', 'coach@example.com');
    expect(readAthleteId()).toBe('');
  });

  it('answers "" for a stored empty string', () => {
    localStorage.setItem('athlete_id', '');
    expect(readAthleteId()).toBe('');
  });
});

describe('useAthleteId', () => {
  it('knows the id on the first render, with no second render to get there', () => {
    localStorage.setItem('athlete_id', ID);
    expect(renderRecorded().seen).toEqual([ID]);
  });

  it('returns "" (not null) when there is no athlete row', () => {
    expect(renderRecorded().seen).toEqual(['']);
  });

  it('keeps its value across re-renders, and a new mount reads the new one', () => {
    localStorage.setItem('athlete_id', ID);
    const first = renderRecorded();
    localStorage.setItem('athlete_id', OTHER_ID);
    first.rerender();
    expect(first.seen).toEqual([ID, ID]);

    expect(renderRecorded().seen).toEqual([OTHER_ID]);
  });

  it('reads storage once per mount, not once per render', () => {
    const getItem = vi.fn(() => ID);
    vi.stubGlobal('localStorage', { getItem });
    const { rerender, result } = renderRecorded();
    rerender();
    rerender();
    expect(result.current).toBe(ID);
    expect(getItem).toHaveBeenCalledTimes(1);
    expect(getItem).toHaveBeenCalledWith('athlete_id');
  });

  it('renders "" instead of crashing the screen when storage is denied', () => {
    vi.stubGlobal('localStorage', {
      getItem() { throw new Error('SecurityError'); },
    });
    expect(renderRecorded().seen).toEqual(['']);
  });
});
