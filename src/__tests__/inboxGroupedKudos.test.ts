import { describe, expect, it } from 'vitest';
import { aggregate, GROUPABLE_KINDS, GROUP_VERB, type RawItem } from '@/lib/notifications/inbox';
import { likeAnnouncement } from '@/lib/feed/notify';

// BACKLOG F-07 (screen 11 HANDOFF §9 Q1): a burst of kudos on one run is one inbox row,
// the way a burst of likes on a post already was.

function item(overrides: Partial<RawItem>): RawItem {
  return {
    id: overrides.id || 'x', kind: 'kudos', title: 't', body: 'b', url: '/feed?item=run-1',
    sentAt: '2026-12-20T08:00:00Z', unread: true, actorName: 'Noa', actorAvatarUrl: null,
    ...overrides,
  };
}

describe('grouped kudos (F-07)', () => {
  it('a run ❤️ is stored as kudos, and kudos is a groupable kind', () => {
    expect(likeAnnouncement('activity').historyKind).toBe('kudos');
    expect(GROUPABLE_KINDS.has('kudos')).toBe(true);
  });

  it('every groupable kind has a plural verb in both languages', () => {
    for (const kind of GROUPABLE_KINDS) {
      expect(GROUP_VERB.he[kind], `he ${kind}`).toBeTruthy();
      expect(GROUP_VERB.en[kind], `en ${kind}`).toBeTruthy();
    }
  });

  it('merges adjacent kudos on the same run into one row, newest first, gender-neutral Hebrew', () => {
    const out = aggregate([item({ id: '1' }), item({ id: '2', actorName: 'Tal' }), item({ id: '3', actorName: 'Dan' })], 'he');
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('1');
    expect(out[0].title).toBe('Noa ו2 אחרים נתנו לך כיף על הריצה 👍');
  });

  it('a merged row carries the id of the one person its title names', () => {
    const out = aggregate([
      item({ id: '1', actorAthleteId: 'noa' }), item({ id: '2', actorName: 'Tal', actorAthleteId: 'tal' }),
    ], 'he');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ actorName: 'Noa', actorAthleteId: 'noa' });
    expect(JSON.stringify(out)).not.toContain('tal');
  });

  it('English wording', () => {
    const out = aggregate([item({ id: '1' }), item({ id: '2' })], 'en');
    expect(out[0].title).toBe('Noa and 1 other gave you kudos on your run 👍');
  });

  it('kudos on two different runs stay two rows', () => {
    expect(aggregate([item({ id: '1' }), item({ id: '2', url: '/feed?item=run-2' })])).toHaveLength(2);
  });

  it('kudos and likes on the same url never merge with each other', () => {
    expect(aggregate([item({ id: '1' }), item({ id: '2', kind: 'like' })])).toHaveLength(2);
  });

  it('a single kudos row passes through unchanged', () => {
    expect(aggregate([item({ id: '1' })])).toEqual([item({ id: '1' })]);
  });

  it('"X finished a run" (kudos_activity) and a coach\'s kudos are not merged here', () => {
    expect(GROUPABLE_KINDS.has('kudos_activity')).toBe(false);
    expect(GROUPABLE_KINDS.has('coach_kudos')).toBe(false);
    const runs = [item({ id: '1', kind: 'kudos_activity' }), item({ id: '2', kind: 'kudos_activity' })];
    expect(aggregate(runs)).toHaveLength(2);
    const coach = [item({ id: '1', kind: 'coach_kudos' }), item({ id: '2', kind: 'coach_kudos' })];
    expect(aggregate(coach)).toHaveLength(2);
  });
});
