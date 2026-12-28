import { readFileSync } from 'fs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** No analytics on the health declaration: a tap there is a health answer. */
const init = vi.fn();
vi.mock('posthog-js', () => ({ default: { init } }));
vi.mock('@/lib/view-as-person', () => ({ isViewingPerson: () => false }));
const go = (path: string) => vi.stubGlobal('window', { location: { pathname: path } });
const PAGES = ['/health-declaration', '/health-declaration/staff'];
type BeforeSend = (e: object) => object | null;

beforeEach(() => {
  vi.resetModules();
  init.mockClear();
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'tok');
});

afterAll(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe.each(PAGES)('%s', (page) => {
  it('opened first: nothing is loaded; the next page loads it', async () => {
    const { loadPostHog } = await import('@/lib/analytics/posthog');
    go(page);
    expect(await loadPostHog()).toBeNull();
    expect(init).not.toHaveBeenCalled();
    go('/dashboard');
    expect(await loadPostHog()).not.toBeNull();
  });
  it('reached from a page where it runs: no event leaves, and after it they do again', async () => {
    const { loadPostHog, withPostHog } = await import('@/lib/analytics/posthog');
    go('/dashboard');
    await loadPostHog();
    const send = (init.mock.calls[0][1] as { before_send: BeforeSend }).before_send;
    const tap = { event: '$autocapture' };
    expect(send(tap)).toBe(tap);
    go(page);
    expect(send(tap)).toBeNull();
    expect(await loadPostHog()).toBeNull();
    const fn = vi.fn();
    withPostHog(fn);
    await new Promise((r) => setTimeout(r, 0));
    expect(fn).not.toHaveBeenCalled();
    go('/dashboard');
    expect(send(tap)).toBe(tap);
  });
  it('is marked for the SDK itself, every state of it', () => {
    const src = readFileSync(`src/app${page}/page.tsx`, 'utf8');
    expect(src.match(/<main /g)).toHaveLength(1);
    expect(src).toMatch(/return \(\n\s*<main className="ph-no-capture /);
  });
});

it('another page with a like name is not one of them', async () => {
  const { loadPostHog } = await import('@/lib/analytics/posthog');
  go('/health-declarations-help');
  expect(await loadPostHog()).not.toBeNull();
});
