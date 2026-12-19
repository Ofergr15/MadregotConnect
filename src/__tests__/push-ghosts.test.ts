import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ONE_PER_PHONE_FRESH_DAYS,
  SIBLING_SILENT_DAYS,
  duplicateInstalls,
  siblingGhosts,
  type SubDevice,
  type SubHealth,
} from '@/lib/push-ghosts';

// The production incidents are in pushGhosts.test.ts and onePushPerPhone.test.ts;
// this file pins the edges of the same two rules.

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-10T12:00:00Z');
const at = (ms: number) => new Date(ms).toISOString();

describe('siblingGhosts edges', () => {
  const QUIET = NOW - SIBLING_SILENT_DAYS * DAY;
  const OLD = NOW - 60 * DAY;
  const row = (id: string, created: number, last: number | null, athlete = 'a1'): SubHealth => ({
    id,
    athlete_id: athlete,
    created_at: at(created),
    last_success_at: last === null ? null : at(last),
  });
  const live = row('live', OLD, NOW);

  it('returns nothing for no rows', () => {
    expect(siblingGhosts([])).toEqual([]);
  });

  it('never condemns a lone device, however long ago it last confirmed', () => {
    expect(siblingGhosts([row('only', OLD, OLD + DAY)])).toEqual([]);
  });

  it('keeps a sibling that confirmed exactly at the window edge, drops one a millisecond earlier', () => {
    expect(siblingGhosts([live, row('edge', OLD, QUIET)])).toEqual([]);
    expect(siblingGhosts([live, row('past', OLD, QUIET - 1)])).toEqual(['past']);
  });

  it('spares a never-confirmed device created exactly at the window edge, drops one a millisecond older', () => {
    expect(siblingGhosts([live, row('edge', QUIET, null)])).toEqual([]);
    expect(siblingGhosts([live, row('older', QUIET - 1, null)])).toEqual(['older']);
  });

  it('measures silence from the freshest sibling display, not from today', () => {
    const longAgo = Date.parse('2020-01-10T00:00:00Z');
    const rows = [
      row('freshest', longAgo - 30 * DAY, longAgo),
      row('close', longAgo - 30 * DAY, longAgo - DAY),
      row('silent', longAgo - 30 * DAY, longAgo - 10 * DAY),
    ];
    expect(siblingGhosts(rows)).toEqual(['silent']);
  });

  it('finds the ghosts of several athletes in one interleaved batch', () => {
    const rows = [
      row('a-ghost', OLD, null, 'a'),
      row('b-live', OLD, NOW - 20 * DAY, 'b'),
      row('a-live', OLD, NOW, 'a'),
      row('b-ghost', OLD, NOW - 40 * DAY, 'b'),
      row('c-unconfirmed', OLD, null, 'c'),
    ];
    expect(siblingGhosts(rows).sort()).toEqual(['a-ghost', 'b-ghost']);
  });

  it('ignores an unreadable display time as an anchor and treats it as no display', () => {
    const broken: SubHealth = { ...row('broken', OLD, null), last_success_at: 'not a date' };
    expect(siblingGhosts([broken, row('silent', OLD, null)])).toEqual([]);
    expect(siblingGhosts([live, broken])).toEqual(['broken']);
  });

  it('compares instants, not strings, across timezone offsets', () => {
    // 01:00+02:00 is 23:00Z the day before: one hour outside the window.
    const anchor: SubHealth = { ...live, last_success_at: '2026-11-10T00:00:00Z' };
    const offset: SubHealth = { ...row('offset', OLD, null), last_success_at: '2026-11-07T01:00:00+02:00' };
    expect(siblingGhosts([anchor, offset])).toEqual(['offset']);
  });
});

describe('duplicateInstalls edges', () => {
  const FRESH = NOW - ONE_PER_PHONE_FRESH_DAYS * DAY;
  const sub = (id: string, last: number | null, over: Partial<SubDevice> = {}): SubDevice => ({
    id,
    athlete_id: 'a1',
    created_at: at(NOW - 60 * DAY),
    last_success_at: last === null ? null : at(last),
    user_agent: 'Phone/1',
    ...over,
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('skips nothing for no rows or a single install', () => {
    expect(duplicateInstalls([], NOW)).toEqual([]);
    expect(duplicateInstalls([sub('only', NOW)], NOW)).toEqual([]);
  });

  it('keeps only the freshest of several installs, whatever the row order', () => {
    const rows = [sub('old', NOW - 2 * DAY), sub('never', null), sub('freshest', NOW - DAY), sub('older', NOW - 9 * DAY)];
    expect(duplicateInstalls(rows, NOW).sort()).toEqual(['never', 'old', 'older']);
    expect(duplicateInstalls([...rows].reverse(), NOW).sort()).toEqual(['never', 'old', 'older']);
  });

  it('keeps exactly one install when two confirmed at the same instant', () => {
    expect(duplicateInstalls([sub('a', NOW), sub('b', NOW)], NOW)).toHaveLength(1);
  });

  it('trusts a pick that confirmed exactly at the freshness edge, not one a millisecond older', () => {
    expect(duplicateInstalls([sub('pick', FRESH), sub('other', null)], NOW)).toEqual(['other']);
    expect(duplicateInstalls([sub('pick', FRESH - 1), sub('other', null)], NOW)).toEqual([]);
  });

  it('sends to every install when none has ever confirmed', () => {
    expect(duplicateInstalls([sub('a', null), sub('b', null)], NOW)).toEqual([]);
  });

  it('judges each phone on its own', () => {
    const tablet = { user_agent: 'Tablet/1' };
    const teammate = { athlete_id: 'a2' };
    const rows = [
      sub('phone-live', NOW),
      sub('tablet-stale', NOW - 10 * DAY, tablet),
      sub('mate-live', NOW - DAY, teammate),
      sub('phone-dupe', NOW - DAY),
      sub('tablet-never', null, tablet),
      sub('mate-dupe', null, teammate),
    ];
    expect(duplicateInstalls(rows, NOW).sort()).toEqual(['mate-dupe', 'phone-dupe']);
  });

  it('never skips an install with an empty user agent', () => {
    const blank = { user_agent: '' };
    expect(duplicateInstalls([sub('a', NOW, blank), sub('b', null, blank)], NOW)).toEqual([]);
  });

  it('measures freshness from the current time by default', () => {
    vi.useFakeTimers();
    const rows = [sub('pick', NOW), sub('other', null)];
    vi.setSystemTime(NOW + DAY);
    expect(duplicateInstalls(rows)).toEqual(['other']);
    vi.setSystemTime(NOW + (ONE_PER_PHONE_FRESH_DAYS + 1) * DAY);
    expect(duplicateInstalls(rows)).toEqual([]);
  });

  it('leaves the rows it was given untouched', () => {
    const rows = [sub('old', NOW - DAY), sub('new', NOW)];
    const before = structuredClone(rows);
    duplicateInstalls(rows, NOW);
    expect(rows).toEqual(before);
  });
});
