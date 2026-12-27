// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import { useApi } from '@/lib/api';
import { samePerson } from '@/lib/swr-persist';

// D-09 (#1274's known leftover): SWR's `keepPreviousData` kept a mounted screen's last
// answer after the person changed under it. The provider's cache is emptied on the
// switch (lib/swr-persist), but the hook's own kept copy was the previous person's, and
// stayed on screen until the new person's answer landed. Synthetic ids only.

const KEY = '/api/me/summary';
// No network in these tests: the cache is the only source of an answer.
const quiet = { revalidateOnMount: false, revalidateIfStale: false, revalidateOnFocus: false, revalidateOnReconnect: false };

function setup() {
  const map = new Map<string, unknown>();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(SWRConfig, { value: { provider: () => map as never, keepPreviousData: true, dedupingInterval: 0 } }, children);
  const hook = renderHook(() => useApi<{ who: string }>(KEY, quiet), { wrapper });
  return { map, ...hook };
}

const signIn = (athleteId: string, coachEmail?: string) => {
  localStorage.setItem('athlete_id', athleteId);
  if (coachEmail) localStorage.setItem('coach_email', coachEmail); else localStorage.removeItem('coach_email');
};

describe('useApi keepPreviousData is scoped to the person (D-09)', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
  afterEach(() => { cleanup(); localStorage.clear(); });

  it("a switch under a mounted screen drops the previous person's kept answer", () => {
    signIn('ath-a');
    const map = new Map<string, unknown>([[KEY, { data: { who: 'a' } }]]);
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SWRConfig, { value: { provider: () => map as never, keepPreviousData: true, dedupingInterval: 0 } }, children);
    const { result, rerender } = renderHook(() => useApi<{ who: string }>(KEY, quiet), { wrapper });
    expect(result.current.data).toEqual({ who: 'a' });

    signIn('ath-b');
    map.delete(KEY);            // what the provider does on the switch
    rerender();
    expect(result.current.data).toBeUndefined();

    map.set(KEY, { data: { who: 'b' } });   // B's own answer lands
    rerender();
    expect(result.current.data).toEqual({ who: 'b' });

    map.delete(KEY);            // B re-reads: B's answer is kept, as before
    rerender();
    expect(result.current.data).toEqual({ who: 'b' });
  });

  it('the same person keeps the previous answer exactly as before (also with a key filled in)', () => {
    signIn('ath-a');
    const { map, result, rerender } = setup();
    map.set(KEY, { data: { who: 'a' } });
    rerender();
    expect(result.current.data).toEqual({ who: 'a' });

    map.delete(KEY);            // a re-read in flight
    rerender();
    expect(result.current.data).toEqual({ who: 'a' });

    signIn('ath-a', 'coach-a@example.test');   // staff: the feed fills coach_email in later
    rerender();
    expect(result.current.data).toEqual({ who: 'a' });
  });

  it('signing out, or in from signed out, keeps nothing', () => {
    signIn('ath-a');
    const { map, result, rerender } = setup();
    map.set(KEY, { data: { who: 'a' } });
    rerender();
    map.delete(KEY);
    localStorage.removeItem('athlete_id');
    rerender();
    expect(result.current.data).toBeUndefined();
  });
});

describe('samePerson', () => {
  it('is the provider rule: same, or the same with a key filled in', () => {
    expect(samePerson('a1|', 'a1|')).toBe(true);
    expect(samePerson('a1|', 'a1|c@x')).toBe(true);
    expect(samePerson('a1|', 'a2|')).toBe(false);
    expect(samePerson('a1|c@x', 'a1|')).toBe(false);      // losing a key is not the same person (#291)
    expect(samePerson('a1|', 'a1||as:p9')).toBe(false);   // "view as" is another cache
    expect(samePerson('', 'a1|')).toBe(false);
    expect(samePerson('a1|', '')).toBe(false);
    expect(samePerson('', '')).toBe(true);
  });
});
