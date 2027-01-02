import { describe, expect, it } from 'vitest';
import snapshot from '@/lib/shelters/snapshot.json';
import yarkon from '@/lib/shelters/yarkon.json';
import { MIN_SHELTERS, opensOf, parseLayer, type Shelter } from '@/lib/shelters/city';
import { crossesRiver, googleMapsUrl, headingTo, nearest, wayMetres, type River } from '@/lib/shelters/nearest';

const shelters = snapshot.shelters as Shelter[];
const river = yarkon as River;
const s = (id: string, lat: number, lng: number, opens: Shelter['opens'] = 'auto'): Shelter => ({ id, name: id, kind: 'מקלט', address: '', lat, lng, opens, hint: '' });
const dry: River = { banks: [], bridges: [] };

describe('which shelter is nearest', () => {
  it('the promenade: the shelters a person there would run to', () => {
    const at = (lat: number, lng: number) => nearest({ lat, lng }, shelters, river)[0];
    expect(at(32.0895, 34.7705)).toMatchObject({ shelter: { name: 'מלון הילטון' }, inTime: true });
    expect(at(32.083, 34.768)).toMatchObject({ shelter: { name: 'מקלט 421' }, heading: 'e', inTime: true });
  });
  it('the port: its basin is not the river, so no bridge is counted', () => {
    const near = nearest({ lat: 32.0975, lng: 34.7725 }, shelters, river, 2);
    expect(near.every((n) => n.walkM < 500)).toBe(true);
  });
  it('the far bank of the Yarkon is as far as the bridge makes it', () => {
    const north = { lat: 32.099, lng: 34.7895 }, south = { lat: 32.09633, lng: 34.793 };
    expect(crossesRiver(north, south, river)).toBe(true);
    expect(wayMetres(north, south, river)).toBeGreaterThan(wayMetres(north, south, dry) * 1.2);
    expect(crossesRiver({ lat: 32.083, lng: 34.768 }, { lat: 32.08, lng: 34.775 }, river)).toBe(false);
  });
  it('a place the city does not list as open comes first only when it is much nearer', () => {
    const at = { lat: 32.08, lng: 34.78 };
    expect(nearest(at, [s('u', 32.0809, 34.78, 'unknown'), s('a', 32.0818, 34.78)], dry)[0].shelter.id).toBe('a');
    expect(nearest(at, [s('u', 32.0809, 34.78, 'unknown'), s('a', 32.09, 34.78)], dry)[0].shelter.id).toBe('u');
  });
  it('far from every shelter in the list: nothing, never a shelter in another town', () => {
    expect(nearest({ lat: 31.25, lng: 34.79 }, shelters, river)).toEqual([]);
    // Anne Frank street in Ramat Gan, Givatayim, Holon: near our shelters, but not in the city whose list this is.
    for (const [lat, lng] of [[32.0925, 34.811], [32.072, 34.811], [32.018, 34.779]]) expect(nearest({ lat, lng }, shelters, river)).toEqual([]);
  });
  it('a shelter that cannot be reached in time says so', () => {
    expect(nearest({ lat: 32.101, lng: 34.818 }, shelters, river)[0].inTime).toBe(false);
  });
  it('directions, and a link with the shelter in it and never the person', () => {
    expect(headingTo({ lat: 32, lng: 34 }, { lat: 33, lng: 34 })).toBe('n');
    expect(headingTo({ lat: 32, lng: 34 }, { lat: 32, lng: 33 })).toBe('w');
    const url = new URL(googleMapsUrl({ lat: 32.1, lng: 34.8 }));
    expect(Object.fromEntries(url.searchParams)).toEqual({ api: '1', destination: '32.1,34.8', travelmode: 'walking', dir_action: 'navigate' });
  });
});

describe("the city's list", () => {
  const row = (a: object, x = 34.78, y = 32.08) => ({ attributes: { UniqueId: '1', t_sug: 'מקלט ציבורי', shem: '421', Full_Address: 'רחוב 1', pail: 'כשיר לשימוש', is_open: 'כן', opening_times: 'נפתח אוטומטית בעת אזעקה', ...a }, geometry: { x, y } });
  it('keeps what is fit and open, in the shape the phone reads', () => {
    expect(parseLayer({ features: [row({})] })).toEqual([{ id: '1', name: 'מקלט 421', kind: 'מקלט ציבורי', address: 'רחוב 1', lat: 32.08, lng: 34.78, opens: 'auto', hint: '' }]);
  });
  it('leaves out what may be shut, unfit or badly placed', () => {
    const bad = [{ pail: 'לא כשיר' }, { is_open: 'לא' }, { opening_times: 'פתיחה ידנית' }, { opening_times: 'א-ה 7:00-19:00' }, { hearot: 'למנויים בלבד' }];
    expect(parseLayer({ features: [...bad.map((b) => row(b)), row({}, 0, 0)] })).toEqual([]);
    expect(parseLayer({ error: {} })).toEqual([]);
  });
  it('no hours written is "not known", except a concrete box with no door', () => {
    expect([opensOf('', 'מקלט', ''), opensOf('', 'מיגונית', '')]).toEqual(['unknown', 'always']);
  });
  it('inside a school, a kindergarten or a community building: only once the city writes when it opens', () => {
    for (const kind of ['מקלט פנימי בשטח בית ספר', 'מתקן מיגון גני ילדים', 'מתקן מיגון קהילה', 'מתקן מיגון רווחה']) {
      expect(opensOf('', kind, ''), kind).toBeNull();
      expect(opensOf('פתיחה אוטומטית בשעת חירום', kind, ''), kind).toBe('auto');
    }
    expect(opensOf('', 'מקלט ציבורי במוסדות חינוך', '')).toBe('unknown');
  });
  it('the saved copy is whole and carries no phone number', () => {
    expect(shelters.length).toBeGreaterThan(MIN_SHELTERS);
    for (const x of shelters) expect(x.hint + x.name + x.address, x.id).not.toMatch(/0\d{1,2}[-\s]?\d{3}[-\s]?\d{4}/);
    for (const x of shelters) if (x.opens !== 'auto') expect(x.hint).toBe('');
  });
});
