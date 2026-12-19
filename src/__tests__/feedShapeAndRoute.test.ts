import { describe, expect, it } from 'vitest';
import { currentShape } from '@/lib/feed/feed-cache';
import { toRoute, type FeedItem } from '@/lib/feed/project';

// The two guards between stored JSON and a feed card. Synthetic data only.

describe('toRoute', () => {
  it('keeps only lat/lng, and reads numbers stored as strings', () => {
    expect(toRoute([{ lat: 32.1, lng: 34.8, ele: 12 }, { lat: '32.2', lng: '34.9' }]))
      .toEqual([{ lat: 32.1, lng: 34.8 }, { lat: 32.2, lng: 34.9 }]);
  });

  it('drops bad points and keeps the rest in order', () => {
    const pts = [{ lat: 1, lng: 2 }, null, { lat: 'x', lng: 2 }, { lat: 3 }, { lat: Infinity, lng: 1 }, { lat: 5, lng: 6 }];
    expect(toRoute(pts)).toEqual([{ lat: 1, lng: 2 }, { lat: 5, lng: 6 }]);
  });

  it('keeps a point on the equator or the prime meridian', () => {
    expect(toRoute([{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }])).toEqual([{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }]);
  });

  it('is null for anything that cannot be drawn as a line', () => {
    for (const v of [null, undefined, 'route', {}, [], [{ lat: 1, lng: 2 }], [{ lat: 1, lng: 2 }, {}]]) {
      expect(toRoute(v)).toBeNull();
    }
  });
});

describe('currentShape', () => {
  const activity: FeedItem['activity'] = {
    id: 'a1', athleteId: 'me', garminActivityId: 1, activityName: 'Run', activityType: 'running',
    startTime: '2026-03-10T06:00:00Z', distance: 10000, duration: 3000, movingDuration: null, averagePace: 300,
    averageHr: null, maxHr: null, calories: null, elevationGain: null, locationName: null,
    perceivedRpe: null, perceivedFeel: null, routePreview: [{ lat: 1, lng: 2 }, { lat: 1, lng: 3 }],
    hasRoute: true, paceBands: [300, 301], planVerdict: null,
  };
  const item = {
    id: 'i1', type: 'activity',
    author: { athleteId: 'me', name: 'Runner', avatarUrl: null, groupName: null, isStaff: false },
    body: null, media: [{ path: 'me/1.jpg', url: 'https://x/1.jpg', w: null, h: 100 }], payload: null,
    occurredAt: '2026-03-10T06:00:00Z', likeCount: 1, commentCount: 1, likedByMe: false,
    likePreview: [{ athleteId: 'mate', name: 'Mate', avatarUrl: null }],
    commentPreview: [{
      id: 'c1', itemId: 'i1', body: 'hi', createdAt: '2026-03-10T07:00:00Z', canDelete: false,
      author: { athleteId: 'mate', name: 'Mate', avatarUrl: null },
    }],
    canDelete: true, activity,
  };
  const withActivity = (over: Record<string, unknown>) => ({ ...item, activity: { ...activity, ...over } });
  const without = (key: string) => Object.fromEntries(Object.entries(item).filter(([k]) => k !== key));

  it('accepts a full item, a post with no run, and an empty page', () => {
    expect(currentShape([item, { ...item, activity: null }])).toBe(true);
    expect(currentShape([])).toBe(true);
  });

  it('ignores fields it does not know', () => {
    expect(currentShape([{ ...item, fromAnotherRelease: 1 }])).toBe(true);
  });

  it('accepts any plan verdict: another release\'s is never shown', () => {
    expect(currentShape([withActivity({ planVerdict: { anything: true } })])).toBe(true);
  });

  it.each(Object.keys(item))('refuses an item saved without %s', (key) => {
    expect(currentShape([without(key)])).toBe(false);
  });

  it.each([
    ['a count that is text', { ...item, likeCount: '1' }],
    ['a list as payload', { ...item, payload: [] }],
    ['an author without isStaff', { ...item, author: { athleteId: 'me', name: 'R', avatarUrl: null, groupName: null } }],
    ['a liker without a name', { ...item, likePreview: [{ athleteId: 'mate', avatarUrl: null }] }],
    ['a comment without an author', { ...item, commentPreview: [{ ...item.commentPreview[0], author: null }] }],
    ['a route point without lng', withActivity({ routePreview: [{ lat: 1 }] })],
    ['a pace band that is null', withActivity({ paceBands: [300, null] })],
    ['a run without a distance', withActivity({ distance: null })],
    ['no item at all', null],
  ])('refuses %s', (_name, bad) => {
    expect(currentShape([bad])).toBe(false);
  });

  it('refuses the page when one item of several is bad', () => {
    expect(currentShape([item, without('author')])).toBe(false);
  });
});
