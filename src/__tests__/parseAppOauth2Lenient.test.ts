import { describe, expect, it } from 'vitest';
import { parseAppOauth2 } from '@/lib/data-sources/native';

const jwt = 'a'.repeat(1200) + '.b'.repeat(10);
const base = { access_token: jwt, refresh_token: jwt, expires_in: 102_000, refresh_token_expires_in: 2_592_000 };

describe('parseAppOauth2 against Garmin\'s real answer shape', () => {
  it('accepts a long scope list (Garmin sends ~25 scopes, well past 512 chars)', () => {
    const scope = Array.from({ length: 40 }, (_, i) => `CONNECT_SCOPE_NUMBER_${i}_READ`).join(' ');
    expect(scope.length).toBeGreaterThan(512);
    expect(parseAppOauth2({ ...base, token_type: 'Bearer', scope, jti: 'abc-123' })?.scope).toBe(scope);
  });
  it('drops an optional field of an odd shape instead of refusing the connect', () => {
    const out = parseAppOauth2({ ...base, token_type: 'Bearer', scope: 'x\u0000y', jti: '!!' });
    expect(out).not.toBeNull();
    expect(out).not.toHaveProperty('scope');
    expect(out).not.toHaveProperty('jti');
  });
  it('accepts fractional expiry seconds, still refuses a missing token or non-positive expiry', () => {
    expect(parseAppOauth2({ ...base, expires_in: 102_000.5 })).not.toBeNull();
    expect(parseAppOauth2({ ...base, access_token: undefined })).toBeNull();
    expect(parseAppOauth2({ ...base, expires_in: 0 })).toBeNull();
  });
});
