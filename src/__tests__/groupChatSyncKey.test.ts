import { describe, it, expect } from 'vitest';
import { syncKey } from '@/app/api/group-chat/route';

describe('group chat Stream sync memo key (#632)', () => {
  it('changes when a member is added, so the late joiner is synced', () => {
    expect(syncKey('g1', ['a', 'b'])).not.toBe(syncKey('g1', ['a', 'b', 'c']));
  });
  it('changes when a member is removed, so they leave the channel now', () => {
    expect(syncKey('g1', ['a', 'b', 'c'])).not.toBe(syncKey('g1', ['a', 'c']));
  });
  it('is stable for the same roster in any order', () => {
    expect(syncKey('g1', ['b', 'a'])).toBe(syncKey('g1', ['a', 'b']));
  });
  it('differs per group', () => {
    expect(syncKey('g1', ['a'])).not.toBe(syncKey('g2', ['a']));
  });
});
