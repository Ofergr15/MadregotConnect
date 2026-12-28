import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXEMPT_KINDS, GROUP_KINDS, OWNER_ASKED, isGroupSend } from '@/lib/notifications/send-approval-kinds';
import { PUSH_KIND_NAMES } from '@/lib/notifications/kind-names';

/** Item 142: every kind the code sends (kind-names.ts has them all, pushKindNames.test.ts) is on exactly one list. */
describe('group send or exempt', () => {
  it('a new kind has to be put on a list, and only on one', () => {
    const all = [...GROUP_KINDS, ...EXEMPT_KINDS, ...Object.keys(OWNER_ASKED).filter((k) => !k.startsWith('one_person:'))];
    expect(new Set(all).size).toBe(all.length);
    expect([...all].filter((k) => k !== 'achievements').sort()).toEqual(Object.keys(PUSH_KIND_NAMES).filter((k) => k !== 'achievements').sort());
  });
  it('what is on no list is held, and so is a push with no kind', () => {
    expect(isGroupSend('brand_new_kind')).toBe(true);
    expect(isGroupSend(undefined, null)).toBe(true);
    expect(isGroupSend('news')).toBe(true);
    expect(isGroupSend(undefined, 'like', 'teammates')).toBe(false);
  });
  it('the one list of the owner: each answer is one word', () => {
    expect(OWNER_ASKED).toEqual({ race_live: 'held', feed_post: 'held', post_workout_prompt: 'exempt', 'one_person:own_week': 'held', 'one_person:read_nudge': 'held' });
    expect(isGroupSend('race_live')).toBe(true);
    expect(isGroupSend('post_workout_prompt')).toBe(false);
  });
  it('the phones and the push service are reached from lib/push.ts alone', () => {
    const push = readFileSync('src/lib/push.ts', 'utf8');
    expect(push.match(/webpush\.sendNotification\(/g)).toHaveLength(1);
    expect(push.match(/\bsendApns\(/g)).toHaveLength(1);
  });
});
