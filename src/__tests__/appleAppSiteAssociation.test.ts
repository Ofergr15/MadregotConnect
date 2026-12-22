import { describe, expect, it } from 'vitest';
import { GET } from '@/app/.well-known/apple-app-site-association/route';
import { config } from '@/proxy';

describe('apple-app-site-association', () => {
  it('is 200 JSON with the app id and only the invite + run paths', async () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    const body = JSON.parse(await res.text());
    expect(Object.keys(body)).toEqual(['applinks']);
    const [d] = body.applinks.details;
    expect(body.applinks.details).toHaveLength(1);
    expect(d.appIDs).toEqual(['V7D6R3AB64.app.madregot.ios']);
    expect(d.components.map((c: any) => c['/'])).toEqual([
      '/join/*', '/academy-register*', '/feed', '/feed', '/dashboard/activities/?*', '/open',
    ]);
  });

  it('opens /feed only with an item or activity id, never the bare feed', async () => {
    const body = JSON.parse(await GET().text());
    const feed = body.applinks.details[0].components.filter((c: any) => c['/'] === '/feed');
    expect(feed.map((c: any) => c['?'])).toEqual([{ item: '?*' }, { activity: '?*' }]);
    // Every component is a plain path pattern: no exclusions, no catch-all.
    for (const c of body.applinks.details[0].components) {
      expect(c['/']).not.toBe('*');
      expect(c['/']).not.toBe('/*');
      expect(c.exclude).toBeUndefined();
    }
  });

  it('opens the staff-mail door /open only with its ?to= target', async () => {
    const body = JSON.parse(await GET().text());
    const open = body.applinks.details[0].components.filter((c: any) => c['/'] === '/open');
    expect(open).toHaveLength(1);
    expect(open[0]['?']).toEqual({ to: '?*' });
  });

  it('is served without a redirect and cached for an hour', () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('public, max-age=3600');
  });

  it('the proxy matcher does not intercept /.well-known', () => {
    const [pagePattern] = config.matcher;
    const re = new RegExp(`^${pagePattern.replace('/((', '/(?:(').replace(').*)', ').*)')}$`);
    expect(re.test('/.well-known/apple-app-site-association')).toBe(false);
    expect(re.test('/join/abc')).toBe(true); // sanity: the matcher does match pages
  });
});
