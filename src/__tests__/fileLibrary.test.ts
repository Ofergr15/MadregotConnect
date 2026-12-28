import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** /api/admin/files*: who may, what is seen when, and that nothing is deleted. Storage is a fake: no network. */
type Row = Record<string, any>;
const h = vi.hoisted(() => ({ client: null as any, caller: {} as Record<string, unknown> }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));

import { GET as LIST } from '@/app/api/admin/files/route';
import { GET as FOLDERS, POST as MKDIR } from '@/app/api/admin/files/folders/route';
import { POST as UPLOAD } from '@/app/api/admin/files/upload/route';
import { PATCH } from '@/app/api/admin/files/[id]/route';
import { POST as CONFIRM } from '@/app/api/admin/files/[id]/confirm/route';
import { GET as LINK } from '@/app/api/admin/files/[id]/link/route';
import { Tree } from '@/lib/file-library/store';
import { cleanName, extOf, MAX_BYTES, renamed, TYPES } from '@/lib/file-library/types';

const BRAND = 'f11e0000-0000-4000-8000-000000000001';
const NONE = '00000000-0000-4000-9000-000000000999';
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];
const ITEM = ['id', 'kind', 'parent_id', 'name', 'ext', 'size_bytes', 'storage_path', 'state', 'pinned', 'created_by', 'created_at', 'updated_at', 'trashed_at', 'trashed_by'];
type Stored = { bytes: number[]; mime: string; size?: number; whole?: boolean; unsaid?: boolean };
let mem: ReturnType<typeof createMemoryDb>; let stored: Map<string, Stored>; let failing: string | null; let noBucket: boolean; let signed: any[];

function setUp(without: string[] = []) {
  const schema: Record<string, string[]> = { file_library_items: ITEM, file_library_log: ['id', 'created_at', 'item_id', 'action', 'by_athlete', 'detail'], athletes: ['id', 'name'], feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'created_at', 'updated_at', 'updated_by'] };
  for (const t of without) delete schema[t];
  mem = createMemoryDb({ schema, defaults: { file_library_items: () => ({ parent_id: null, trashed_at: null, pinned: false, state: 'ready' }) }, fail: (q) => (q.table === failing ? { code: '57014', message: 'slow' } : null) });
  mem.tables.feature_enablements.push({ feature: 'file_library', scope_type: 'club', scope_id: '*', enabled: true });
  mem.tables.athletes.push({ id: 'boss', name: 'Boss' });
  mem.tables.file_library_items?.push({ id: BRAND, kind: 'folder', parent_id: null, name: 'Brand', state: 'ready', pinned: true, created_by: null, created_at: '2026-12-27T08:00:00Z', trashed_at: null });
  const gone = { data: null, error: { message: 'Bucket not found' } };
  h.client = Object.assign(Object.create(mem.client as object), { from: (t: string) => (mem.client as any).from(t), storage: { from: (bucket: string) => ({
    createSignedUploadUrl: async (path: string, o?: object) => { signed.push(['put', bucket, path, o]); return noBucket ? gone : { data: { signedUrl: `https://store/put/${path}`, path, token: 't' }, error: null }; },
    createSignedUrl: async (path: string, seconds: number, o?: object) => {
      signed.push(['get', bucket, path, seconds, o]);
      return noBucket ? gone : !stored.has(path) ? { data: null, error: { message: 'Object not found' } } : { data: { signedUrl: `https://store/get/${path}?token=t` }, error: null };
    },
  }) } });
}
beforeEach(() => {
  vi.restoreAllMocks();
  stored = new Map(); failing = null; noBucket = false; signed = [];
  h.caller = { athleteId: 'boss', role: 'admin', roles: ['admin'], isSuperUser: false };
  setUp();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string) => {
    const s = stored.get(url.replace('https://store/get/', '').replace('?token=t', ''));
    if (!s) throw new Error(`a call to the network: ${url}`);
    const size = s.size ?? s.bytes.length;
    if (!size) return new Response(null, { status: 416 });
    return new Response(new Uint8Array(s.bytes), { status: s.whole ? 200 : 206, headers: { 'content-type': s.mime, ...(s.unsaid ? {} : s.whole ? { 'content-length': String(size) } : { 'content-range': `bytes 0-${s.bytes.length - 1}/${size}` }) } });
  });
});

const out = async (r: Response) => ({ status: r.status, body: await r.json() });
const get = async (q = '') => out(await LIST(new Request(`https://x/api/admin/files${q}`)));
const post = (b: unknown) => new Request('https://x', { method: 'POST', body: JSON.stringify(b) });
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const mkdir = async (name: string, parentId?: string) => (await out(await MKDIR(post({ name, parentId })))).body.item as Row;
const start = async (name: string, over: Row = {}) => out(await UPLOAD(post({ name, size: 11, ...over })));
const confirm = async (id: string) => out(await CONFIRM(post({}), at(id)));
const patch = async (id: string, b: unknown) => out(await PATCH(new Request('https://x', { method: 'PATCH', body: JSON.stringify(b) }), at(id)));
const link = async (id: string, q = '') => out(await LINK(new Request(`https://x/l${q}`), at(id)));
const row = (id: string) => mem.tables.file_library_items.find((r) => r.id === id)!;
const names = (r: { body: Row }) => r.body.items.map((i: Row) => i.name);
const log = () => mem.tables.file_library_log.map((l) => l.action);
/** Sent and confirmed. */
async function add(name: string, parentId?: string, bytes = PNG): Promise<string> {
  const { body } = await start(name, { parentId });
  stored.set(row(body.id).storage_path, { bytes, mime: body.contentType });
  expect((await confirm(body.id)).status).toBe(200);
  return body.id;
}
const everyRoute = () => Promise.all([get(), get('?q=a'), get('?trash=1'), FOLDERS(new Request('https://x')).then(out), MKDIR(post({ name: 'a' })).then(out), start('a.png'), confirm(BRAND), patch(BRAND, { action: 'rename', name: 'x' }), link(BRAND)]);

describe('who may', () => {
  it.each([['a coach', { athleteId: 'c', role: 'coach', roles: ['coach'], isStaff: true }], ['a member', { athleteId: 'm', role: 'athlete', roles: [] }]])('%s: 403 on every route, nothing read', async (_n, who) => {
    h.caller = who;
    for (const r of await everyRoute()) expect(r.status).toBe(403);
    expect(mem.log.filter((q) => q.table.startsWith('file_library'))).toEqual([]);
  });
  it('off: 404 on every route; the switch not read: 503', async () => {
    mem.tables.feature_enablements.length = 0;
    for (const r of await everyRoute()) expect(r).toMatchObject({ status: 404, body: { code: 'not_found' } }); // not a word of a folder
    failing = 'feature_enablements';
    for (const r of await everyRoute()) expect(r.status).toBe(503);
    expect(mem.log.filter((q) => q.table.startsWith('file_library'))).toEqual([]);
  });
  it('viewing as somebody: no write', async () => {
    h.caller = { ...h.caller, viewingAsBy: 'boss' };
    for (const r of [await start('a.png'), await confirm(BRAND), await patch(BRAND, { action: 'rename', name: 'x' }), await out(await MKDIR(post({ name: 'a' })))]) expect(r).toMatchObject({ status: 403, body: { code: 'view_as_read_only' } });
    expect(row(BRAND).name).toBe('Brand');
  });
});

describe('not set up, not read', () => {
  it('no table: said on every route, never an empty library', async () => {
    setUp(['file_library_items', 'file_library_log']);
    for (const r of await everyRoute()) expect(r).toMatchObject({ status: 503, body: { code: 'not_set_up' } });
  });
  it('no bucket: said when a file is sent or opened', async () => {
    const id = await add('a.png'); noBucket = true;
    expect(await start('b.png')).toMatchObject({ status: 503, body: { code: 'not_set_up' } });
    expect(await link(id)).toMatchObject({ status: 503, body: { code: 'not_set_up' } });
  });
  it('a failed read: 503 without that word', async () => {
    failing = 'file_library_items';
    const r = await get();
    expect(r.status).toBe(503); expect(r.body.code).not.toBe('not_set_up'); expect(r.body.items).toBeUndefined();
  });
});

describe('sending a file', () => {
  it('nobody sees it before it is confirmed; the path has nothing of its name', async () => {
    const { status, body } = await start('../Logo gold.PNG', { parentId: BRAND });
    expect(status).toBe(200); expect(body.contentType).toBe('image/png');
    const r = row(body.id);
    expect(r).toMatchObject({ state: 'pending', name: '..-Logo gold.PNG', ext: 'png' }); expect(r.storage_path).toMatch(/^[0-9a-f-]{36}$/);
    expect(signed).toEqual([['put', 'file-library', r.storage_path, undefined]]); // no upsert
    expect(names(await get(`?folder=${BRAND}`))).toEqual([]); expect(names(await get('?q=logo'))).toEqual([]); expect(names(await get('?trash=1'))).toEqual([]);
    expect((await link(body.id)).status).toBe(404); expect((await patch(body.id, { action: 'trash' })).status).toBe(404);
    expect(await confirm(body.id)).toMatchObject({ status: 409, body: { code: 'not_uploaded' } });
    stored.set(r.storage_path, { bytes: PNG, mime: 'image/png', size: 5000 });
    expect(await confirm(body.id)).toMatchObject({ status: 200, body: { item: { size: 5000, preview: 'image', by: 'Boss' } } });
    expect((await confirm(body.id)).status).toBe(200); // asked twice
    expect(names(await get(`?folder=${BRAND}`))).toEqual(['..-Logo gold.PNG']);
    expect(log()).toEqual(['upload']);
  });
  it.each([
    ['not what its name says', { bytes: [...Buffer.from('<html><script>')], mime: 'image/png' }, 'bad_content'],
    ['served as something else', { bytes: PNG, mime: 'text/html' }, 'bad_content'],
    ['too big', { bytes: PNG, mime: 'image/png', size: MAX_BYTES + 1 }, 'too_big'],
    ['too big, the range not kept', { bytes: PNG, mime: 'image/png', size: MAX_BYTES + 1, whole: true }, 'too_big'],
    ['empty', { bytes: [], mime: 'image/png' }, 'empty_file'],
  ])('%s: refused, never shown, and kept', async (_n, file, code) => {
    const { body } = await start('a.png');
    stored.set(row(body.id).storage_path, file);
    expect(await confirm(body.id)).toMatchObject({ status: 422, body: { code } });
    expect(row(body.id).state).toBe('refused'); expect((await confirm(body.id)).status).toBe(404);
    expect(names(await get())).toEqual(['Brand']); expect(log()).toEqual(['refused']);
  });
  it.each([['a.exe', {}, 415, 'bad_type'], ['noending', {}, 415, 'bad_type'], ['a.png', { size: MAX_BYTES + 1 }, 413, 'too_big'], ['a.png', { size: 0 }, 400, 'empty_file'], ['  ', {}, 400, 'bad_name'], ['a.png', { parentId: NONE }, 409, 'folder_gone']])('%s %o: no address', async (name, over, status, code) => {
    expect(await start(name, over)).toMatchObject({ status, body: { code } });
    expect(signed).toEqual([]);
  });
  it('only who sent it confirms it', async () => {
    const { body } = await start('a.png'); stored.set(row(body.id).storage_path, { bytes: PNG, mime: 'image/png' });
    for (const athleteId of ['other', null]) { h.caller = { ...h.caller, athleteId }; expect((await confirm(body.id)).status).toBe(404); }
    expect(row(body.id).state).toBe('pending');
    h.caller = { ...h.caller, athleteId: 'boss' }; expect((await confirm(body.id)).status).toBe(200);
  });
  it.each([[true], [false]])('storage does not say the size (whole: %s): not refused as empty, asked again later', async (whole) => {
    const { body } = await start('a.png'); const s: Stored = { bytes: PNG, mime: 'image/png', whole, unsaid: true };
    stored.set(row(body.id).storage_path, s);
    expect((await confirm(body.id)).status).toBe(503); expect(row(body.id).state).toBe('pending');
    s.unsaid = false; expect((await confirm(body.id)).status).toBe(200);
  });
  it('its folder went to the trash meanwhile: at the top', async () => {
    const f = await mkdir('Old'); const { body } = await start('a.png', { parentId: f.id });
    stored.set(row(body.id).storage_path, { bytes: PNG, mime: 'image/png' });
    await patch(f.id, { action: 'trash' });
    await confirm(body.id);
    expect(names(await get())).toEqual(['Brand', 'a.png']);
  });
});

describe('links', () => {
  it('ten minutes; to look only at what the site draws, the rest is a download under its name', async () => {
    const png = await add('a.png'); const svg = await add('a.svg', undefined, [...Buffer.from('<svg onload="x()">')]);
    signed = [];
    expect((await link(png, '?view=1')).body.seconds).toBe(600);
    expect((await link(png)).body.url).toBe(`https://store/get/${row(png).storage_path}?token=t&download=a.png`);
    expect(signed.map((s) => s.slice(3))).toEqual([[600, undefined], [600, undefined]]); // the client's own `download` encodes twice
    expect(await link(svg, '?view=1')).toMatchObject({ status: 409, body: { code: 'no_preview' } });
    expect((await link(svg)).status).toBe(200);
    expect(row(svg).ext && TYPES.svg.mime).toBe('application/octet-stream');
  });
  it('a Hebrew name with a space, a sign and a percent arrives as it is', async () => {
    const name = '\u05dc\u05d5\u05d2\u05d5 \u05d6\u05d4\u05d1 & 50%.png';
    const { url } = (await link(await add(name))).body;
    expect(url).toContain('&download=%D7%9C%D7%95%D7%92%D7%95%20%D7%96%D7%94%D7%91%20%26%2050%25.png');
    expect(new URL(url).searchParams.get('download')).toBe(name); expect(new URL(url).searchParams.get('token')).toBe('t');
  });
  it('a file in the trash, or in a folder there: no link', async () => {
    const f = await mkdir('Old'); const id = await add('a.png', f.id);
    await patch(f.id, { action: 'trash' });
    expect((await link(id)).status).toBe(404);
  });
});

describe('changes', () => {
  it('the trash is a mark; what is inside goes and comes back with its folder; nothing is deleted', async () => {
    const f = await mkdir('Old'); const inner = await mkdir('In', f.id); const id = await add('a.png', inner.id);
    await patch(f.id, { action: 'trash' });
    expect(names(await get())).toEqual(['Brand']); expect(names(await get('?q=a.png'))).toEqual([]); expect(await get(`?folder=${inner.id}`)).toMatchObject({ status: 404, body: { code: 'folder_gone' } });
    expect(names(await get('?trash=1'))).toEqual(['Old']);
    expect((await out(await FOLDERS(new Request('https://x')))).body.folders.map((x: Row) => x.id)).toEqual([BRAND]);
    expect(await patch(id, { action: 'rename', name: 'b' })).toMatchObject({ status: 409, body: { code: 'changed' } });
    expect((await patch(f.id, { action: 'restore' })).body.toTop).toBeUndefined();
    expect(names(await get(`?folder=${inner.id}`))).toEqual(['a.png']);
    expect((await get(`?folder=${inner.id}`)).body.path.map((c: Row) => c.name)).toEqual(['Old', 'In']);
    expect(mem.log.some((q) => q.op === 'delete')).toBe(false);
    expect(log()).toEqual(['folder', 'folder', 'upload', 'trash', 'restore']);
  });
  it('back while its folder is still in the trash: at the top', async () => {
    const f = await mkdir('Old'); const id = await add('a.png', f.id);
    await patch(id, { action: 'trash' }); await patch(f.id, { action: 'trash' });
    expect((await patch(id, { action: 'restore' })).body.toTop).toBe(true);
    expect(names(await get())).toEqual(['Brand', 'a.png']);
    expect((await patch(id, { action: 'restore' })).body.code).toBe('changed');
  });
  it('a move: not into itself or what is in it, not to a folder that is gone', async () => {
    const a = await mkdir('A'); const b = await mkdir('B', a.id);
    for (const to of [a.id, b.id]) expect(await patch(a.id, { action: 'move', to })).toMatchObject({ status: 409, body: { code: 'into_itself' } });
    expect((await patch(a.id, { action: 'move', to: NONE })).body.code).toBe('folder_gone');
    expect((await patch(b.id, { action: 'move', to: null })).status).toBe(200);
    expect(names(await get())).toEqual(['Brand', 'A', 'B']);
    expect((await patch(a.id, { action: 'move' })).status).toBe(400);
  });
  it('two folders moved into each other at one moment: seen at the top, not lost', async () => {
    const a = await mkdir('A'); const b = await mkdir('B');
    const [one, two] = await Promise.all([patch(a.id, { action: 'move', to: b.id }), patch(b.id, { action: 'move', to: a.id })]);
    expect(one.body.toTop || two.body.toTop).toBe(true);
    const seen = (await out(await FOLDERS(new Request('https://x')))).body.folders.map((x: Row) => x.id);
    expect(seen).toEqual(expect.arrayContaining([a.id, b.id]));
  });
  it('the brand folder: a new name, but not moved and not in the trash', async () => {
    const f = await mkdir('A');
    for (const b of [{ action: 'trash' }, { action: 'move', to: f.id }]) expect(await patch(BRAND, b)).toMatchObject({ status: 409, body: { code: 'pinned' } });
    expect((await patch(BRAND, { action: 'rename', name: 'Logos' })).body.item).toMatchObject({ name: 'Logos', pinned: true });
  });
  it('a file keeps its ending', async () => {
    const id = await add('a.png');
    expect((await patch(id, { action: 'rename', name: 'b.html' })).body.item.name).toBe('b.html.png');
    expect((await patch(id, { action: 'rename', name: '.png' })).status).toBe(400);
  });
  it('the line in the log fails: the change stands, and it is said', async () => {
    failing = 'file_library_log';
    expect((await out(await MKDIR(post({ name: 'A' })))).status).toBe(200);
    expect(console.error).toHaveBeenCalled();
  });
  it('bad asks', async () => {
    for (const r of [await patch(BRAND, { action: 'delete' }), await patch(BRAND, {}), await get('?folder=x')]) expect(r.status).toBe(400);
    for (const r of [await patch('x', { action: 'trash' }), await patch(NONE, { action: 'trash' }), await get(`?folder=${NONE}`), await link('x'), await confirm('x')]) expect(r.status).toBe(404);
  });
});

describe('search and the tree', () => {
  it('a part of the name, in every folder, with the way; signs are signs', async () => {
    await add('50%_off.png', BRAND); await add('plain.png');
    const r = await get(`?q=${encodeURIComponent('%_')}`);
    expect(names(r)).toEqual(['50%_off.png']); expect(r.body.items[0].where).toEqual(['Brand']); expect(r.body.more).toBe(false);
    expect(names(await get('?q=*'))).toEqual([]); expect(names(await get('?q=PLAIN'))).toEqual(['plain.png']); expect(names(await get('?q=%20'))).toEqual([]);
  });
  it('a circle is not a way', () => {
    const f = (id: string, parent_id: string | null) => ({ id, parent_id, name: id, trashed_at: null }) as never;
    const t = new Tree([f('a', 'b'), f('b', 'a'), f('c', null)]);
    expect(t.way('a')).toBeNull(); expect(t.way('c')).toEqual([{ id: 'c', name: 'c' }]); expect(t.way(null)).toEqual([]);
  });
});

describe('names and types', () => {
  it('names', () => {
    expect(cleanName('a\u202egnp.exe')).toBe('agnp.exe'); expect(cleanName('a/b\\c')).toBe('a-b-c'); expect(cleanName('..')).toBeNull(); expect(cleanName('x'.repeat(201))).toBeNull(); expect(cleanName(5)).toBeNull();
    expect(extOf('a.constructor')).toBeNull(); expect(extOf('a.PDF')).toBe('pdf'); expect(renamed('x.PNG', 'png')).toBe('x.PNG');
  });
  it('only images, PDF and video are drawn; code never has a type of its own', () => {
    for (const [ext, t] of Object.entries(TYPES)) expect(t.preview === null, ext).toBe(t.mime === 'application/octet-stream');
    for (const ext of ['svg', 'html', 'htm']) expect(TYPES[ext].preview).toBeNull();
    const b = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));
    expect(TYPES.pdf.fits(b('%PDF-1.7'))).toBe(true); expect(TYPES.pdf.fits(b('<html>'))).toBe(false);
    expect(TYPES.mp4.fits(b('\0\0\0\x20ftypisom'))).toBe(true); expect(TYPES.mp4.fits(b('\0\0\0\x20ftypavif'))).toBe(false); expect(TYPES.docx.fits(b('PK\x03\x04'))).toBe(true);
  });
});

describe('what is written when something fails', () => {
  it('the code of the error, and nothing that it says', async () => {
    const { trouble } = await import('@/lib/file-library/gate');
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = trouble('admin/files', { code: '57014', message: 'words of a file', details: 'its name' });
    expect([res.status, said.mock.calls]).toEqual([503, [['admin/files failed:', '57014']]]);
  });
});
