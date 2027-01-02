import { afterEach, describe, expect, it, vi } from 'vitest';
import { askGoogle, nearestPlaces, readPlaces } from '@/lib/shelters/google';

const p = (name: string, latitude: number, longitude: number, more = {}) => ({ id: name, displayName: { text: name }, location: { latitude, longitude }, ...more });
const at = { lat: 32.0925, lng: 34.811 };
afterEach(() => vi.unstubAllGlobals());

describe('shelters outside Tel Aviv, from Google', () => {
  it('takes public shelters only', () => {
    const names = readPlaces({ places: [
      p('מקלט 110, רמת גן', 32.0937, 34.8111), p('Bomb shelter', 32.093, 34.811), p('מקלט לחיות', 32.0925, 34.811), p('חניון לזרם', 32.0925, 34.811),
      p('מקלט סגור', 32.0925, 34.811, { businessStatus: 'CLOSED_PERMANENTLY' }), { id: 'x' },
    ] }).map((x) => x.name);
    expect(names).toEqual(['מקלט 110, רמת גן', 'Bomb shelter']);
    for (const bad of [null, {}, { places: 'x' }]) expect(readPlaces(bad)).toEqual([]);
  });
  it("the nearest first, whatever Google's order", () => {
    const near = nearestPlaces(at, readPlaces({ places: [p('מקלט 117', 32.0958, 34.8152), p('מקלט 110', 32.0936513, 34.8111224)] }));
    expect(near.map((n) => [n.shelter.name, n.inTime])).toEqual([['מקלט 110', true], ['מקלט 117', false]]);
    expect(near[0].walkM).toBe(170);
  });
  it('looks close by first, then farther; a refusal is an error and not "none"', async () => {
    const f = vi.fn().mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({ places: [p('מקלט 1', 32.1, 34.82)] }));
    vi.stubGlobal('fetch', f);
    expect(await askGoogle('k', at, 'he')).toHaveLength(1);
    const side = (i: number) => { const r = JSON.parse(f.mock.calls[i][1].body).locationRestriction.rectangle; return r.high.latitude - r.low.latitude; };
    expect(side(1)).toBeGreaterThan(side(0) * 3);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 429 })));
    await expect(askGoogle('k', at, 'he')).rejects.toThrow('429');
  });
});
