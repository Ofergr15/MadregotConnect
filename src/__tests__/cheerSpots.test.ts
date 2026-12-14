import { describe, expect, it } from 'vitest';
import { cheerSpots, MAX_SPOTS, withCleanCheerSpots } from '@/lib/events/cheer-spots';
import { normaliseBlocks } from '@/lib/events/lifecycle';

describe('cheer spots (route block config.cheerSpots)', () => {
  it('keeps valid spots, sorted by km, in the shape native reads', () => {
    const s = cheerSpots({ cheerSpots: [
      { km: 35, title: ' לפני הקיר ', lat: 39.47, lng: -0.39 },
      { km: '21.1', title: 'בחצי', note: 'ליד הגשר' },
    ] });
    expect(s).toEqual([
      { km: 21.1, title: 'בחצי', lat: null, lng: null, note: 'ליד הגשר' },
      { km: 35, title: 'לפני הקיר', lat: 39.47, lng: -0.39, note: null },
    ]);
    // contract: every spot has exactly these keys and types
    for (const x of s) {
      expect(Object.keys(x).sort()).toEqual(['km', 'lat', 'lng', 'note', 'title']);
      expect(typeof x.km).toBe('number');
      expect(typeof x.title).toBe('string');
    }
  });

  it('drops what is not a spot', () => {
    expect(cheerSpots({ cheerSpots: [{ km: -1, title: 'x' }, { km: 50, title: 'x' }, { km: 5 }, { km: 5, title: '  ' }, null, 'x'] })).toEqual([]);
    expect(cheerSpots({ cheerSpots: 'nope' })).toEqual([]);
    expect(cheerSpots(null)).toEqual([]);
    expect(cheerSpots({})).toEqual([]);
  });

  it('drops a half or a zero coordinate but keeps the spot', () => {
    const [a, b] = cheerSpots({ cheerSpots: [{ km: 1, title: 'a', lat: 39 }, { km: 2, title: 'b', lat: 0, lng: 0 }] });
    expect([a.lat, a.lng, b.lat, b.lng]).toEqual([null, null, null, null]);
  });

  it('caps the list and the text', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ km: i, title: 'x'.repeat(200) }));
    const s = cheerSpots({ cheerSpots: many });
    expect(s).toHaveLength(MAX_SPOTS);
    expect(s[0].title).toHaveLength(80);
  });

  it('cleans only route blocks, and only when the key is there', () => {
    expect(withCleanCheerSpots({ a: 1 })).toEqual({ a: 1 });
    const blocks = normaliseBlocks([
      { kind: 'route', config: { gpx: 'g', cheerSpots: [{ km: 5, title: 't' }, { km: 99, title: 'bad' }] } },
      { kind: 'free_text', config: { cheerSpots: 'untouched' } },
    ])!;
    expect(blocks[0].config).toEqual({ gpx: 'g', cheerSpots: [{ km: 5, title: 't', lat: null, lng: null, note: null }] });
    expect(blocks[1].config).toEqual({ cheerSpots: 'untouched' });
  });
});
