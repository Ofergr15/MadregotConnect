import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activeNavRole,
  addedTabs,
  clearStoredView,
  defaultViewFor,
  getActiveViewRole,
  getNewTabs,
  getStoredView,
  homeFor,
  navRoleFor,
  newlyGranted,
  NEW_TABS_KEY,
  pendingWelcome,
  rememberView,
  resolveView,
  rolePreview,
  setNewTabs,
  switchView,
  viewForRole,
  viewsFor,
  VIEW_TOAST_KEY,
  welcomeRoleOf,
} from '@/lib/role-views';

function fakeStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
  };
}

let local: ReturnType<typeof fakeStorage>;
let session: ReturnType<typeof fakeStorage>;
const assign = vi.fn();

beforeEach(() => {
  local = fakeStorage();
  session = fakeStorage();
  assign.mockReset();
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('sessionStorage', session);
  vi.stubGlobal('window', { location: { assign } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('viewsFor', () => {
  it('always offers the runner view, even with no roles', () => {
    expect(viewsFor([])).toEqual(['runner']);
    expect(viewsFor(['core_runner', 'viewer'])).toEqual(['runner']);
  });

  it('lists views in sheet order whatever the order of the roles', () => {
    expect(viewsFor(['admin', 'academy_manager', 'coach'])).toEqual(['runner', 'coach', 'manager', 'admin']);
  });

  it('offers one coach view to a club + academy coach', () => {
    expect(viewsFor(['coach', 'academy_coach'])).toEqual(['runner', 'coach']);
  });

  it('gives a super user admin once, held or not', () => {
    expect(viewsFor(['runner'], true)).toEqual(['runner', 'admin']);
    expect(viewsFor(['admin'], true)).toEqual(['runner', 'admin']);
  });
});

describe('rolePreview', () => {
  it('draws no chip when there is nothing to switch to', () => {
    expect(rolePreview(['runner'], 'runner')).toEqual({ chip: false, text: 'בלי תווית, כמו כל רץ' });
  });

  it('names every view but the shown one', () => {
    expect(rolePreview(['coach', 'academy_manager'], 'coach')).toEqual({
      chip: true,
      text: 'ויוכל לעבור לתצוגת רץ / מנהל אקדמיה',
    });
  });
});

describe('defaultViewFor', () => {
  it('reads a missing role as a runner', () => {
    expect(defaultViewFor(null)).toBe('runner');
    expect(defaultViewFor(undefined)).toBe('runner');
  });

  it('starts a manager in the manager view whatever the primary role', () => {
    expect(defaultViewFor('runner', false, ['runner', 'academy_manager'])).toBe('manager');
    expect(defaultViewFor('coach', false, ['coach', 'academy_manager'])).toBe('manager');
    expect(defaultViewFor('academy_manager')).toBe('manager');
  });

  it('puts admin and super user ahead of manager', () => {
    expect(defaultViewFor('admin', false, ['admin', 'academy_manager'])).toBe('admin');
    expect(defaultViewFor('runner', true, ['runner', 'academy_manager'])).toBe('admin');
  });

  it('does not move an extra coach role off the primary view', () => {
    expect(defaultViewFor('runner', false, ['runner', 'coach'])).toBe('runner');
  });
});

describe('navRoleFor', () => {
  it('borrows the club coach row first, else the academy coach row', () => {
    expect(navRoleFor('coach', ['academy_coach', 'coach'], 'academy_coach')).toBe('coach');
    expect(navRoleFor('coach', ['academy_coach'], 'academy_coach')).toBe('academy_coach');
  });

  it('gives a manager the academy staff nav, and an admin manager the admin nav', () => {
    expect(navRoleFor('manager', ['runner', 'academy_manager'], 'runner')).toBe('academy_coach');
    expect(navRoleFor('manager', ['admin', 'academy_manager'], 'admin')).toBe('admin');
  });

  it('keeps a member role in the runner view and flattens a staff or missing one', () => {
    expect(navRoleFor('runner', ['core_runner', 'coach'], 'core_runner')).toBe('core_runner');
    for (const primary of ['admin', 'coach', 'academy_coach', null, undefined]) {
      expect(navRoleFor('runner', [], primary)).toBe('runner');
    }
  });
});

describe('homeFor', () => {
  it('lands each view on its home', () => {
    expect(homeFor('runner', ['coach'])).toBe('/dashboard');
    expect(homeFor('admin', ['admin'])).toBe('/dashboard');
    expect(homeFor('manager', ['academy_manager'])).toBe('/dashboard/academy');
    expect(homeFor('coach', ['coach'])).toBe('/dashboard/coach-tools');
    expect(homeFor('coach', ['coach', 'academy_coach'])).toBe('/dashboard/academy');
  });
});

describe('resolveView', () => {
  it('keeps a held choice, else the fallback, else the first view', () => {
    expect(resolveView('runner', ['runner', 'coach'], 'coach')).toBe('runner');
    expect(resolveView('admin', ['runner', 'coach'], 'coach')).toBe('coach');
    expect(resolveView(null, ['runner', 'coach'], 'coach')).toBe('coach');
    expect(resolveView(null, ['coach'], 'admin')).toBe('coach');
    expect(resolveView(null, [], 'admin')).toBe('runner');
  });
});

describe('stored view', () => {
  it('round-trips a choice and its nav role without navigating', () => {
    rememberView('manager', ['runner', 'academy_manager'], 'runner');
    expect(getStoredView()).toBe('manager');
    expect(getActiveViewRole()).toBe('academy_coach');
    expect(assign).not.toHaveBeenCalled();
    expect(session.getItem(VIEW_TOAST_KEY)).toBeNull();
  });

  it('clears both keys', () => {
    rememberView('coach', ['coach'], 'coach');
    clearStoredView();
    expect(getStoredView()).toBeNull();
    expect(local.getItem('active_view_role')).toBeNull();
  });

  it('ignores an unknown stored view, and the nav role left beside it', () => {
    local.setItem('active_view', 'owner');
    local.setItem('active_view_role', 'admin');
    expect(getStoredView()).toBeNull();
    expect(getActiveViewRole()).toBeNull();
  });

  it('switchView stores the choice, queues the toast and goes to its home', () => {
    switchView('coach', ['runner', 'coach'], 'runner');
    expect(getStoredView()).toBe('coach');
    expect(getActiveViewRole()).toBe('coach');
    expect(session.getItem(VIEW_TOAST_KEY)).toBe('coach');
    expect(assign).toHaveBeenCalledExactlyOnceWith('/dashboard/coach-tools');
  });

  it('rememberView survives storage that refuses writes', () => {
    vi.stubGlobal('localStorage', {
      ...local,
      setItem: () => { throw new Error('QuotaExceededError'); },
    });
    expect(() => rememberView('coach', ['coach'], 'coach')).not.toThrow();
    expect(getStoredView()).toBeNull();
  });
});

describe('activeNavRole', () => {
  it('is null until the roles are known, even with a stored view', () => {
    rememberView('coach', ['coach'], 'coach');
    expect(activeNavRole(undefined, 'coach')).toBeNull();
  });

  it('is null when nothing was chosen, except for a manager', () => {
    expect(activeNavRole(['coach'], 'coach')).toBeNull();
    expect(activeNavRole(['runner', 'academy_manager'], 'runner')).toBe('academy_coach');
    expect(activeNavRole(['admin', 'academy_manager'], 'admin')).toBeNull();
    expect(activeNavRole(['runner', 'academy_manager'], 'runner', true)).toBeNull();
  });

  it('follows a held choice', () => {
    rememberView('runner', ['core_runner', 'coach'], 'core_runner');
    expect(activeNavRole(['core_runner', 'coach'], 'core_runner')).toBe('core_runner');
  });

  it('drops a choice the account no longer holds', () => {
    rememberView('admin', ['admin'], 'admin');
    expect(activeNavRole(['runner'], 'runner')).toBeNull();
    expect(activeNavRole(['runner'], 'runner', true)).toBe('admin');
  });
});

describe('granted roles', () => {
  it('maps a role to the view it opens', () => {
    expect(viewForRole('admin')).toBe('admin');
    expect(viewForRole('academy_manager')).toBe('manager');
    expect(viewForRole('coach')).toBe('coach');
    expect(viewForRole('academy_coach')).toBe('coach');
    expect(viewForRole('runner')).toBeNull();
    expect(viewForRole('')).toBeNull();
  });

  it('lists new staff roles highest first and ignores member roles', () => {
    expect(newlyGranted([], ['core_runner', 'academy_coach', 'coach', 'admin'])).toEqual(['admin', 'coach', 'academy_coach']);
    expect(newlyGranted(['runner'], ['core_runner'])).toEqual([]);
  });

  it('welcomes the highest role with a view', () => {
    expect(welcomeRoleOf(['runner', 'coach', 'academy_manager'])).toBe('academy_manager');
    expect(welcomeRoleOf(['runner'])).toBeNull();
    expect(welcomeRoleOf([])).toBeNull();
  });

  it('prefers the role in the link over a higher new one', () => {
    expect(pendingWelcome(['coach', 'admin'], 'coach', [])).toBe('coach');
  });

  it('falls back to the newest grant when the link names a role with no view or not held', () => {
    expect(pendingWelcome(['runner', 'coach'], 'runner', ['runner'])).toBe('coach');
    expect(pendingWelcome(['runner', 'coach'], 'admin', ['runner'])).toBe('coach');
  });

  it('reads an empty seen list as seen, unlike a missing one', () => {
    expect(pendingWelcome(['coach'], null, [])).toBe('coach');
    expect(pendingWelcome(['coach'], null, null)).toBeNull();
  });
});

describe('new tabs', () => {
  it('lists the added tabs in nav order, without the profile', () => {
    const t = (tab: string) => ({ tab });
    expect(addedTabs([t('academy'), t('feed'), t('profile'), t('coach-tools')], [t('feed')])).toEqual([t('academy'), t('coach-tools')]);
    expect(addedTabs([t('feed')], [t('feed'), t('records')])).toEqual([]);
  });

  it('round-trips, and an empty list removes the key', () => {
    expect(getNewTabs()).toEqual([]);
    setNewTabs(['academy', 'coach-tools']);
    expect(getNewTabs()).toEqual(['academy', 'coach-tools']);
    setNewTabs([]);
    expect(local.getItem(NEW_TABS_KEY)).toBeNull();
  });

  it('survives broken or foreign stored values', () => {
    for (const [raw, want] of [['{oops', []], ['{"a":1}', []], ['null', []], ['["academy",3,null]', ['academy']]] as const) {
      local.setItem(NEW_TABS_KEY, raw);
      expect(getNewTabs()).toEqual(want);
    }
  });
});

describe('on the server', () => {
  it('reads nothing and writes nothing', () => {
    vi.stubGlobal('window', undefined);
    local.setItem('active_view', 'coach');
    local.setItem('active_view_role', 'coach');
    local.setItem(NEW_TABS_KEY, '["academy"]');

    expect(getStoredView()).toBeNull();
    expect(getActiveViewRole()).toBeNull();
    expect(getNewTabs()).toEqual([]);

    switchView('runner', ['coach'], 'coach');
    rememberView('runner', ['coach'], 'coach');
    setNewTabs([]);
    clearStoredView();
    expect(local.getItem('active_view')).toBe('coach');
    expect(local.getItem('active_view_role')).toBe('coach');
    expect(local.getItem(NEW_TABS_KEY)).toBe('["academy"]');
    expect(assign).not.toHaveBeenCalled();
  });
});
