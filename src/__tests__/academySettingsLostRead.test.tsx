// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { DEFAULT_ACADEMY_SETTINGS } from '@/lib/academy/settings';

/**
 * R3-13: one failed read of the academy settings was shown as the defaults, and the next save wrote those defaults over
 * the saved recipients, tolerances and test list. A failed read is an error, for the page and before a save.
 */

const SAVED = {
  ...DEFAULT_ACADEMY_SETTINGS,
  tests: ['5k', '10k'],
  tolerances: { ...DEFAULT_ACADEMY_SETTINGS.tolerances, paceSec: 12 },
  report: { day: 4, recipients: ['m@x.test'] },
  packCapacity: 15,
};
const db = { read: null as unknown, writeError: null as unknown, written: [] as Array<{ settings: typeof SAVED }> };
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => { if (db.read instanceof Error) throw db.read; return db.read; } }) }),
      upsert: async (row: { settings: typeof SAVED }) => { db.written.push(row); return { error: db.writeError }; },
    }),
  }),
}));
const manager = { role: 'academy_manager', roles: ['academy_manager'], isSuperUser: false, isStaff: true, athleteId: 'm' };
vi.mock('@/lib/academy/pairing-server', () => ({
  isAcademyManager: () => true, requireAcademyManager: async () => ({ denied: null, caller: manager }),
}));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: manager }) }));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));

const { GET, PUT } = await import('@/app/api/academy/settings/route');
const { AcademySettingsPanel } = await import('@/components/AcademySettings');
const get = () => GET(new Request('http://x/api/academy/settings'));
const put = (settings: unknown) => PUT(new Request('http://x/api/academy/settings', { method: 'PUT', body: JSON.stringify({ settings }) }));
const TIMEOUT = { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };

beforeEach(() => { db.read = { data: { settings: SAVED }, error: null }; db.writeError = null; db.written = []; vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the settings route', () => {
  it.each([['answers an error', TIMEOUT], ['throws', new Error('network')]])('a read that %s is an error and not the defaults', async (_n, read) => {
    db.read = read;
    const res = await get();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.settings).toBeUndefined();
    expect(body.code).toBe('settings_read_failed');
  });

  it('nothing is written while the saved settings cannot be read', async () => {
    db.read = TIMEOUT;
    const res = await put({ paceAlerts: false });
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('settings_read_failed');
    expect(db.written).toEqual([]);
  });

  it('a field the client did not send keeps its saved value', async () => {
    const res = await put({ paceAlerts: false, tolerances: { hrBpm: 9 }, report: { day: 2 } });
    expect(res.status).toBe(200);
    expect(db.written[0].settings).toEqual({
      ...SAVED, paceAlerts: false, tolerances: { ...SAVED.tolerances, hrBpm: 9 }, report: { on: false, day: 2, recipients: ['m@x.test'] },
    });
  });

  it('a field sent empty is emptied', async () => {
    await put({ ...SAVED, report: { day: 4, recipients: [] } });
    expect(db.written[0].settings.report.recipients).toEqual([]);
  });

  it('no row, or no table yet, is still the defaults', async () => {
    db.read = { data: null, error: null };
    expect((await (await get()).json()).settings).toEqual(DEFAULT_ACADEMY_SETTINGS);
    db.read = { data: null, error: { code: 'PGRST205', message: 'no table' } };
    expect((await get()).status).toBe(200);
  });

  it('a failed write does not hand the defaults back', async () => {
    db.writeError = { message: 'x' };
    const res = await put(SAVED);
    expect(res.status).toBe(500);
    expect((await res.json()).settings).toBeUndefined();
  });
});

describe('the settings page', () => {
  const show = () => render(
    <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademySettingsPanel /></NextIntlClientProvider>,
  );

  it('a failed read shows an error and a retry, with nothing to save', async () => {
    let ok = false;
    vi.stubGlobal('fetch', vi.fn(async () => (ok ? { ok, json: async () => ({ settings: SAVED }) } : { ok, json: async () => ({ error: 'x' }) })));
    show();
    const retry = await screen.findByRole('button', { name: he.academySettings.retry });
    expect(document.body.textContent).toContain(he.academySettings.loadFailed);
    expect(screen.queryByText(he.academySettings.save)).toBeNull();
    ok = true;
    fireEvent.click(retry);
    await screen.findByRole('combobox');
    expect(document.body.textContent).toContain('m@x.test');
  });

  it('a save that was refused says so', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_u: string, o?: RequestInit) => (o?.method === 'PUT' ? { ok: false, json: async () => ({}) } : { ok: true, json: async () => ({ settings: SAVED }) })));
    show();
    await screen.findByRole('combobox');
    fireEvent.click(screen.getByText(he.academySettings.save));
    expect(await screen.findByText(he.academySettings.saveFailed)).toBeTruthy();
  });
});
