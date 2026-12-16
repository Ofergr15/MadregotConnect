import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// `?onb=v2` turns the new install guide on for a phone and remembers it; `?onb=off` forgets it.
// The switch must survive a reload without the query, and a browser that blocks storage
// (private window, blocked site data) must read as "off", never throw into the join page.

vi.mock('@/lib/impersonation', () => ({ useIsSuperUser: () => false }));

function stubBrowser(search: string, store: Map<string, string>, opts: { throws?: boolean } = {}) {
  vi.stubGlobal('window', { location: { search } });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => { if (opts.throws) throw new Error('blocked'); return store.get(k) ?? null; },
    setItem: (k: string, v: string) => { if (opts.throws) throw new Error('blocked'); store.set(k, v); },
    removeItem: (k: string) => { if (opts.throws) throw new Error('blocked'); store.delete(k); },
  });
}

let mod: typeof import('@/lib/install/v2');
beforeEach(async () => { mod = await import('@/lib/install/v2'); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('previewOnboardingV2', () => {
  it('is off with no query and nothing stored', () => {
    stubBrowser('', new Map());
    expect(mod.previewOnboardingV2()).toBe(false);
  });

  it('?onb=v2 turns it on and remembers it for the next visit', () => {
    const store = new Map<string, string>();
    stubBrowser('?onb=v2', store);
    expect(mod.previewOnboardingV2()).toBe(true);
    expect(store.get(mod.ONBOARDING_V2_KEY)).toBe('1');
    stubBrowser('', store);
    expect(mod.previewOnboardingV2()).toBe(true);
  });

  it('?onb=off forgets it', () => {
    const store = new Map([[mod.ONBOARDING_V2_KEY, '1']]);
    stubBrowser('?onb=off', store);
    expect(mod.previewOnboardingV2()).toBe(false);
    expect(store.has(mod.ONBOARDING_V2_KEY)).toBe(false);
  });

  it('ignores any other value of the param', () => {
    const store = new Map<string, string>();
    stubBrowser('?onb=maybe', store);
    expect(mod.previewOnboardingV2()).toBe(false);
    expect(store.size).toBe(0);
  });

  it('reads as off when storage throws', () => {
    stubBrowser('?onb=v2', new Map(), { throws: true });
    expect(mod.previewOnboardingV2()).toBe(false);
  });
});
