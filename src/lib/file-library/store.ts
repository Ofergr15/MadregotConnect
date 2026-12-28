import { randomUUID } from 'node:crypto';
import type { createServerClient } from '@/lib/supabase/server';
import { titleHas } from '@/lib/search/match';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { extOf, HEAD_BYTES, LINK_SECONDS, MAX_BYTES, renamed, cleanName, TYPES, type Preview } from './types';

/**
 * The club's file library (item 136, switch `file_library`, off). Admins only: the routes ask first (./gate).
 * Rows in `file_library_items`, files in the private bucket `file-library` under a random id (supabase/drafts/file_library.NOT-RUN.sql).
 *
 * The trash is a mark on one row. What is inside a folder in the trash has no mark of its own: it is out of sight because the way
 * to it is, and comes back with it. Nothing here deletes a row or a file.
 */

type Db = ReturnType<typeof createServerClient>;
export const ITEMS = 'file_library_items';
export const LOG = 'file_library_log';
export const BUCKET = 'file-library';
const COLS = 'id, kind, parent_id, name, ext, size_bytes, storage_path, state, pinned, created_by, created_at, trashed_at';
/** Most that one search shows. */
export const SEARCH_MAX = 200;

export class NotSetUp extends Error {}
/** Refused, with a code the page has words for. */
export class Refused extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

interface Row {
  id: string; kind: 'folder' | 'file'; parent_id: string | null; name: string; ext: string | null; size_bytes: number | null; storage_path: string | null;
  state: 'pending' | 'ready' | 'refused'; pinned: boolean; created_by: string | null; created_at: string; trashed_at: string | null;
}
export interface Item {
  id: string; kind: 'folder' | 'file'; name: string; ext: string | null; size: number | null; preview: Preview | null; pinned: boolean;
  createdAt: string; by: string | null; trashedAt: string | null;
  /** The folders on the way to it, from the top. In a search and in the trash. */
  where?: string[];
}
export interface Crumb { id: string; name: string }

function sound<T>(r: { data: T; error: unknown }): T {
  if (r.error) throw isMissingTable(r.error) ? new NotSetUp() : r.error;
  return r.data;
}
/** Storage has no code for it, only words. */
export const noBucket = (e: { message?: string } | null) => /bucket not found|related resource does not exist/i.test(e?.message ?? '');
const all = async (page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>) => {
  try { return await fetchAllRows<Row>(page as never); } catch (err) { throw isMissingTable(err) ? new NotSetUp() : err; }
};

/** Every folder, for the way to a thing and whether it is in sight. */
export class Tree {
  private readonly byId: Map<string, Row>;
  constructor(readonly folders: Row[]) { this.byId = new Map(folders.map((f) => [f.id, f])); }
  /** From the top to this folder. Null: it is not there, it or one above it is in the trash, or the way goes round in a circle. */
  way(id: string | null): Crumb[] | null {
    const out: Crumb[] = [];
    const seen = new Set<string>();
    for (let at = id; at; at = this.byId.get(at)!.parent_id) {
      const f = this.byId.get(at);
      if (!f || f.trashed_at || seen.has(at)) return null;
      seen.add(at);
      out.unshift({ id: f.id, name: f.name });
    }
    return out;
  }
}
export const readTree = async (db: Db) => new Tree(await all((from, to) => db.from(ITEMS).select(COLS).eq('kind', 'folder').order('id').range(from, to)));

const byName = (a: Item, b: Item) => Number(b.pinned) - Number(a.pinned) || (a.kind === b.kind ? 0 : a.kind === 'folder' ? -1 : 1)
  || a.name.localeCompare(b.name, 'he', { numeric: true }) || a.id.localeCompare(b.id);

async function toItems(db: Db, rows: Row[], where?: (r: Row) => string[]): Promise<Item[]> {
  const ids = [...new Set(rows.flatMap((r) => (r.created_by ? [r.created_by] : [])))];
  // Who uploaded is a detail: not read, the list is still right.
  const { data } = ids.length ? await db.from('athletes').select('id, name').in('id', ids) : { data: [] };
  const names = new Map(((data ?? []) as Array<{ id: string; name: string | null }>).map((p) => [p.id, p.name]));
  return rows.map((r) => ({
    id: r.id, kind: r.kind, name: r.name, ext: r.ext, size: r.size_bytes, preview: r.ext ? TYPES[r.ext]?.preview ?? null : null, pinned: r.pinned,
    createdAt: r.created_at, by: (r.created_by && names.get(r.created_by)) || null, trashedAt: r.trashed_at, ...(where ? { where: where(r) } : {}),
  }));
}

/** One folder (null = the top). Refuses one that is not in sight. */
export async function listFolder(db: Db, folder: string | null): Promise<{ path: Crumb[]; items: Item[] }> {
  const [tree, rows] = await Promise.all([readTree(db), all((from, to) => {
    const q = db.from(ITEMS).select(COLS).eq('state', 'ready').is('trashed_at', null);
    return (folder ? q.eq('parent_id', folder) : q.is('parent_id', null)).order('id').range(from, to);
  })]);
  const path = tree.way(folder);
  if (!path) throw new Refused(404, 'folder_gone'); // its own word: `not_found` is what a closed library answers
  return { path, items: (await toItems(db, rows)).sort(byName) };
}

/** By a part of the name, in every folder that is in sight. */
export async function search(db: Db, words: string): Promise<{ items: Item[]; more: boolean }> {
  const want = words.normalize('NFC').trim().toLowerCase().slice(0, 100);
  if (!want) return { items: [], more: false };
  const [tree, rows] = await Promise.all([readTree(db), all((from, to) => db.from(ITEMS).select(COLS).eq('state', 'ready').is('trashed_at', null)
    .ilike('name', `%${want.replace(/[\\%_]/g, '\\$&')}%`).order('id').range(from, to))]);
  // Asked again here: a star is a wildcard on the way to the database.
  const hits = rows.filter((r) => titleHas(r.name, want) && tree.way(r.parent_id));
  const items = (await toItems(db, hits, (r) => tree.way(r.parent_id)!.map((c) => c.name))).sort(byName);
  return { items: items.slice(0, SEARCH_MAX), more: items.length > SEARCH_MAX };
}

/** What was put in the trash, the newest first. What is inside such a folder is not listed: it goes with it. */
export async function listTrash(db: Db): Promise<{ items: Item[] }> {
  const [tree, rows] = await Promise.all([readTree(db), all((from, to) => db.from(ITEMS).select(COLS).eq('state', 'ready').not('trashed_at', 'is', null).order('id').range(from, to))]);
  const items = await toItems(db, rows, (r) => tree.way(r.parent_id)?.map((c) => c.name) ?? []);
  return { items: items.sort((a, b) => (b.trashedAt ?? '').localeCompare(a.trashedAt ?? '') || a.id.localeCompare(b.id)) };
}

/** Folders one can move to, each with its whole way. */
export async function listFolders(db: Db): Promise<{ folders: Array<{ id: string; path: Crumb[] }> }> {
  const tree = await readTree(db);
  const key = (p: Crumb[]) => p.map((c) => c.name).join('\u0000');
  return { folders: tree.folders.flatMap((f) => { const path = tree.way(f.id); return path ? [{ id: f.id, path }] : []; }).sort((a, b) => key(a.path).localeCompare(key(b.path), 'he', { numeric: true })) };
}

/** Who changed what. The change is made already: a line that could not be written is said in the log of the server. */
async function note(db: Db, item: string, action: 'folder' | 'upload' | 'refused' | 'rename' | 'move' | 'trash' | 'restore', me: string | null, detail: Record<string, unknown> | null = null): Promise<void> {
  const { error } = await db.from(LOG).insert({ item_id: item, action, by_athlete: me, detail });
  if (error) console.error(`[file-library] ${action} of ${item} by ${me} not in the log:`, (error as { code?: string }).code ?? '');
}

async function inSight(db: Db, folder: string | null): Promise<void> {
  if (folder && !(await readTree(db)).way(folder)) throw new Refused(409, 'folder_gone');
}

export async function makeFolder(db: Db, o: { name: unknown; parent: string | null; me: string | null }): Promise<Item> {
  const name = cleanName(o.name);
  if (!name) throw new Refused(400, 'bad_name');
  await inSight(db, o.parent);
  const row = sound(await db.from(ITEMS).insert({ kind: 'folder', name, parent_id: o.parent, created_by: o.me, pinned: false, state: 'ready' }).select(COLS).single()) as unknown as Row;
  await note(db, row.id, 'folder', o.me, { name });
  return (await toItems(db, [row]))[0];
}

/** A row nobody sees, and one address to send the file to. The path is ours: nothing of the name is in it. */
export async function startUpload(db: Db, o: { name: unknown; size: unknown; parent: string | null; me: string | null }): Promise<{ id: string; url: string; contentType: string }> {
  const name = cleanName(o.name);
  if (!name) throw new Refused(400, 'bad_name');
  const ext = extOf(name);
  if (!ext) throw new Refused(415, 'bad_type');
  if (typeof o.size !== 'number' || !Number.isInteger(o.size) || o.size < 1) throw new Refused(400, 'empty_file');
  if (o.size > MAX_BYTES) throw new Refused(413, 'too_big');
  await inSight(db, o.parent);
  const path = randomUUID();
  const row = sound(await db.from(ITEMS).insert({ kind: 'file', name, ext, parent_id: o.parent, created_by: o.me, storage_path: path, state: 'pending', pinned: false }).select('id').single()) as unknown as { id: string };
  const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(path); // no upsert: the address works for one upload
  if (error || !data) throw noBucket(error) ? new NotSetUp() : error ?? new Error('no upload address');
  return { id: row.id, url: data.signedUrl, contentType: TYPES[ext].mime };
}

async function readRow(db: Db, id: string): Promise<Row> {
  const row = sound(await db.from(ITEMS).select(COLS).eq('id', id).maybeSingle()) as unknown as Row | null;
  if (!row) throw new Refused(404, 'not_found');
  return row;
}

async function sign(db: Db, path: string, download?: string): Promise<string> {
  const { data, error } = await db.storage.from(BUCKET).createSignedUrl(path, LINK_SECONDS);
  if (error || !data) throw noBucket(error) ? new NotSetUp() : error ?? new Error('no link');
  // Not by the client's own `download`: it encodes the name twice, and a Hebrew name arrives as signs.
  return download ? `${data.signedUrl}&download=${encodeURIComponent(download)}` : data.signedUrl;
}

/** The first bytes of what was sent, its whole size, and how storage would serve it. Null: nothing was sent. */
export async function readHead(url: string): Promise<{ head: Uint8Array; size: number; mime: string } | null> {
  const res = await fetch(url, { headers: { Range: `bytes=0-${HEAD_BYTES - 1}` }, cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  if (res.status === 404 || res.status === 400) { await res.body?.cancel(); return null; }
  if (res.status === 416) { await res.body?.cancel(); return { head: new Uint8Array(), size: 0, mime: '' }; } // nothing in it to take a part of
  if (!res.ok || !res.body) { await res.body?.cancel(); throw new Error(`storage answered ${res.status}`); }
  const size = Number(res.status === 206 ? /\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1] : res.headers.get('content-length') ?? undefined); // not said is not zero
  // Only the beginning, also when the range was not kept: a file can be 200 MB.
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let have = 0;
  while (have < HEAD_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); have += value.length;
  }
  await reader.cancel().catch(() => {});
  if (!Number.isSafeInteger(size) || size < have && res.status === 206) throw new Error('storage did not say the size');
  return { head: new Uint8Array(Buffer.concat(parts)).slice(0, HEAD_BYTES), size, mime: (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() };
}

/** Only by who sent it. Shown only from here on: the size and the content are looked at in storage, not taken from the page. Asked twice = the same answer. */
export async function confirmUpload(db: Db, id: string, me: string | null): Promise<Item> {
  const row = await readRow(db, id);
  if (row.kind !== 'file' || row.state === 'refused' || !row.storage_path || !row.ext || !me || row.created_by !== me) throw new Refused(404, 'not_found');
  if (row.state === 'ready') return (await toItems(db, [row]))[0];
  let got: Awaited<ReturnType<typeof readHead>>;
  try { got = await readHead(await sign(db, row.storage_path)); } catch (err) {
    if (/not.?found/i.test((err as Error)?.message ?? '')) got = null; else throw err;
  }
  if (!got) throw new Refused(409, 'not_uploaded');
  const type = TYPES[row.ext];
  const bad = got.size > MAX_BYTES ? 'too_big' : got.size < 1 ? 'empty_file' : got.mime !== type.mime || !type.fits(got.head) ? 'bad_content' : null;
  if (bad) {
    sound(await db.from(ITEMS).update({ state: 'refused', updated_at: new Date().toISOString() }).eq('id', id).eq('state', 'pending'));
    await note(db, id, 'refused', me, { name: row.name, why: bad });
    throw new Refused(422, bad);
  }
  // Its folder went to the trash meanwhile: the file is at the top, not lost with it.
  const parent = (await readTree(db)).way(row.parent_id) ? row.parent_id : null;
  const done = sound(await db.from(ITEMS).update({ state: 'ready', size_bytes: got.size, parent_id: parent, updated_at: new Date().toISOString() }).eq('id', id).eq('state', 'pending').select(COLS)) as unknown as Row[];
  if (!done.length) return confirmedBy(db, id);
  await note(db, id, 'upload', me, { name: row.name, size: got.size });
  return (await toItems(db, done))[0];
}
/** Another request was quicker. */
async function confirmedBy(db: Db, id: string): Promise<Item> {
  const row = await readRow(db, id);
  if (row.state !== 'ready') throw new Refused(404, 'not_found');
  return (await toItems(db, [row]))[0];
}

export type Change = { action: 'rename'; name: unknown } | { action: 'move'; to: string | null } | { action: 'trash' } | { action: 'restore' };

export async function change(db: Db, id: string, o: Change, me: string | null): Promise<{ item: Item; toTop?: true }> {
  const [row, tree] = await Promise.all([readRow(db, id), readTree(db)]);
  if (row.state !== 'ready') throw new Refused(404, 'not_found');
  const at = new Date().toISOString();
  const seen = !row.trashed_at && !!tree.way(row.parent_id);
  if (o.action === 'restore' ? !row.trashed_at : !seen) throw new Refused(409, 'changed');
  if (row.pinned && (o.action === 'move' || o.action === 'trash')) throw new Refused(409, 'pinned');

  const write = async (patch: Record<string, unknown>) => {
    const q = db.from(ITEMS).update({ ...patch, updated_at: at }).eq('id', id);
    const rows = sound(await (o.action === 'restore' ? q.not('trashed_at', 'is', null) : q.is('trashed_at', null)).select(COLS)) as unknown as Row[];
    if (!rows.length) throw new Refused(409, 'changed'); // somebody else was quicker
    return (await toItems(db, rows))[0];
  };

  if (o.action === 'rename') {
    const name = row.kind === 'folder' ? cleanName(o.name) : renamed(o.name, row.ext);
    if (!name) throw new Refused(400, 'bad_name');
    const item = await write({ name });
    await note(db, id, 'rename', me, { from: row.name, to: name });
    return { item };
  }
  if (o.action === 'move') {
    const way = tree.way(o.to);
    if (!way) throw new Refused(409, 'folder_gone');
    if (way.some((c) => c.id === id)) throw new Refused(409, 'into_itself');
    let item = await write({ parent_id: o.to });
    // Two moves at one moment can put two folders into each other, out of everybody's sight: then this one goes to the top.
    const circle = row.kind === 'folder' && !(await readTree(db)).way(id);
    if (circle) item = await write({ parent_id: null });
    await note(db, id, 'move', me, { from: row.parent_id, to: circle ? null : o.to });
    return circle ? { item, toTop: true } : { item };
  }
  if (o.action === 'trash') {
    const item = await write({ trashed_at: at, trashed_by: me });
    await note(db, id, 'trash', me, { name: row.name });
    return { item };
  }
  const toTop = !tree.way(row.parent_id);
  const item = await write({ trashed_at: null, trashed_by: null, ...(toTop ? { parent_id: null } : {}) });
  await note(db, id, 'restore', me, { name: row.name, ...(toTop ? { toTop } : {}) });
  return toTop ? { item, toTop: true } : { item };
}

/** A link that works for ten minutes. To look: only for what the site draws. Everything else is a download under its name. */
export async function linkTo(db: Db, id: string, view: boolean): Promise<{ url: string; seconds: number }> {
  const [row, tree] = await Promise.all([readRow(db, id), readTree(db)]);
  if (row.kind !== 'file' || row.state !== 'ready' || !row.storage_path || row.trashed_at || !tree.way(row.parent_id)) throw new Refused(404, 'not_found');
  if (view && !(row.ext && TYPES[row.ext]?.preview)) throw new Refused(409, 'no_preview');
  return { url: await sign(db, row.storage_path, view ? undefined : row.name), seconds: LINK_SECONDS };
}
