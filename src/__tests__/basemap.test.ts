import { describe, it, expect } from 'vitest';
import {
  BASEMAP_HOSTNAME,
  BASEMAP_URL_TEMPLATE,
  BASEMAP_URL_TEMPLATE_DEEP,
  BASEMAP_URL_TEMPLATE_DARK,
  BASEMAP_QUIET_MAX_ZOOM,
  BASEMAP_MAX_ZOOM,
  BASEMAP_MAX_ZOOM_DARK,
  BASEMAP_ATTRIBUTION,
  fillTileTemplate,
} from '@/lib/basemap';

const TEMPLATES = {
  quiet: BASEMAP_URL_TEMPLATE,
  deep: BASEMAP_URL_TEMPLATE_DEEP,
  dark: BASEMAP_URL_TEMPLATE_DARK,
};

describe('basemap templates', () => {
  it.each(Object.entries(TEMPLATES))('%s template is https on the bypassed host', (_name, tpl) => {
    const url = new URL(fillTileTemplate(tpl, 1, 0, 0));
    expect(url.protocol).toBe('https:');
    // The service worker bypasses tiles by this hostname — they must agree.
    expect(url.hostname).toBe(BASEMAP_HOSTNAME);
  });

  it.each(Object.entries(TEMPLATES))('%s template orders the path {z}/{y}/{x} (Esri, row first)', (_name, tpl) => {
    expect(tpl.endsWith('/tile/{z}/{y}/{x}')).toBe(true);
    expect(tpl.match(/\{[zyx]\}/g)).toEqual(['{z}', '{y}', '{x}']);
  });

  it('names the right Esri plate for each template', () => {
    expect(BASEMAP_URL_TEMPLATE).toContain('/Canvas/World_Light_Gray_Base/MapServer/');
    expect(BASEMAP_URL_TEMPLATE_DEEP).toContain('/World_Street_Map/MapServer/');
    expect(BASEMAP_URL_TEMPLATE_DARK).toContain('/Canvas/World_Dark_Gray_Base/MapServer/');
  });

  it('never points back at the keyed CARTO host', () => {
    for (const tpl of Object.values(TEMPLATES)) expect(tpl).not.toContain('cartocdn');
  });
});

describe('basemap zoom limits', () => {
  it('hands the canvas plate over to the street plate after z16', () => {
    expect(BASEMAP_QUIET_MAX_ZOOM).toBe(16);
    expect(BASEMAP_MAX_ZOOM).toBe(19);
    expect(BASEMAP_QUIET_MAX_ZOOM).toBeLessThan(BASEMAP_MAX_ZOOM);
  });

  it('keeps the dark plate capped at its own, shallower cache', () => {
    expect(BASEMAP_MAX_ZOOM_DARK).toBe(16);
    expect(BASEMAP_MAX_ZOOM_DARK).toBeLessThan(BASEMAP_MAX_ZOOM);
  });
});

describe('BASEMAP_ATTRIBUTION', () => {
  it('credits Esri and its data suppliers', () => {
    for (const credit of ['Esri', 'HERE', 'Garmin', 'OpenStreetMap']) {
      expect(BASEMAP_ATTRIBUTION).toContain(credit);
    }
  });
});

describe('fillTileTemplate', () => {
  it('writes y before x in the Esri path', () => {
    // Built from the template rather than spelled out: routeTiles.test.ts forbids
    // naming the provider's tile path anywhere but lib/basemap.ts.
    const prefix = BASEMAP_URL_TEMPLATE.slice(0, -'{z}/{y}/{x}'.length);
    expect(fillTileTemplate(BASEMAP_URL_TEMPLATE, 15, 19555, 13306)).toBe(`${prefix}15/13306/19555`);
  });

  it('does not swap x and y when they differ', () => {
    const url = fillTileTemplate(BASEMAP_URL_TEMPLATE_DEEP, 3, 1, 7);
    expect(url.endsWith('/tile/3/7/1')).toBe(true);
  });

  it('handles zoom 0 and the origin tile', () => {
    expect(fillTileTemplate(BASEMAP_URL_TEMPLATE_DARK, 0, 0, 0).endsWith('/tile/0/0/0')).toBe(true);
  });

  it('handles the deepest supported zoom', () => {
    const max = 2 ** BASEMAP_MAX_ZOOM - 1;
    expect(fillTileTemplate(BASEMAP_URL_TEMPLATE_DEEP, BASEMAP_MAX_ZOOM, max, max)).toMatch(
      new RegExp(`/tile/19/${max}/${max}$`),
    );
  });

  it('leaves no placeholder behind', () => {
    for (const tpl of Object.values(TEMPLATES)) {
      expect(fillTileTemplate(tpl, 12, 2445, 1663)).not.toMatch(/[{}]/);
    }
  });

  it('works on any template, in whatever order it names the placeholders', () => {
    expect(fillTileTemplate('t/{x}-{y}@{z}', 5, 10, 20)).toBe('t/10-20@5');
  });

  it('returns a template without placeholders unchanged', () => {
    expect(fillTileTemplate('https://example.test/static.png', 1, 2, 3)).toBe(
      'https://example.test/static.png',
    );
  });

  it('stringifies the numbers as given', () => {
    expect(fillTileTemplate('{z}/{y}/{x}', 2, -1, 1.5)).toBe('2/1.5/-1');
  });
});
