import { afterEach, describe, expect, it, vi } from 'vitest';
import { isProductionDeployment, outboundAllowed, type OutboundChannel } from '@/lib/outbound-policy';

// Edge cases beyond the basic rules in outboundPolicy.test.ts. All addresses are synthetic.

const CHANNELS: OutboundChannel[] = ['email', 'webpush', 'apns', 'staff'];
const ALLOWED = { allowed: true };
const DEFAULT_DENY = { allowed: false, reason: 'outbound:non-production-default-deny' };
const NOT_LISTED = { allowed: false, reason: 'outbound:not-allowlisted' };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('isProductionDeployment', () => {
  it('is true only for the exact VERCEL_ENV value', () => {
    expect(isProductionDeployment({ VERCEL_ENV: 'production' })).toBe(true);
    for (const v of [undefined, '', 'preview', 'development', 'Production', ' production']) {
      expect(isProductionDeployment({ VERCEL_ENV: v })).toBe(false);
    }
  });

  it('is not fooled by NODE_ENV, which is "production" in every built preview', () => {
    expect(isProductionDeployment({ NODE_ENV: 'production', VERCEL: '1', VERCEL_ENV: 'preview' })).toBe(false);
  });

  it('reads process.env when no env is passed', () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    expect(isProductionDeployment()).toBe(true);
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect(isProductionDeployment()).toBe(false);
  });
});

describe('outboundAllowed', () => {
  it.each(CHANNELS)('%s follows the same rules as every other channel', (channel) => {
    const list = { MC_OUTBOUND: 'allowlist', MC_OUTBOUND_ALLOW: 'qa@example.com' };
    expect(outboundAllowed(channel, 'qa@example.com', { VERCEL_ENV: 'production' })).toEqual(ALLOWED);
    expect(outboundAllowed(channel, 'qa@example.com', {})).toEqual(DEFAULT_DENY);
    expect(outboundAllowed(channel, 'qa@example.com', { MC_OUTBOUND: 'all' })).toEqual(ALLOWED);
    expect(outboundAllowed(channel, 'qa@example.com', list)).toEqual(ALLOWED);
    expect(outboundAllowed(channel, 'runner@example.com', list)).toEqual(NOT_LISTED);
  });

  it('production ignores a restrictive allowlist and a missing recipient', () => {
    const env = { VERCEL_ENV: 'production', MC_OUTBOUND: 'allowlist', MC_OUTBOUND_ALLOW: 'qa@example.com' };
    expect(outboundAllowed('email', 'runner@example.com', env)).toEqual(ALLOWED);
    expect(outboundAllowed('webpush', null, env)).toEqual(ALLOWED);
  });

  it('an allowlist without the allowlist mode opens nothing', () => {
    for (const mode of [undefined, '', '   ', 'deny', 'Allowlist']) {
      const env = { MC_OUTBOUND: mode, MC_OUTBOUND_ALLOW: 'qa@example.com' };
      expect(outboundAllowed('email', 'qa@example.com', env)).toEqual(DEFAULT_DENY);
    }
  });

  it('tolerates whitespace around the mode', () => {
    expect(outboundAllowed('email', null, { MC_OUTBOUND: ' all\n' })).toEqual(ALLOWED);
    const env = { MC_OUTBOUND: ' allowlist ', MC_OUTBOUND_ALLOW: 'qa@example.com' };
    expect(outboundAllowed('email', 'qa@example.com', env)).toEqual(ALLOWED);
  });

  it('normalises case and whitespace on both the list and the recipient', () => {
    const env = { MC_OUTBOUND: 'allowlist', MC_OUTBOUND_ALLOW: ' First@Example.com ,\tsecond@example.com\n' };
    expect(outboundAllowed('email', '  FIRST@example.COM ', env)).toEqual(ALLOWED);
    expect(outboundAllowed('email', 'second@example.com', env)).toEqual(ALLOWED);
  });

  it('an empty or missing allowlist denies everyone', () => {
    for (const list of [undefined, '', ' , ,, ']) {
      const env = { MC_OUTBOUND: 'allowlist', MC_OUTBOUND_ALLOW: list };
      expect(outboundAllowed('email', 'qa@example.com', env)).toEqual(NOT_LISTED);
    }
  });

  it('a blank recipient never matches a blank entry in the list', () => {
    const env = { MC_OUTBOUND: 'allowlist', MC_OUTBOUND_ALLOW: 'qa@example.com,, ,' };
    for (const recipient of [null, '', '   ']) {
      expect(outboundAllowed('email', recipient, env)).toEqual(NOT_LISTED);
    }
  });

  it('matches whole addresses only: no substring, plus-tag, domain or wildcard', () => {
    const env = { MC_OUTBOUND: 'allowlist', MC_OUTBOUND_ALLOW: 'qa@example.com,@example.org,*' };
    for (const recipient of [
      'a@example.com',
      'xqa@example.com',
      'qa@example.com.test',
      'qa+1@example.com',
      'anyone@example.org',
      'qa@example.com,runner@example.com',
    ]) {
      expect(outboundAllowed('email', recipient, env)).toEqual(NOT_LISTED);
    }
  });

  it('reads process.env when no env is passed', () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('MC_OUTBOUND', 'allowlist');
    vi.stubEnv('MC_OUTBOUND_ALLOW', 'qa@example.com');
    expect(outboundAllowed('email', 'qa@example.com')).toEqual(ALLOWED);
    expect(outboundAllowed('email', 'runner@example.com')).toEqual(NOT_LISTED);
  });
});
