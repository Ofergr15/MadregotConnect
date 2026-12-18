import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The exported functions of lib/nav-items.ts, on synthetic data: the branches the older
 * files leave open. navItems.test.ts holds the production role matrix, numbersHomeTab /
 * adminNavConnected the admin home, academyTraineeHome the trainee's tabs.
 *
 * The hooks are read through one server render (no jsdom here). Effects don't run in it, so
 * `hasEmail` stays false and /api/auth/me is asked with a null key; the useApi mock answers
 * that key with `h.me`, which stands for "the account has loaded".
 */
const h = vi.hoisted(() => ({
  me: undefined as Record<string, unknown> | undefined,
  perms: undefined as { permissions?: { role: string; tab: string; enabled: boolean }[] } | undefined,
  permsLoading: false,
  viewMode: null as string | null,
  localSuper: false,
  traineeV2: false,
}));

vi.mock('@/lib/api', () => ({
  useApi: (key: string | null) => (key === '/api/admin/tab-permissions'
    ? { data: h.perms, isLoading: h.permsLoading }
    : { data: h.me, isLoading: false }),
}));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({}) }));
vi.mock('@/lib/trainee/v2', () => ({ useTraineeV2: () => h.traineeV2 }));
vi.mock('@/lib/impersonation', async (original) => ({
  ...(await original<typeof import('@/lib/impersonation')>()),
  getViewMode: () => h.viewMode,
  useIsSuperUser: () => h.localSuper,
}));

import {
  ADMIN_ACCOUNT_ITEM, ALL_NAV_ITEMS, CLUB_NUMBERS_ITEM, PROFILE_ITEM, athletePrimaryOrder, isAdminHome,
  resolveNavItems, useNavIdentity, useNavItems, type NavResolutionInput, type TabPermission,
} from '@/lib/nav-items';
import { MAINTENANCE_MODE } from '@/lib/impersonation';

const grant = (role: string, ...tabs: string[]): TabPermission[] => tabs.map((tab) => ({ role, tab, enabled: true }));
const tabs = (input: Partial<NavResolutionInput>) =>
  resolveNavItems({ permissions: [], effectiveRole: 'runner', ...input }).map((i) => i.tab);

describe('isAdminHome', () => {
  it('is on for a preview of admin, even from an account that runs', () => {
    expect(isAdminHome({ effectiveRole: 'admin', isAthlete: true, previewRole: 'admin' })).toBe(true);
  });
  it('is off for any other role, whatever the other flags say, and before the role is known', () => {
    expect(isAdminHome({ effectiveRole: 'runner', isOperator: true, previewRole: 'runner' })).toBe(false);
    expect(isAdminHome({ effectiveRole: null })).toBe(false);
  });
});

describe('resolveNavItems: the matrix', () => {
  it('ignores a disabled row and another role\'s rows', () => {
    const permissions = [...grant('runner', 'feed'), { role: 'runner', tab: 'records', enabled: false }, ...grant('coach', 'athletes')];
    expect(tabs({ permissions })).toEqual(['feed']);
  });
  it('answers in nav order, not row order, and once per tab', () => {
    expect(tabs({ permissions: grant('runner', 'history', 'feed', 'dashboard', 'feed') })).toEqual(['dashboard', 'feed', 'history']);
  });
  it('ignores a disabled core_runner row in the union', () => {
    const permissions = [...grant('runner', 'feed'), { role: 'core_runner', tab: 'plan/new', enabled: false }, ...grant('core_runner', 'records')];
    expect(tabs({ permissions, isCoreRunner: true })).toEqual(['feed', 'records']);
  });
  it('never changes the shared list or its input', () => {
    const before = [...ALL_NAV_ITEMS];
    const permissions = Object.freeze(grant('runner', 'feed')) as TabPermission[];
    tabs({ permissions, isAthlete: true, isAcademyMember: true, isClubManager: true, hasContent: true, traineeV2: true });
    tabs({ effectiveRole: 'admin' });
    expect(ALL_NAV_ITEMS).toEqual(before);
  });
});

describe('resolveNavItems: a club manager ("מנהל מדרגות")', () => {
  it('gets ניהול = the club numbers when they hold no staff role', () => {
    expect(resolveNavItems({ permissions: [], effectiveRole: 'runner', isClubManager: true })).toEqual([CLUB_NUMBERS_ITEM]);
  });
  it.each(['admin', 'coach', 'academy_coach', 'academy_manager'])('%s keeps the staff ניהול only', (effectiveRole) => {
    const got = tabs({ effectiveRole, isClubManager: true });
    expect(got).toContain('coach-tools');
    expect(got).not.toContain('club-numbers');
  });
  it('is not part of a preview', () => {
    expect(tabs({ previewRole: 'runner', isClubManager: true })).toEqual(['profile']);
  });
});

describe('resolveNavItems: a part of Content given to a member', () => {
  it('adds the Content tab', () => {
    expect(tabs({ hasContent: true })).toEqual(['content']);
  });
  it('does not add it twice for a role that already has it', () => {
    expect(tabs({ hasContent: true, permissions: grant('runner', 'content') })).toEqual(['content']);
    expect(tabs({ hasContent: true, effectiveRole: 'admin' }).filter((t) => t === 'content')).toHaveLength(1);
  });
  it('is not part of a preview', () => {
    expect(tabs({ hasContent: true, previewRole: 'runner' })).not.toContain('content');
  });
});

describe('resolveNavItems: trainee v2 and the fallback', () => {
  it('swaps a granted academy tab in place, with progress right after it', () => {
    const permissions = grant('academy_user', 'dashboard', 'academy', 'records');
    const items = resolveNavItems({ permissions, effectiveRole: 'academy_user', isAcademyMember: true, traineeV2: true });
    expect(items.map((i) => i.labelKey)).toEqual(['dashboard', 'board', 'progress', 'records']);
  });
  it('does not use the fallback when a force-add already gives a way in', () => {
    expect(tabs({ fallback: true, isAcademyMember: true })).toEqual(['academy']);
    expect(tabs({ fallback: true })).toEqual(['dashboard', 'profile']);
  });
});

describe('athletePrimaryOrder', () => {
  const ORDER = Object.freeze(['feed', 'dashboard', 'program', 'profile']);

  it('returns a copy and leaves the given order alone', () => {
    const same = athletePrimaryOrder(ORDER, false);
    expect(same).toEqual(ORDER);
    expect(same).not.toBe(ORDER);
    athletePrimaryOrder(ORDER, true, true);
    expect(ORDER).toEqual(['feed', 'dashboard', 'program', 'profile']);
  });
  it('appends the academy when the order held no program', () => {
    expect(athletePrimaryOrder(['feed', 'profile'], true)).toEqual(['feed', 'profile', 'academy']);
    expect(athletePrimaryOrder([], true)).toEqual(['academy']);
  });
  it('v2 puts both at the end when there is no home tab', () => {
    expect(athletePrimaryOrder(['feed', 'program'], true, true)).toEqual(['feed', 'academy', 'academy-progress']);
  });
  it('v2 moves tabs that were already there instead of repeating them', () => {
    expect(athletePrimaryOrder(['academy-progress', 'academy', 'dashboard', 'program'], true, true))
      .toEqual(['dashboard', 'academy', 'academy-progress']);
  });
});

describe('the hooks', () => {
  const read = <T,>(hook: () => T): T => {
    let out!: T;
    const Probe = () => { out = hook(); return null; };
    renderToStaticMarkup(createElement(Probe));
    return out;
  };

  let store: Record<string, string>;
  beforeEach(() => {
    Object.assign(h, { me: undefined, perms: { permissions: grant('runner', 'feed') }, permsLoading: false, viewMode: null, localSuper: false, traineeV2: false });
    store = {};
    const localStorage = { getItem: (k: string) => store[k] ?? null };
    vi.stubGlobal('localStorage', localStorage);
    vi.stubGlobal('window', { localStorage });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('useNavItems offers nothing until both the role and the permissions are known', () => {
    expect(read(useNavItems)).toEqual({ ready: false, isStaffView: false, navItems: [] });
    h.me = { role: 'runner' };
    h.permsLoading = true;
    expect(read(useNavItems)).toEqual({ ready: false, isStaffView: false, navItems: [] });
    h.permsLoading = false;
    expect(read(useNavItems)).toMatchObject({ ready: true, isStaffView: false, navItems: [{ tab: 'feed' }] });
  });

  it('reads a plain runner with every flag off, and a missing permissions body as no rows', () => {
    h.me = { role: 'runner' };
    h.perms = {};
    expect(read(useNavIdentity)).toMatchObject({
      permissions: [], effectiveRole: 'runner', previewRole: null, isSuper: false, isOperator: false, isAdminAccount: false,
      isAcademyMember: false, isCoreRunner: false, isClubManager: false, hasContent: false, traineeV2: false, accountKnown: true,
    });
  });

  it('renders a super user as admin, but never as the operator account', () => {
    h.me = { role: 'runner', isSuper: true };
    expect(read(useNavIdentity)).toMatchObject({ effectiveRole: 'admin', isSuper: true, isOperator: false, isAdminAccount: true, isStaffView: true });
  });

  it('an admin account is the operator, with the account screen for a profile', () => {
    h.me = { role: 'admin' };
    expect(read(useNavIdentity)).toMatchObject({ effectiveRole: 'admin', isOperator: true });
    const { navItems } = read(useNavItems);
    expect(navItems).toContain(ADMIN_ACCOUNT_ITEM);
    expect(navItems.map((i) => i.tab)).not.toContain('feed');
  });

  it('an admin who switched to the runner view is not the operator, and is still an admin account', () => {
    h.me = { role: 'admin', roles: ['admin', 'runner'] };
    store.active_view = 'runner';
    expect(read(useNavIdentity)).toMatchObject({ effectiveRole: 'runner', previewRole: null, isOperator: false, isAdminAccount: true, isStaffView: false });
  });

  it('a preview beats the chosen view and hides the admin-only settings', () => {
    h.me = { role: 'admin', roles: ['admin'] };
    store.active_view = 'admin';
    h.viewMode = 'runner';
    expect(read(useNavIdentity)).toMatchObject({ effectiveRole: 'runner', previewRole: 'runner', isOperator: false, isAdminAccount: false });
    expect(read(useNavItems).navItems).toContain(PROFILE_ITEM);
  });

  it('the maintenance preview is a view mode, not a role', () => {
    h.me = { role: 'coach' };
    h.viewMode = MAINTENANCE_MODE;
    expect(read(useNavIdentity)).toMatchObject({ viewMode: MAINTENANCE_MODE, previewRole: null, effectiveRole: 'coach', isStaffView: true });
  });

  it('counts a content grant only from level 1', () => {
    const has = (contentLevels: Record<string, number> | null) => { h.me = { role: 'runner', contentLevels }; return read(useNavIdentity).hasContent; };
    expect(has(null)).toBe(false);
    expect(has({ photos: 0 })).toBe(false);
    expect(has({ photos: 0, news: 1 })).toBe(true);
  });

  it('an academy-only trainee is on v2 without the device flag', () => {
    h.me = { role: 'runner', isAcademy: true, academyOnly: true };
    expect(read(useNavIdentity)).toMatchObject({ isAcademyMember: true, isAcademyOnly: true, traineeV2: true });
    h.me = { role: 'runner', isAcademy: true };
    expect(read(useNavIdentity).traineeV2).toBe(false);
  });
});
