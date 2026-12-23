import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const readRoster = vi.fn();
const isFeatureEnabled = vi.fn();
vi.mock('../server', () => ({ readRoster: (...a: unknown[]) => readRoster(...a) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: (...a: unknown[]) => isFeatureEnabled(...a) }));

import { postClubRecordCards } from '../club-record-card-server';
import { CLUB_RECORD_KIND, type BucketLike } from '../club-record-card';

const NOW = new Date('2026-12-04T10:00:00Z');
const entry = (athleteId: string, name: string, seconds: number, date: string | null = '2026-12-01T06:00:00+00:00') => ({
  athleteId, name, seconds, activityId: `act-${athleteId}`, date,
});
const before: BucketLike[] = [{ key: '5k', entries: [entry('a', 'Avi', 1200), entry('b', 'Bat', 1300)] }];
const afterFaster: BucketLike[] = [{ key: '5k', entries: [entry('b', 'Bat', 1150), entry('a', 'Avi', 1200)] }];

function fakeDb(opts: { prior?: unknown[]; insertError?: { message: string } | null } = {}) {
  const inserted: Array<Record<string, unknown>> = [];
  const db = {
    from: vi.fn(() => ({
      select: () => {
        const q: Record<string, unknown> = {};
        q.eq = () => q;
        q.limit = async () => ({ data: opts.prior ?? [] });
        return q;
      },
      insert: async (row: Record<string, unknown>) => {
        inserted.push(row);
        return { error: opts.insertError ?? null };
      },
    })),
  };
  return { db: db as never, inserted };
}

afterEach(() => { vi.useRealTimers(); });
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  readRoster.mockReset();
  isFeatureEnabled.mockReset();
  readRoster.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
  isFeatureEnabled.mockResolvedValue(true);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('postClubRecordCards', () => {
  it('posts nothing on a first snapshot and does not even read the roster', async () => {
    const { db, inserted } = fakeDb();
    expect(await postClubRecordCards(db, null, afterFaster)).toBe(0);
    expect(readRoster).not.toHaveBeenCalled();
    expect(inserted).toEqual([]);
  });

  it('posts one achievement card for a record that fell, with no time in the body', async () => {
    const { db, inserted } = fakeDb();
    expect(await postClubRecordCards(db, before, afterFaster)).toBe(1);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ type: 'achievement', author_athlete_id: 'b' });
    expect((inserted[0].payload as { kind: string }).kind).toBe(CLUB_RECORD_KIND);
    expect(String(inserted[0].body)).toContain('Bat');
    expect(String(inserted[0].body)).not.toContain('1150');
  });

  it.each([
    ['four days old', '2026-11-30T06:00:00+00:00'],
    ['from years ago', '2022-03-04T06:00:00+00:00'],
    ['without a date', null],
    ['with a broken date', 'soon'],
  ])('posts nothing for a record %s', async (_label, date) => {
    const { db, inserted } = fakeDb();
    const after: BucketLike[] = [{ key: '5k', entries: [entry('b', 'Bat', 1150, date), entry('a', 'Avi', 1200)] }];
    expect(await postClubRecordCards(db, before, after)).toBe(0);
    expect(inserted).toEqual([]);
  });

  it('counts the days in Israel: 00:30 there is already the next day', async () => {
    vi.setSystemTime(new Date('2026-12-04T22:30:00Z'));
    const { db } = fakeDb();
    expect(await postClubRecordCards(db, before, afterFaster)).toBe(0);
  });

  it('skips a holder who does not have the records tab', async () => {
    isFeatureEnabled.mockResolvedValue(false);
    const { db, inserted } = fakeDb();
    expect(await postClubRecordCards(db, before, afterFaster)).toBe(0);
    expect(inserted).toEqual([]);
  });

  it('does not post twice when the same record is already on the feed', async () => {
    const { db, inserted } = fakeDb({ prior: [{ id: 'x' }] });
    expect(await postClubRecordCards(db, before, afterFaster)).toBe(0);
    expect(inserted).toEqual([]);
  });

  it('does not count a card whose insert failed', async () => {
    const { db } = fakeDb({ insertError: { message: 'nope' } });
    expect(await postClubRecordCards(db, before, afterFaster)).toBe(0);
  });

  it('never announces a record held by someone hiding pace', async () => {
    readRoster.mockResolvedValue([{ id: 'a' }, { id: 'b', hidesPace: true }]);
    const { db, inserted } = fakeDb();
    expect(await postClubRecordCards(db, before, afterFaster)).toBe(0);
    expect(inserted).toEqual([]);
  });

  it('swallows a failing roster read instead of throwing', async () => {
    readRoster.mockRejectedValue(new Error('db down'));
    const { db } = fakeDb();
    await expect(postClubRecordCards(db, before, afterFaster)).resolves.toBe(0);
  });
});
