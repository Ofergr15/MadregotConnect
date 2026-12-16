import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * phoneAppState decides the computer's "app isn't on your phone yet" strip. The rule is to
 * err towards NOT nagging: existing members, push subscribers and unmigrated DBs read as opened.
 */
type Res = { data: unknown; error: unknown };
const results: Res[] = [];
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => results.shift() ?? { data: null, error: null } }) }) }),
  }),
}));

import { phoneAppState, PHONE_STRIP_SINCE } from '@/lib/onboarding/phone-app';

const NEW = '2026-11-01T00:00:00Z';
const OLD = '2026-09-01T00:00:00Z';
const row = (o: Record<string, unknown>) => ({ data: { phone_app_opened_at: null, first_seen_at: NEW, invite_token: 'tok1', ...o }, error: null });

beforeEach(() => { results.length = 0; });

describe('phoneAppState', () => {
  it('a newcomer who never opened it on a phone is not opened', async () => {
    results.push(row({}));
    const s = await phoneAppState('a1', 0, 'https://x.test');
    expect(s.opened).toBe(false);
    expect(s.link).toContain('https://x.test/join/tok1');
  });

  it('the beacon stamp counts as opened', async () => {
    results.push(row({ phone_app_opened_at: NEW }));
    expect((await phoneAppState('a1', 0, 'https://x.test')).opened).toBe(true);
  });

  it('a push subscription is proof of a phone', async () => {
    results.push(row({}));
    expect((await phoneAppState('a1', 1, 'https://x.test')).opened).toBe(true);
  });

  it('a member first seen before the strip shipped is never nagged', async () => {
    results.push(row({ first_seen_at: OLD }));
    expect((await phoneAppState('a1', 0, 'https://x.test')).opened).toBe(true);
    expect(OLD < PHONE_STRIP_SINCE).toBe(true);
  });

  it('no first_seen_at counts as an existing member', async () => {
    results.push(row({ first_seen_at: null }));
    expect((await phoneAppState('a1', 0, 'https://x.test')).opened).toBe(true);
  });

  it('no invite token means no link', async () => {
    results.push(row({ invite_token: null }));
    expect((await phoneAppState('a1', 0, 'https://x.test')).link).toBeNull();
  });

  it('falls back to the token alone when the new column is missing', async () => {
    results.push({ data: null, error: { message: 'column does not exist' } }, { data: { invite_token: 'tok2' }, error: null });
    const s = await phoneAppState('a1', 0, 'https://x.test');
    expect(s.opened).toBe(true);
    expect(s.link).toContain('/join/tok2');
  });

  it('falls back with no link when the fallback finds nothing', async () => {
    results.push({ data: null, error: { message: 'boom' } }, { data: null, error: null });
    expect(await phoneAppState('a1', 0, 'https://x.test')).toEqual({ opened: true, link: null });
  });
});
