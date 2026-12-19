// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// loadLeaflet keeps its promise at module level, so every test gets a fresh module.
async function fresh() {
  vi.resetModules();
  return (await import('@/lib/leaflet')).loadLeaflet;
}

const scripts = () => document.head.querySelectorAll('script[data-leaflet]');
const links = () => document.head.querySelectorAll('link[data-leaflet]');

afterEach(() => { vi.restoreAllMocks(); });

beforeEach(() => {
  // happy-dom would otherwise try to fetch the CDN script (and fail) when it is appended.
  // happy-dom fetches (and fails) a script/stylesheet the moment it is attached. Park the URL
  // in data-src so the tag stays in the DOM, as the loader's own lookups expect, but nothing loads.
  const attach = document.head.appendChild.bind(document.head);
  vi.spyOn(document.head, 'appendChild').mockImplementation(((node: any) => {
    for (const a of ['src', 'href']) {
      if (node.hasAttribute?.(a)) { node.setAttribute(`data-${a}`, node.getAttribute(a)); node.removeAttribute(a); }
    }
    return attach(node);
  }) as any);
  document.head.innerHTML = '';
  delete (window as any).L;
});

describe('loadLeaflet', () => {
  it('injects one script and one stylesheet however many callers ask', async () => {
    const loadLeaflet = await fresh();
    const a = loadLeaflet();
    const b = loadLeaflet();
    expect(a).toBe(b);
    expect(scripts()).toHaveLength(1);
    expect(links()).toHaveLength(1);
    const lib = { Map: class {} };
    (window as any).L = lib; // what the UMD file does as it evaluates
    scripts()[0].dispatchEvent(new Event('load'));
    await expect(a).resolves.toBe(lib);
  });

  it('reuses a library that is already fully on the page', async () => {
    const lib = { Map: class {} };
    (window as any).L = lib;
    const loadLeaflet = await fresh();
    await expect(loadLeaflet()).resolves.toBe(lib);
    expect(scripts()).toHaveLength(0);
  });

  it('does not trust a half-built L (no Map yet) and loads the script', async () => {
    (window as any).L = {};
    const loadLeaflet = await fresh();
    void loadLeaflet().catch(() => {});
    expect(scripts()).toHaveLength(1);
  });

  it('attaches to a script tag that is already in flight instead of adding a second', async () => {
    const tag = document.createElement('script');
    tag.setAttribute('data-leaflet', '1');
    document.head.appendChild(tag);
    const loadLeaflet = await fresh();
    const p = loadLeaflet();
    expect(scripts()).toHaveLength(1);
    const lib = { Map: class {} };
    (window as any).L = lib;
    tag.dispatchEvent(new Event('load'));
    await expect(p).resolves.toBe(lib);
  });

  it('lets a later caller retry after a failed load', async () => {
    const loadLeaflet = await fresh();
    const first = loadLeaflet();
    scripts()[0].dispatchEvent(new Event('error'));
    await expect(first).rejects.toThrow(/failed to load/);
    document.head.querySelectorAll('script[data-leaflet]').forEach((s) => s.remove());
    const second = loadLeaflet();
    second.catch(() => {});
    expect(second).not.toBe(first);
    expect(scripts()).toHaveLength(1);
  });
});
