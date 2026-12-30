import { describe, it, expect } from 'vitest';
import { parseAppOauth1 } from '@/lib/data-sources/native';

describe('parseAppOauth1', () => {
  const base = { oauth_token: 'abc', oauth_token_secret: 'def' };
  it('the empty probe body is refused', () => expect(parseAppOauth1({})).toBeNull());
  it('accepts the URL-decoded mfa stamp with its one space', () => {
    expect(parseAppOauth1({ ...base, mfa_expiration_timestamp: '2026-12-30 19:12:00.000' })?.mfa_expiration_timestamp).toBe('2026-12-30 19:12:00.000');
  });
  it('a space anywhere else is still refused', () => {
    expect(parseAppOauth1({ ...base, mfa_token: 'a b' })).toBeNull();
    expect(parseAppOauth1({ ...base, mfa_expiration_timestamp: '2026-12-30 19:12:00 x' })).toBeNull();
  });
});
