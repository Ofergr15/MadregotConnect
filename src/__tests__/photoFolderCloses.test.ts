import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FEATURES } from '@/lib/features/flags';
import { createMemoryDb } from './helpers/memory-db';

/**
 * A day's upload folder: from 15:00 the next day its link is for viewing only, behind `photo_folder_closes` (off).
 * Drive is a small object here; nothing calls the real one. Synthetic data.
 */
type Perm = { id: string; type: string; role: string };
const h = vi.hoisted(() => ({ drive: null as unknown }));
let db: ReturnType<typeof createMemoryDb>;
let perms: Record<string, Perm[]>;
let refuse: { code: number; message: string; errors?: Array<{ reason: string }> } | null;
let onUpdate: (() => void) | null;
let stuckOpen: boolean; // Drive says yes, and the folder stays open
let calls: string[];
let readOnly: boolean;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/google-drive/writer', async (real) => ({ ...(await real<object>()), driveWriter: () => h.drive }));
vi.mock('@/lib/quality-session/server', () => ({ loadQualityWorkout: async () => null }));
vi.mock('@/lib/quality-session/access', () => ({ qualitySessionRecipientIds: async () => [] }));
vi.mock('@/lib/quality-session/album-fetch', () => ({ pullDrivePhotos: vi.fn(), pullAlbumPhotos: vi.fn() }));
vi.mock('@/lib/photos/drive-browse', () => ({ THUMB: 480, folderPhotosNow: vi.fn(), signedImageUrl: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('@/lib/week-setup/server', () => ({ loadOwners: async () => ({}), logWeek: vi.fn(), weekStartOf: (d: string) => d }));
let role = 'admin';
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { athleteId: 'e', name: 'n', role, isSuperUser: false, isStaff: false } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/access/grants', () => ({ readGrants: async () => ({}), levelsFor: () => ({ photos: 0 }) }));
const F = await import('@/lib/quality-session/folder-close');
const W = await import('@/lib/google-drive/writer');
const { FOLDER_LEDGER_KEY } = await import('@/lib/quality-session/photos-server');
const route = await import('@/app/api/social/folders/route');

const DAY = '2026-12-22';
const at = (iso: string) => new Date(`${iso}:00+02:00`); // Israel, winter
const link = (id: string) => perms[id].find((p) => p.type === 'anyone')?.role;
const setting = (key: string) => JSON.parse(db.tables.app_settings.find((r) => r.key === key)?.value ?? '{}');
let beforeSave: (() => void) | null = null;
const put = (key: string, v: unknown, updated_at: string | null = null) => { db.tables.app_settings = db.tables.app_settings.filter((r) => r.key !== key); db.tables.app_settings.push({ key, value: JSON.stringify(v), updated_at }); };
const on = () => db.tables.feature_enablements.push({ feature: F.FOLDER_CLOSE_SWITCH, scope_type: 'club', scope_id: '*', enabled: true });
const tick = (iso: string) => F.closeDayFolders(db.client as never, at(iso));
const patch = async (body: object) => { const r = (await route.PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) }))) as Response; return { status: r.status, body: await r.json() }; };

beforeEach(() => {
  refuse = null; onUpdate = null; beforeSave = null; stuckOpen = false; calls = []; readOnly = false; role = 'admin';
  vi.spyOn(console, 'error').mockImplementation(() => {});
  perms = { f: [{ id: 'own', type: 'user', role: 'owner' }, { id: 'any', type: 'anyone', role: 'writer' }] };
  db = createMemoryDb({
    schema: { app_settings: ['key', 'value', 'updated_at'], feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'] },
    unique: { app_settings: [['key']] },
    fail: (q) => {
      if (q.op === 'update') beforeSave?.();
      return readOnly && q.table === 'app_settings' && q.op !== 'select' ? { code: '57014', message: 'timeout' } : null;
    },
  });
  put(FOLDER_LEDGER_KEY, { [DAY]: { folderId: 'f', link: 'l', createdAt: at('2026-12-21T20:00').toISOString() } });
  // Only permissions: a call to anything about files would throw, there is nothing here to answer it.
  h.drive = { permissions: {
    list: async ({ fileId }: { fileId: string }) => { calls.push('list'); if (refuse) throw refuse; return { data: { permissions: perms[fileId].map((p) => ({ ...p })) } }; },
    update: async ({ fileId, permissionId, requestBody }: { fileId: string; permissionId: string; requestBody: { role: string } }) => {
      calls.push(`update ${requestBody.role}`); if (!stuckOpen) perms[fileId].find((p) => p.id === permissionId)!.role = requestBody.role; onUpdate?.(); return {};
    },
    create: async ({ fileId, requestBody }: { fileId: string; requestBody: { type: string; role: string } }) => { calls.push(`create ${requestBody.role}`); perms[fileId].push({ id: 'new', ...requestBody }); return {}; },
  } };
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('closing', () => {
  it('the switch is off by default, and off means Drive is not asked', async () => {
    expect(FEATURES[F.FOLDER_CLOSE_SWITCH].defaultEnabled).toBe(false);
    expect(await tick('2026-12-23T16:00')).toEqual([]);
    expect(calls).toEqual([]);
  });
  it('open until 14:59 the next day, view only from 15:00, once; named people keep what they have', async () => {
    on();
    expect(await tick('2026-12-23T14:59')).toEqual([]);
    expect(link('f')).toBe('writer');
    expect(await tick('2026-12-23T15:00')).toEqual([`sessionFolderClosed:${DAY}`]);
    expect(link('f')).toBe('reader');
    expect(perms.f[0].role).toBe('owner');
    calls = [];
    expect(await tick('2026-12-23T15:05')).toEqual([]);
    expect(calls).toEqual([]);
  });
  it('a folder made late, for an old day, has until 15:00 the day after it was made', async () => {
    expect(F.closesAt('2026-12-01', at('2026-12-22T21:00').toISOString())).toBe('2026-12-23T15:00');
    expect(F.closesAt(DAY, undefined)).toBe('2026-12-23T15:00');
  });
  it('a link that already only opens, or that somebody took off, is left as it is', async () => {
    on(); perms.f = [perms.f[0]];
    await tick('2026-12-23T15:00');
    expect(calls).toEqual(['list', 'list']);
    expect(setting(F.FOLDER_ACCESS_KEY)[DAY].closedAt).toBeTruthy();
  });
  it('Drive refuses: logged, tried again after an hour, also when the folders\' note forgot the day', async () => {
    on(); refuse = { code: 403, message: 'no access to folder-secret-id', errors: [{ reason: 'forbidden' }] };
    expect(await tick('2026-12-23T15:00')).toEqual([`sessionFolderCloseFailed:${DAY}`]);
    expect(setting(F.FOLDER_ACCESS_KEY)[DAY].lastError).toBe('403 forbidden');
    const said = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(said).toContain('403 forbidden');
    expect(said).not.toContain('secret');
    expect(await tick('2026-12-23T15:30')).toEqual([]);
    put(FOLDER_LEDGER_KEY, {}); refuse = null;
    expect(await tick('2026-12-23T16:00')).toEqual([`sessionFolderClosed:${DAY}`]);
    expect(setting(F.FOLDER_ACCESS_KEY)[DAY]).toEqual({ folderId: 'f', closedAt: expect.any(String) });
  });
  it('not found is not "closed": asked once a day for two weeks, then no more', async () => {
    on(); refuse = { code: 404, message: 'File not found' };
    await tick('2026-12-23T15:00');
    expect(setting(F.FOLDER_ACCESS_KEY)[DAY]).toMatchObject({ missingSince: expect.any(String), lastError: '404' });
    expect(setting(F.FOLDER_ACCESS_KEY)[DAY].closedAt).toBeUndefined();
    calls = [];
    await tick('2026-12-23T17:00');
    expect(calls).toEqual([]);
    await tick('2026-12-24T15:00');
    expect(calls).toEqual(['list']);
    await tick('2027-01-06T15:10');
    expect(calls).toEqual(['list']);
  });
  it('found again within the two weeks: closed', async () => {
    on(); refuse = { code: 404, message: 'File not found' };
    await tick('2026-12-23T15:00'); refuse = null;
    await tick('2026-12-24T15:00');
    expect(link('f')).toBe('reader');
    expect(setting(F.FOLDER_ACCESS_KEY)[DAY]).toEqual({ folderId: 'f', closedAt: expect.any(String) });
  });
  it('Drive said yes and the folder is still open: not noted as closed, tried again', async () => {
    on(); stuckOpen = true;
    expect(await tick('2026-12-23T15:00')).toEqual([`sessionFolderCloseFailed:${DAY}`]);
    expect(setting(F.FOLDER_ACCESS_KEY)[DAY]).toMatchObject({ lastError: 'still_open' });
    expect(setting(F.FOLDER_ACCESS_KEY)[DAY].closedAt).toBeUndefined();
    stuckOpen = false;
    expect(await tick('2026-12-23T16:00')).toEqual([`sessionFolderClosed:${DAY}`]);
  });
  it('another day opened again between the read and the save: both are kept', async () => {
    on(); put(F.FOLDER_ACCESS_KEY, { '2026-12-20': { folderId: 'g', closedAt: 'x' } });
    beforeSave = () => { beforeSave = null; put(F.FOLDER_ACCESS_KEY, { '2026-12-20': { folderId: 'g', openUntil: '2026-12-24T15:00' } }, '2026-12-23T13:00:00.500Z'); };
    await tick('2026-12-23T15:00');
    expect(beforeSave).toBeNull();
    expect(setting(F.FOLDER_ACCESS_KEY)).toEqual({ '2026-12-20': { folderId: 'g', openUntil: '2026-12-24T15:00' }, [DAY]: { folderId: 'f', closedAt: expect.any(String) } });
  });
  it('an editor who opened it while Drive was answering keeps it open', async () => {
    on(); put(F.FOLDER_ACCESS_KEY, { [DAY]: { folderId: 'f', openUntil: '2026-12-24T15:00' } });
    onUpdate = () => { onUpdate = null; put(F.FOLDER_ACCESS_KEY, { [DAY]: { folderId: 'f', openUntil: '2026-12-25T15:00' } }); };
    await tick('2026-12-24T15:00');
    expect(link('f')).toBe('writer');
    expect(setting(F.FOLDER_ACCESS_KEY)[DAY].closedAt).toBeUndefined();
  });
});

describe('opening again', () => {
  beforeEach(async () => { on(); await tick('2026-12-23T15:00'); vi.useFakeTimers({ now: at('2026-12-23T18:00'), toFake: ['Date'] }); });
  it('one tap: uploads until 15:00 tomorrow, and then it closes by itself', async () => {
    expect(await patch({ date: DAY, open: true })).toEqual({ status: 200, body: { openUntil: '2026-12-24T15:00' } });
    expect(link('f')).toBe('writer');
    expect(await tick('2026-12-24T14:55')).toEqual([]);
    await tick('2026-12-24T15:00');
    expect(link('f')).toBe('reader');
  });
  it('Drive refuses: 500, and the next tick closes it and says so', async () => {
    refuse = { code: 500, message: 'x' };
    expect((await patch({ date: DAY, open: true })).status).toBe(500);
    expect(setting(F.FOLDER_ACCESS_KEY)[DAY]).toEqual({ folderId: 'f' });
    refuse = null;
    expect(await tick('2026-12-23T18:05')).toEqual([`sessionFolderClosed:${DAY}`]);
    expect(setting(F.FOLDER_ACCESS_KEY)[DAY].closedAt).toBeTruthy();
  });
  it('Drive opens it and its answer is lost: 500, and the next tick closes it', async () => {
    onUpdate = () => { onUpdate = null; throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); };
    expect((await patch({ date: DAY, open: true })).status).toBe(500);
    expect(link('f')).toBe('writer');
    await tick('2026-12-23T18:05');
    expect(link('f')).toBe('reader');
    expect(setting(F.FOLDER_ACCESS_KEY)[DAY].closedAt).toBeTruthy();
  });
  it('not noted: 500, and Drive is not touched, so nothing stays open unseen', async () => {
    readOnly = true; calls = [];
    expect((await patch({ date: DAY, open: true })).status).toBe(500);
    expect(calls).toEqual([]);
  });
  it('a day that was not closed: 409; somebody who may not edit folders: 403', async () => {
    expect((await patch({ date: '2026-12-20', open: true })).status).toBe(409);
    role = 'runner';
    expect((await patch({ date: DAY, open: true })).status).toBe(403);
    expect(link('f')).toBe('reader');
  });
});

it('the count of old folders reads every page, changes nothing and gives numbers only', async () => {
  const pages = [
    { nextPageToken: 'p2', files: [{ id: '1', appProperties: { madregotSessionDate: '2026-10-20' }, permissions: [{ type: 'anyone', role: 'writer' }] }, { id: '2', permissions: [{ type: 'anyone', role: 'writer' }] }] },
    { files: [{ id: '3', permissions: [{ type: 'anyone', role: 'reader' }] }, { id: '4', permissions: [{ type: 'user', role: 'owner' }] }, { id: '5' }] },
  ];
  const drive = { files: { list: async ({ pageToken }: { pageToken?: string }) => ({ data: pages[pageToken ? 1 : 0] }) } };
  expect(await W.countFoldersByAccess(drive as never, 'root')).toEqual({ folders: 5, uploads: 2, uploadsDayFolders: 1, viewOnly: 1, private: 1, unknown: 1 });
});
