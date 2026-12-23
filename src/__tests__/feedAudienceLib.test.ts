import { describe, expect, it } from 'vitest';
import {
  audienceGroupOf, itemHiddenByAudience, packAudienceColumns, packFeedAudienceOn, type AudienceViewer,
} from '@/lib/feed/audience';

// The pack-only post helpers on their own (the routes are in feedPackAudience.test.ts). Synthetic data only.

type Result = { data: unknown; error: unknown };

/** A db whose one query resolves to `result`; a function result is called, so it can throw. */
const fakeDb = (result: Result | (() => never)) => {
  const answer = async () => (typeof result === 'function' ? result() : result);
  const q = { select: () => q, eq: () => q, in: answer, maybeSingle: answer };
  return { from: () => q } as never;
};
const boom = () => { throw new Error('network'); };

const viewer = (over: Partial<AudienceViewer> = {}): AudienceViewer => ({
  athleteId: 'me', groupId: 'pack-1', isStaff: false, ...over,
});

describe('audienceGroupOf', () => {
  it('reads the pack id from the payload', () => {
    expect(audienceGroupOf({ audienceGroupId: 'pack-1' })).toBe('pack-1');
  });

  it('is null — a club-wide row — for no payload, no key, an empty id or a non-string', () => {
    for (const p of [null, undefined, {}, { audienceGroupId: '' }, { audienceGroupId: 7 }, { audienceGroupId: null }]) {
      expect(audienceGroupOf(p)).toBeNull();
    }
  });
});

describe('packAudienceColumns', () => {
  it('writes the group and the group visibility together', () => {
    expect(packAudienceColumns('pack-1')).toEqual({ group_id: 'pack-1', visibility: 'group' });
  });
});

describe('itemHiddenByAudience', () => {
  const packPost = { data: { payload: { audienceGroupId: 'pack-2' }, author_athlete_id: 'author' }, error: null };

  it('hides another pack\'s post from a member, and from a member with no pack', async () => {
    expect(await itemHiddenByAudience(fakeDb(packPost), 'i', viewer())).toBe(true);
    expect(await itemHiddenByAudience(fakeDb(packPost), 'i', viewer({ groupId: null }))).toBe(true);
  });

  it('shows it to its pack, staff, a super user and its author', async () => {
    for (const v of [{ groupId: 'pack-2' }, { isStaff: true }, { isSuperUser: true }, { athleteId: 'author' }]) {
      expect(await itemHiddenByAudience(fakeDb(packPost), 'i', viewer(v))).toBe(false);
    }
  });

  it('never hides a club-wide item, and leaves a missing one to the route', async () => {
    const clubWide = { data: { payload: null, author_athlete_id: null }, error: null };
    expect(await itemHiddenByAudience(fakeDb(clubWide), 'i', viewer())).toBe(false);
    expect(await itemHiddenByAudience(fakeDb({ data: null, error: null }), 'i', viewer())).toBe(false);
  });

  it('fails closed when the read errors or throws', async () => {
    expect(await itemHiddenByAudience(fakeDb({ data: null, error: { message: 'x' } }), 'i', viewer())).toBe(true);
    expect(await itemHiddenByAudience(fakeDb(boom), 'i', viewer())).toBe(true);
  });
});

describe('packFeedAudienceOn', () => {
  const row = (over = {}) => ({ feature: 'pack_feed_audience', scope_type: 'club', scope_id: '*', enabled: true, ...over });

  it('follows the club row', async () => {
    expect(await packFeedAudienceOn(fakeDb({ data: [row()], error: null }))).toBe(true);
    expect(await packFeedAudienceOn(fakeDb({ data: [row({ enabled: false })], error: null }))).toBe(false);
  });

  it('is on with no row (default since 23.12); a row of another scope does not switch it off', async () => {
    expect(await packFeedAudienceOn(fakeDb({ data: [], error: null }))).toBe(true);
    expect(await packFeedAudienceOn(fakeDb({ data: [row({ scope_type: 'athlete', scope_id: 'me', enabled: false })], error: null }))).toBe(true);
  });

  it('is off when the read fails', async () => {
    expect(await packFeedAudienceOn(fakeDb({ data: null, error: { message: 'x' } }))).toBe(false);
    expect(await packFeedAudienceOn(fakeDb(boom))).toBe(false);
  });
});
