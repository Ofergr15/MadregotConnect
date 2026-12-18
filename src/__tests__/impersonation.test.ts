// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const h = vi.hoisted(() => ({ getSession: vi.fn(), useApi: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ auth: { getSession: h.getSession } }) }));
vi.mock('@/lib/api', () => ({ useApi: h.useApi }));

import { SUPER_USER_EMAIL } from '@/lib/constants';
import { stravaOpenSyncKey } from '@/lib/providers/open-sync';
import {
  MAINTENANCE_MODE,
  STAFF_ROLES,
  VIEW_AS_SCENARIOS,
  getViewMode,
  isPreviewing,
  startViewAs,
  stopViewAs,
  useIsSuperUser,
} from '@/lib/impersonation';

const KEY = 'view_as_role';
const SYNTHETIC = 'athlete-1@strava.madregot.local';

let assign: ReturnType<typeof vi.spyOn>;
/** What /api/auth/me answers once it is asked; useApi(null) always answers nothing, as SWR does. */
let me: { isSuper?: boolean } | undefined;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  me = undefined;
  h.getSession.mockReset().mockResolvedValue({ data: { session: null } });
  h.useApi.mockReset().mockImplementation((key: string | null) => ({ data: key ? me : undefined }));
  assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('getViewMode / isPreviewing', () => {
  it('is off when nothing is stored', () => {
    expect(getViewMode()).toBeNull();
    expect(isPreviewing()).toBe(false);
  });

  it('reads the stored mode', () => {
    localStorage.setItem(KEY, 'coach');
    expect(getViewMode()).toBe('coach');
    expect(isPreviewing()).toBe(true);
  });

  it('does not count an empty stored value as a preview', () => {
    localStorage.setItem(KEY, '');
    expect(isPreviewing()).toBe(false);
  });
});

describe('startViewAs / stopViewAs', () => {
  it('stores the mode and reloads on the dashboard', () => {
    startViewAs('runner');
    expect(getViewMode()).toBe('runner');
    expect(assign).toHaveBeenCalledExactlyOnceWith('/dashboard');
  });

  it('switches straight from one mode to another', () => {
    startViewAs('runner');
    startViewAs(MAINTENANCE_MODE);
    expect(getViewMode()).toBe(MAINTENANCE_MODE);
  });

  it('clears the mode and reloads on the dashboard', () => {
    localStorage.setItem(KEY, 'viewer');
    stopViewAs();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(isPreviewing()).toBe(false);
    expect(assign).toHaveBeenCalledExactlyOnceWith('/dashboard');
  });

  it('is harmless to stop when no preview is on', () => {
    stopViewAs();
    expect(isPreviewing()).toBe(false);
    expect(assign).toHaveBeenCalledOnce();
  });

  it.each([
    ['start', () => startViewAs('coach')],
    ['stop', () => stopViewAs()],
  ])('%s drops only the signed-in athlete’s open-sync stamp', (_name, run) => {
    localStorage.setItem('athlete_id', 'athlete-1');
    localStorage.setItem(stravaOpenSyncKey('athlete-1'), '1000');
    localStorage.setItem(stravaOpenSyncKey('athlete-2'), '2000');
    run();
    expect(localStorage.getItem(stravaOpenSyncKey('athlete-1'))).toBeNull();
    expect(localStorage.getItem(stravaOpenSyncKey('athlete-2'))).toBe('2000');
    expect(localStorage.getItem('athlete_id')).toBe('athlete-1');
  });

  it('leaves every stamp alone when no athlete id is stored', () => {
    localStorage.setItem(stravaOpenSyncKey('athlete-2'), '2000');
    startViewAs('coach');
    stopViewAs();
    expect(localStorage.getItem(stravaOpenSyncKey('athlete-2'))).toBe('2000');
  });
});

describe('on the server (no window)', () => {
  it('reads as not previewing, and start/stop do nothing', () => {
    localStorage.setItem(KEY, 'coach');
    vi.stubGlobal('window', undefined);
    expect(getViewMode()).toBeNull();
    expect(isPreviewing()).toBe(false);
    startViewAs('admin');
    expect(localStorage.getItem(KEY)).toBe('coach');
    stopViewAs();
    expect(localStorage.getItem(KEY)).toBe('coach');
    expect(assign).not.toHaveBeenCalled();
  });
});

describe('scenario and role lists', () => {
  it('offers each scenario once, in order, with a label and an icon', () => {
    expect(VIEW_AS_SCENARIOS.map((s) => s.mode)).toEqual(['runner', 'coach', 'admin', 'viewer', MAINTENANCE_MODE]);
    for (const s of VIEW_AS_SCENARIOS) {
      expect(s.label).toBeTruthy();
      expect(s.icon).toBeTruthy();
    }
  });

  it('counts the academy manager as staff, and never a runner, viewer or the maintenance mode', () => {
    expect(STAFF_ROLES).toEqual(expect.arrayContaining(['admin', 'coach', 'academy_coach', 'academy_manager']));
    for (const mode of ['runner', 'core_runner', 'viewer', MAINTENANCE_MODE]) expect(STAFF_ROLES).not.toContain(mode);
  });
});

describe('useIsSuperUser', () => {
  /** Render and let the session promise settle. */
  async function render() {
    const view = renderHook(() => useIsSuperUser());
    await act(async () => {});
    return view;
  }
  const signedInAs = (email?: string) => h.getSession.mockResolvedValue({ data: { session: { user: { email } } } });
  const askedServer = () => h.useApi.mock.calls.some(([key]) => key === '/api/auth/me');

  it.each(['coach_email', 'athlete_email'])('answers from a stored %s with no session read or request', async (key) => {
    localStorage.setItem(key, ` ${SUPER_USER_EMAIL.toUpperCase()} `);
    const { result } = await render();
    expect(result.current).toBe(true);
    expect(h.getSession).not.toHaveBeenCalled();
    expect(askedServer()).toBe(false);
  });

  it('falls back to the session email without asking the server', async () => {
    localStorage.setItem('athlete_email', SYNTHETIC);
    signedInAs(SUPER_USER_EMAIL);
    const { result } = await render();
    expect(result.current).toBe(true);
    expect(askedServer()).toBe(false);
  });

  it('asks the server when the session email is synthetic, and believes a yes', async () => {
    signedInAs(SYNTHETIC);
    me = { isSuper: true };
    const { result } = await render();
    expect(askedServer()).toBe(true);
    expect(result.current).toBe(true);
  });

  it.each([
    ['a no', { isSuper: false }],
    ['an answer without the flag', {}],
    ['no answer', undefined],
  ])('stays false when the server gives %s', async (_name, answer) => {
    signedInAs('runner@example.com');
    me = answer;
    const { result } = await render();
    expect(askedServer()).toBe(true);
    expect(result.current).toBe(false);
  });

  it('never asks the server for a signed-out visitor', async () => {
    me = { isSuper: true };
    const { result } = await render();
    expect(h.getSession).toHaveBeenCalledOnce();
    expect(askedServer()).toBe(false);
    expect(result.current).toBe(false);
  });

  it('stays false when the session read fails', async () => {
    h.getSession.mockRejectedValue(new Error('offline'));
    const { result } = await render();
    expect(result.current).toBe(false);
    expect(askedServer()).toBe(false);
  });

  it('ignores a session that resolves after unmount', async () => {
    let resolve!: (v: unknown) => void;
    h.getSession.mockReturnValue(new Promise((r) => { resolve = r; }));
    const { result, unmount } = await render();
    unmount();
    await act(async () => resolve({ data: { session: { user: { email: SYNTHETIC } } } }));
    expect(result.current).toBe(false);
    expect(askedServer()).toBe(false);
  });

  it('is false while viewing the app as a person, whichever source said yes', async () => {
    sessionStorage.setItem('mc_view_as_person', JSON.stringify({ id: 'athlete-2', name: 'Test Runner', tag: 'runner' }));
    localStorage.setItem('coach_email', SUPER_USER_EMAIL);
    expect((await render()).result.current).toBe(false);

    localStorage.clear();
    signedInAs(SYNTHETIC);
    me = { isSuper: true };
    expect((await render()).result.current).toBe(false);
    expect(askedServer()).toBe(true);
  });
});
