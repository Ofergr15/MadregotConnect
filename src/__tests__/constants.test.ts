import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ADMIN_GRANTER_EMAIL,
  APPROVER_EMAILS,
  PROTECTED_EMAILS,
  STAFF_ROLES,
  SUPER_USER_EMAIL,
  canApprove,
  canGrantAdmin,
  isProtectedEmail,
  isStaffRole,
  isSuperUser,
} from '@/lib/constants';

/** Shout + pad an address the way a form field or a provider might hand it over. */
const messy = (email: string) => `  ${email.toUpperCase()}\t`;

const EMPTY = [null, undefined, ''] as const;

describe('isProtectedEmail', () => {
  it('protects every listed account', () => {
    for (const email of PROTECTED_EMAILS) expect(isProtectedEmail(email)).toBe(true);
  });

  it('ignores case and surrounding whitespace', () => {
    for (const email of PROTECTED_EMAILS) {
      expect(isProtectedEmail(email.toUpperCase())).toBe(true);
      expect(isProtectedEmail(messy(email))).toBe(true);
    }
  });

  it('does not protect anyone else', () => {
    expect(isProtectedEmail('runner@example.test')).toBe(false);
    expect(isProtectedEmail(`x${PROTECTED_EMAILS[0]}`)).toBe(false);
  });

  it.each(EMPTY)('is false for %j', (v) => {
    expect(isProtectedEmail(v)).toBe(false);
  });
});

describe('isStaffRole', () => {
  it('is true for each staff role', () => {
    expect(STAFF_ROLES).toEqual(['admin', 'coach', 'academy_coach']);
    for (const role of STAFF_ROLES) expect(isStaffRole(role)).toBe(true);
  });

  it.each(['core_runner', 'runner', 'viewer', 'u21', 'Admin', ' coach'])('is false for %j', (role) => {
    expect(isStaffRole(role)).toBe(false);
  });

  it.each(EMPTY)('is false for %j', (v) => {
    expect(isStaffRole(v)).toBe(false);
  });
});

describe('canApprove', () => {
  it('allows every approver, case- and whitespace-insensitively', () => {
    expect(APPROVER_EMAILS.length).toBeGreaterThan(0);
    for (const email of APPROVER_EMAILS) {
      expect(canApprove(email)).toBe(true);
      expect(canApprove(messy(email))).toBe(true);
    }
  });

  it('refuses anyone else', () => {
    expect(canApprove('coach@example.test')).toBe(false);
    expect(canApprove(`${APPROVER_EMAILS[0]}.evil.test`)).toBe(false);
  });

  it.each(EMPTY)('is false for %j', (v) => {
    expect(canApprove(v)).toBe(false);
  });
});

describe('canGrantAdmin', () => {
  it('allows only the granter account', () => {
    expect(canGrantAdmin(ADMIN_GRANTER_EMAIL)).toBe(true);
    expect(canGrantAdmin(messy(ADMIN_GRANTER_EMAIL))).toBe(true);
  });

  it('refuses other approvers and strangers', () => {
    for (const email of APPROVER_EMAILS.filter((e) => e !== ADMIN_GRANTER_EMAIL)) {
      expect(canGrantAdmin(email)).toBe(false);
    }
    expect(canGrantAdmin('admin@example.test')).toBe(false);
  });

  it.each(EMPTY)('is false for %j', (v) => {
    expect(canGrantAdmin(v)).toBe(false);
  });
});

describe('isSuperUser', () => {
  it('is true only for the super user account', () => {
    expect(isSuperUser(SUPER_USER_EMAIL)).toBe(true);
    expect(isSuperUser(messy(SUPER_USER_EMAIL))).toBe(true);
  });

  it('is false for the club account and strangers', () => {
    expect(isSuperUser(ADMIN_GRANTER_EMAIL)).toBe(false);
    expect(isSuperUser('owner@example.test')).toBe(false);
  });

  it.each(EMPTY)('is false for %j', (v) => {
    expect(isSuperUser(v)).toBe(false);
  });
});

describe('APP_URL', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const load = async () => (await import('@/lib/constants')).APP_URL;

  it('falls back to the canonical origin when unset', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
    vi.resetModules();
    expect(await load()).toBe('https://www.madregot.app');
  });

  it('uses the env value and drops one trailing slash', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://preview.example.test/');
    vi.resetModules();
    expect(await load()).toBe('https://preview.example.test');
  });

  it('keeps an env value without a trailing slash as is', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
    vi.resetModules();
    expect(await load()).toBe('http://localhost:3000');
  });
});
