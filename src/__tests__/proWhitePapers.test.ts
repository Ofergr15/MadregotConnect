import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_FILE_BYTES, sectionPosition, classifyUpload, looksLikePdf, isPaperPath, paperOut, parseLimit, parseMeta, publishAudiences, publishersFrom, readableAudiences,
} from '@/lib/pro/white-papers';

/**
 * Owner item 21 — white papers in the "מקצועי" tab: the upload rules (type, PDF signature, size, title),
 * the auth matrix of GET / POST / DELETE /api/pro/white-papers, flag off → 404, the audience line
 * (academy items only for academy members and staff), the mark (nothing but a published paper), under-21, private files through signed links, and the clean
 * answers before migration 421.
 */
type Row = Record<string, unknown>;
let caller: Record<string, unknown> | null = null;
let flagOn = true;
let pdfOn = true;
let missing = false;
let athletesFail = false;
let tables: Record<string, Row[]> = {};
const inserts: Row[] = [];
const deletes: string[] = [];
const uploads: Array<{ path: string; type: string; bytes: number }> = [];
const removed: string[] = [];
let sharpFails = false;
/** What was PUT straight to storage, by path. `size` stands in for a big file. */
let sent: Record<string, { bytes: Uint8Array; size?: number; at?: string }> = {};
let uploadFails = false;
/** The pictures that are in storage, by path. Signing a name with no file answers without a link, as storage does. */
let covers: string[] = [];

const missingCol = { code: '42703', message: 'column content_items.category does not exist' };
function builder(table: string) {
  const eqs: Array<[string, unknown]> = [];
  const ins: Array<[string, unknown[]]> = [];
  let op: 'select' | 'delete' = 'select';
  let inserted: Row | null = null;
  const b: Record<string, unknown> = {};
  const err = () => (table === 'content_items' && missing ? missingCol : table === 'athletes' && athletesFail && !cols.includes('is_youth') ? { code: '57014', message: 'timeout' } : null);
  let cols = '';
  const rows = () => (tables[table] || []).filter((r) => eqs.every(([c, v]) => r[c] === v) && ins.every(([c, vs]) => vs.includes(r[c])));
  b.select = (c?: string) => { cols = c ?? ''; return b; };
  b.eq = (c: string, v: unknown) => { eqs.push([c, v]); return b; };
  b.in = (c: string, vs: unknown[]) => { ins.push([c, vs]); return b; };
  b.order = () => b;
  b.limit = () => b;
  b.insert = (row: Row) => { inserted = { ...row, created_at: '2026-12-14T10:00:00Z' }; if (!err()) inserts.push(row); return b; };
  b.delete = () => { op = 'delete'; return b; };
  b.single = () => Promise.resolve(err() ? { data: null, error: err() } : { data: inserted, error: null });
  b.maybeSingle = () => Promise.resolve(err() ? { data: null, error: err() } : { data: rows()[0] ?? null, error: null });
  b.then = (ok: (v: unknown) => unknown) => {
    if (op === 'delete') { deletes.push(String(eqs.find(([c]) => c === 'id')?.[1])); return Promise.resolve({ error: null }).then(ok); }
    return Promise.resolve(err() ? { data: null, error: err() } : { data: rows(), error: null }).then(ok);
  };
  return b;
}
const storage = {
  from: () => ({
    upload: async (path: string, buf: Buffer, o: { contentType: string }) => { if (uploadFails) return { error: { message: 'storage down' } }; uploads.push({ path, type: o.contentType, bytes: buf.length }); return { error: null }; },
    remove: async (paths: string[]) => { removed.push(...paths); for (const p of paths) delete sent[p]; return { error: null }; },
    createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://signed/${path}` }, error: null }),
    createSignedUploadUrl: async (path: string) => (missing ? { data: null, error: { message: 'Bucket not found' } } : { data: { signedUrl: `https://put/${path}` }, error: null }),
    list: async (folder: string, o: { search?: string }) => ({
      data: Object.entries(sent).filter(([p]) => p.startsWith(`${folder}/`) && p.includes(o.search ?? ''))
        .map(([p, f]) => ({ name: p.slice(folder.length + 1), created_at: f.at ?? new Date().toISOString(), metadata: { size: f.size ?? f.bytes.length } })), error: null,
    }),
    download: async (path: string) => ({ data: new Blob([sent[path].bytes as BlobPart]), error: null }),
    createSignedUrls: async (paths: string[]) => ({ data: paths.map((p) => (p.startsWith('white-papers-covers/') && !covers.includes(p)
      ? { path: p, signedUrl: null, error: 'Either the object does not exist or you do not have access to it' } : { path: p, signedUrl: `https://signed/${p}`, error: null })), error: null }),
  }),
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t), storage }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => caller
    ? { denied: null, caller }
    : { denied: Response.json({ error: 'auth' }, { status: 401 }), caller: null },
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => (k === 'pro_white_papers_pdf' ? pdfOn : k === 'native_white_papers' && flagOn) }));
vi.mock('@/lib/academy/pairing-server', () => ({
  isAcademyManager: (c: { isSuperUser?: boolean; roles?: string[] }) => !!c.isSuperUser || !!c.roles?.includes('academy_manager'),
}));
vi.mock('sharp', () => ({
  default: () => {
    const chain = {
      rotate: () => chain, resize: () => chain, webp: () => chain,
      toBuffer: async () => { if (sharpFails) throw new Error('bad image'); return Buffer.from('webp-bytes'); },
    };
    return chain;
  },
}));

const admin = { isStaff: true, isSuperUser: false, role: 'admin', roles: ['admin'], athleteId: 'adm' };
const staff = { isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'], athleteId: 'dan' };
const manager = { isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner', 'academy_manager'], athleteId: 'mgr' };
const runner = { isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'], athleteId: 'r1' };
const trainee = { isStaff: false, isSuperUser: false, role: 'academy_user', roles: ['academy_user'], athleteId: 't1' };

const ID_CLUB = '11111111-1111-4111-8111-111111111111';
const ID_ACAD = '22222222-2222-4222-8222-222222222222';
const ID_OTHER = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  caller = runner; flagOn = true; pdfOn = true; missing = false; athletesFail = false; sharpFails = false; sent = {}; uploadFails = false; covers = [];
  inserts.length = 0; deletes.length = 0; uploads.length = 0; removed.length = 0;
  tables = {
    athletes: [
      { id: 'r1', coach_id: 'COACH', is_academy: false },
      { id: 't1', coach_id: 'COACH', is_academy: true },
      { id: 'mgr', coach_id: 'COACH', is_academy: false },
      { id: 'y1', coach_id: 'COACH', is_academy: true, is_youth: true },
    ],
    app_settings: [],
    content_items: [
      { id: ID_CLUB, title: 'סיכום הרצאת תזונה', body: null, audience: 'club', category: 'white_paper', kind: 'content', file_path: 'white-papers/aaaaaaaa-0000-4000-8000-000000000001.pdf', file_mime: 'application/pdf', file_bytes: 1200, created_at: '2026-12-13T10:00:00Z' },
      { id: ID_ACAD, title: 'פוסטר קצבים', body: 'לתלות במקרר', audience: 'academy', category: 'white_paper', kind: 'content', file_path: 'white-papers/bbbbbbbb-0000-4000-8000-000000000002.webp', file_mime: 'image/webp', file_bytes: 900, created_at: '2026-12-12T10:00:00Z' },
      { id: ID_OTHER, title: 'זום', audience: 'club', category: null, kind: 'zoom', file_path: null, created_at: '2026-12-11T10:00:00Z' },
    ],
  };
});
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<typeof import('@/lib/constants')>()), COACH_ID: 'COACH' }));

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function form(fields: Record<string, string>, file?: { bytes: Uint8Array; type: string; name?: string }) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  if (file) f.set('file', new File([file.bytes as BlobPart], file.name ?? 'x', { type: file.type }));
  return new Request('http://x/api/pro/white-papers', { method: 'POST', body: f });
}
const get = (qs = '') => new Request(`http://x/api/pro/white-papers${qs}`);
const del = (id: string) => [new Request(`http://x/api/pro/white-papers/${id}`, { method: 'DELETE' }), { params: Promise.resolve({ id }) }] as const;

const openToStaff = () => { tables.app_settings = [{ key: 'pro_white_papers_publishers', value: 'staff' }]; };

async function routes() {
  return { list: await import('@/app/api/pro/white-papers/route'), one: await import('@/app/api/pro/white-papers/[id]/route') };
}

describe('upload rules (pure)', () => {
  it('a PDF must carry the %PDF- signature', () => {
    expect(looksLikePdf(PDF)).toBe(true);
    expect(looksLikePdf(PNG)).toBe(false);
    expect(classifyUpload('application/pdf', 100, PDF)).toEqual({ ok: true, kind: 'pdf' });
    expect(classifyUpload('application/pdf', 100, PNG).ok).toBe(false);
  });
  it('images by type; anything else, empty or over 15 MB is refused', () => {
    expect(classifyUpload('image/jpeg', 100, PNG)).toEqual({ ok: true, kind: 'image' });
    expect(classifyUpload('image/heic', 100, PNG)).toEqual({ ok: true, kind: 'image' });
    expect(classifyUpload('image/gif', 100, PNG).ok).toBe(false);
    expect(classifyUpload('text/html', 100, PDF).ok).toBe(false);
    expect(classifyUpload('application/pdf', 0, PDF).ok).toBe(false);
    expect(classifyUpload('application/pdf', MAX_FILE_BYTES + 1, PDF).ok).toBe(false);
    expect(classifyUpload('application/pdf', MAX_FILE_BYTES, PDF).ok).toBe(true);
  });
  it('title 1–200 (characters, not bytes), body ≤ 5000, audience club | academy (default academy, owner 15.12)', () => {
    expect(parseMeta({ title: '  סיכום  ' })).toEqual({ ok: true, meta: { title: 'סיכום', body: null, audience: 'academy' } });
    expect(parseMeta({ title: '' }).ok).toBe(false);
    expect(parseMeta({ title: 'א'.repeat(200) }).ok).toBe(true);
    expect(parseMeta({ title: 'א'.repeat(201) }).ok).toBe(false);
    expect(parseMeta({ title: 'x', body: 'b'.repeat(5001) }).ok).toBe(false);
    expect(parseMeta({ title: 'x', audience: 'pack' }).ok).toBe(false);
    expect(parseMeta({ title: 'x', audience: 'academy' })).toMatchObject({ ok: true, meta: { audience: 'academy' } });
  });
  it('who publishes and who reads what', () => {
    const who = (isAdmin: boolean, isStaff: boolean, isManager: boolean) => ({ isAdmin, isStaff, isManager });
    expect(publishAudiences(who(true, true, true), 'admin')).toEqual(['club', 'academy']);
    expect(publishAudiences(who(false, true, false), 'admin')).toEqual([]);
    expect(publishAudiences(who(false, false, true), 'admin')).toEqual([]);
    expect(publishAudiences(who(false, true, false), 'staff')).toEqual(['club', 'academy']);
    expect(publishAudiences(who(false, false, true), 'staff')).toEqual(['academy']);
    expect(publishAudiences(who(false, false, false), 'staff')).toEqual([]);
    for (const v of [null, undefined, '', 'everyone', 5]) expect(publishersFrom(v)).toBe('admin');
    expect(publishersFrom(' staff ')).toBe('staff');
    expect(readableAudiences({ isStaff: false, isManager: false, isAcademy: false })).toEqual(['club']);
    expect(readableAudiences({ isStaff: false, isManager: false, isAcademy: true })).toEqual(['club', 'academy']);
    expect(readableAudiences({ isStaff: true, isManager: false, isAcademy: false })).toEqual(['club', 'academy']);
  });
  it('only a file this route wrote is signed', () => {
    expect(isPaperPath('white-papers/aaaaaaaa-0000-4000-8000-000000000001.pdf')).toBe(true);
    for (const p of [null, '', 'other/x.pdf', 'white-papers/../secret.pdf', 'white-papers/a.pdf']) expect(isPaperPath(p)).toBe(false);
  });
  it('limit 1–100, default 50; the out shape', () => {
    expect(parseLimit(null)).toBe(50);
    expect(parseLimit('100')).toBe(100);
    expect(parseLimit('0')).toBeNull();
    expect(parseLimit('abc')).toBeNull();
    const out = paperOut({ id: 'a', title: 't', audience: 'club', file_path: 'p', file_mime: 'application/pdf', file_bytes: 5, created_at: 'c' }, 'https://s', 0);
    expect(out).toEqual({ id: 'a', title: 't', body: null, audience: 'club', kind: 'pdf', mime: 'application/pdf', bytes: 5, url: 'https://s', urlExpiresAt: new Date(600_000).toISOString(), createdAt: 'c', cover: null });
  });
});

describe('GET /api/pro/white-papers', () => {
  it('PDF items only with pro_white_papers_pdf; posters always', async () => {
    const { list } = await routes();
    caller = staff; pdfOn = false;
    const j = await (await list.GET(get())).json();
    expect(j.items.map((i: { id: string }) => i.id)).toEqual([ID_ACAD]);
  });
  it('section.position: app_settings pro_white_papers_position, default last', async () => {
    const { list } = await routes();
    expect((await (await list.GET(get())).json()).section).toEqual({ position: 'last' });
    tables.app_settings = [{ key: 'pro_white_papers_position', value: 'first' }];
    expect((await (await list.GET(get())).json()).section).toEqual({ position: 'first' });
    expect(sectionPosition('middle')).toBe('last');
    expect(sectionPosition(null)).toBe('last');
  });
  it('no session → 401; flag off → 404 feature_off', async () => {
    const { list } = await routes();
    caller = null;
    expect((await list.GET(get())).status).toBe(401);
    caller = runner; flagOn = false;
    const res = await list.GET(get());
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('feature_off');
  });
  it('a club member gets club white papers only, with signed links; never other content items', async () => {
    const { list } = await routes();
    const res = await list.GET(get());
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.available).toBe(true);
    expect(j.items.map((i: { id: string }) => i.id)).toEqual([ID_CLUB]);
    expect(j.items[0]).toMatchObject({ kind: 'pdf', url: 'https://signed/white-papers/aaaaaaaa-0000-4000-8000-000000000001.pdf' });
  });
  it('no staff item is ever returned: zoom, one-pager, protocol, whatever the audience or a stray mark', async () => {
    const { list } = await routes();
    const base = { title: 'פנימי', body: null, created_at: '2026-12-15T10:00:00Z', file_mime: 'image/webp', file_bytes: 1 };
    tables.content_items.push(
      { ...base, id: 's1', kind: 'content', audience: 'club', category: null, file_path: 'white-papers/cccccccc-0000-4000-8000-000000000003.webp' },
      { ...base, id: 's2', kind: 'zoom', audience: 'club', category: 'white_paper', file_path: 'white-papers/cccccccc-0000-4000-8000-000000000003.webp' },
      { ...base, id: 's3', kind: 'content', audience: 'pack', category: 'white_paper', file_path: 'white-papers/cccccccc-0000-4000-8000-000000000003.webp' },
      { ...base, id: 's4', kind: 'content', audience: 'club', category: 'white_paper', file_path: 'staff/protocol.pdf' },
    );
    for (const c of [runner, trainee, staff, admin]) {
      caller = c;
      const text = await (await list.GET(get())).text();
      expect(text).not.toContain('פנימי');
      expect(text).not.toContain('file_path');
    }
  });
  it('a member under 21 gets the same 404 as off, and a caller who is not known too', async () => {
    const { list } = await routes();
    for (const who of [{ athleteId: 'y1' }, { role: 'u21', roles: ['u21'] }, { athleteId: 'nobody' }, { athleteId: null }]) {
      caller = { ...trainee, ...who };
      const res = await list.GET(get());
      expect([res.status, (await res.json()).code]).toEqual([404, 'feature_off']);
    }
  });
  it('the academy mark was not read: an error, not a shorter list', async () => {
    const { list } = await routes();
    caller = trainee; athletesFail = true;
    expect((await list.GET(get())).status).toBe(500);
  });
  it('publishTo: where the caller may publish', async () => {
    const { list } = await routes();
    const to = async (c: Record<string, unknown>) => { caller = c; return (await (await list.GET(get())).json()).publishTo; };
    expect(await to(admin)).toEqual(['club', 'academy']);
    expect(await to({ ...admin, viewingAsBy: 'x' })).toEqual([]);
    for (const c of [staff, manager, runner]) expect(await to(c)).toEqual([]);
    openToStaff();
    expect(await to(staff)).toEqual(['club', 'academy']);
    expect(await to(manager)).toEqual(['academy']);
    expect(await to(runner)).toEqual([]);
  });
  it('an academy member, staff and the academy manager also get academy items', async () => {
    const { list } = await routes();
    for (const c of [trainee, staff, manager]) {
      caller = c;
      const j = await (await list.GET(get())).json();
      expect(j.items.map((i: { id: string }) => i.id).sort()).toEqual([ID_CLUB, ID_ACAD].sort());
    }
  });
  it('bad limit → 400; before migration 421 → available: false', async () => {
    const { list } = await routes();
    expect((await list.GET(get('?limit=500'))).status).toBe(400);
    missing = true;
    expect(await (await list.GET(get())).json()).toEqual({ available: false, section: { position: 'last' }, publishTo: [], items: [] });
  });
});

describe('POST /api/pro/white-papers', () => {
  it('no session 401; a member or an academy trainee 403 staff_required; flag off 404', async () => {
    const { list } = await routes();
    caller = null;
    expect((await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(401);
    for (const c of [runner, trainee]) {
      caller = c;
      const res = await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'application/pdf' }));
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe('staff_required');
    }
    caller = admin; flagOn = false;
    expect((await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(404);
    expect(uploads).toHaveLength(0);
  });
  it('a coach and the academy manager publish and delete nothing until the setting says staff', async () => {
    const { list, one } = await routes();
    for (const c of [staff, manager]) {
      caller = c;
      expect((await list.POST(form({ title: 'x' }, { bytes: PNG, type: 'image/png' }))).status).toBe(403);
      expect((await one.DELETE(...del(ID_ACAD))).status).toBe(403);
    }
    expect([uploads.length, inserts.length, deletes.length]).toEqual([0, 0, 0]);
    openToStaff(); caller = staff;
    expect((await list.POST(form({ title: 'x', audience: 'club' }, { bytes: PNG, type: 'image/png' }))).status).toBe(201);
  });
  it('viewing-as is read-only', async () => {
    const { list } = await routes();
    caller = { ...admin, viewingAsBy: 'admin' };
    expect((await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(403);
  });
  it('an admin uploads a PDF: stored as is in the private bucket, a white_paper content item', async () => {
    const { list } = await routes();
    caller = admin;
    const res = await list.POST(form({ title: 'סיכום הרצאה', body: 'עם דן' }, { bytes: PDF, type: 'application/pdf' }));
    expect(res.status).toBe(201);
    expect(uploads[0]).toMatchObject({ type: 'application/pdf', bytes: PDF.length });
    expect(uploads[0].path).toMatch(/^white-papers\/[0-9a-f-]{36}\.pdf$/);
    expect(inserts[0]).toMatchObject({ kind: 'content', category: 'white_paper', audience: 'academy', title: 'סיכום הרצאה', file_mime: 'application/pdf', created_by: 'adm' });
    const j = await res.json();
    expect(j.item).toMatchObject({ kind: 'pdf', audience: 'academy', url: `https://signed/${uploads[0].path}` });
  });
  it('a PDF needs pro_white_papers_pdf: off → 400 pdf_off, nothing uploaded; an image still goes', async () => {
    const { list } = await routes();
    caller = admin; pdfOn = false;
    const res = await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'application/pdf' }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('pdf_off');
    expect(uploads).toHaveLength(0);
    expect((await list.POST(form({ title: 'x' }, { bytes: PNG, type: 'image/png' }))).status).toBe(201);
  });
  it('a poster is re-encoded to WebP (EXIF stripped); an unreadable image is 400', async () => {
    const { list } = await routes();
    caller = admin;
    const res = await list.POST(form({ title: 'פוסטר' }, { bytes: PNG, type: 'image/png' }));
    expect(res.status).toBe(201);
    expect(uploads[0]).toMatchObject({ type: 'image/webp' });
    expect(uploads[0].path).toMatch(/\.webp$/);
    sharpFails = true;
    expect((await list.POST(form({ title: 'פוסטר' }, { bytes: PNG, type: 'image/png' }))).status).toBe(400);
  });
  it('validation: no file, a fake PDF, a wrong type, no title → 400 and nothing uploaded', async () => {
    const { list } = await routes();
    caller = admin;
    expect((await list.POST(form({ title: 'x' }))).status).toBe(400);
    expect((await list.POST(form({ title: 'x' }, { bytes: PNG, type: 'application/pdf' }))).status).toBe(400);
    expect((await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'text/plain' }))).status).toBe(400);
    expect((await list.POST(form({ title: ' ' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(400);
    expect(uploads).toHaveLength(0);
  });
  it('the academy manager: academy items only', async () => {
    const { list } = await routes();
    caller = manager; openToStaff();
    expect((await list.POST(form({ title: 'x', audience: 'club' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(403);
    expect((await list.POST(form({ title: 'x', audience: 'academy' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(201);
    // no audience = the academy default, so the manager's plain upload goes through
    expect((await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(201);
    expect(inserts.at(-1)).toMatchObject({ audience: 'academy' });
  });
  it('an admin reaches the club only by naming it: audience=club is stored as club', async () => {
    const { list } = await routes();
    caller = admin;
    expect((await list.POST(form({ title: 'x', audience: 'club' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(201);
    expect(inserts.at(-1)).toMatchObject({ audience: 'club' });
  });
  it('before migration 421: 503 unavailable and the uploaded file is removed again', async () => {
    const { list } = await routes();
    caller = admin; missing = true;
    const res = await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'application/pdf' }));
    expect(res.status).toBe(503);
    expect(removed).toEqual([uploads[0].path]);
  });
});

describe('a file sent straight to storage (over what the host lets through)', () => {
  const json = (path: string, body: unknown) => new Request(`http://x/api/pro/white-papers${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const start = async (body: unknown) => (await import('@/app/api/pro/white-papers/upload/route')).POST(json('/upload', body));
  const finish = async (body: unknown) => (await routes()).list.POST(json('', body));
  const PDF_TYPE = 'application/pdf';
  const MB = 1024 * 1024;
  const waits = (id: string) => `white-papers-incoming/${id}`;

  it('a 12 MB PDF: an address, then the paper; the sent copy is gone', async () => {
    caller = admin;
    const res = await start({ type: PDF_TYPE, size: 12 * MB });
    expect(res.status).toBe(200);
    const { uploadId, url, contentType } = await res.json();
    expect([url, contentType]).toEqual([`https://put/${waits(uploadId)}`, PDF_TYPE]);
    const big = new Uint8Array(12 * MB); big.set(PDF);
    sent[waits(uploadId)] = { bytes: big };
    const done = await finish({ uploadId, type: PDF_TYPE, title: 'סיכום', audience: 'club' });
    expect(done.status).toBe(201);
    expect(uploads[0]).toMatchObject({ type: PDF_TYPE, bytes: 12 * MB });
    expect(inserts[0]).toMatchObject({ audience: 'club', title: 'סיכום', file_bytes: 12 * MB, file_path: uploads[0].path });
    expect(isPaperPath(uploads[0].path)).toBe(true);
    expect(isPaperPath(waits(uploadId))).toBe(false);
    expect(sent).toEqual({});
  });
  it('the same callers as the plain upload, on both steps', async () => {
    const ask = { type: PDF_TYPE, size: 5 };
    const end = { uploadId: ID_CLUB, type: PDF_TYPE, title: 'x' };
    sent[waits(ID_CLUB)] = { bytes: PDF };
    caller = null;
    expect([(await start(ask)).status, (await finish(end)).status]).toEqual([401, 401]);
    for (const c of [runner, trainee, staff, manager, { ...admin, viewingAsBy: 'x' }]) {
      caller = c;
      expect([(await start(ask)).status, (await finish(end)).status]).toEqual([403, 403]);
    }
    caller = admin; flagOn = false;
    expect([(await start(ask)).status, (await finish(end)).status]).toEqual([404, 404]);
    expect(inserts).toHaveLength(0);
    flagOn = true; openToStaff(); caller = manager;
    expect((await finish({ ...end, audience: 'club' })).status).toBe(403);
  });
  it('the address is refused for a wrong type, no size, over 15 MB, a PDF while PDFs are off, and before 421', async () => {
    caller = admin;
    const code = async (b: unknown) => { const r = await start(b); return [r.status, (await r.json()).code]; };
    expect(await code({ type: 'text/html', size: 5 })).toEqual([400, 'bad_request']);
    expect(await code({ type: PDF_TYPE })).toEqual([400, 'bad_request']);
    expect(await code(null)).toEqual([400, 'bad_request']);
    expect(await code({ type: PDF_TYPE, size: MAX_FILE_BYTES + 1 })).toEqual([413, 'too_large']);
    pdfOn = false;
    expect(await code({ type: PDF_TYPE, size: 5 })).toEqual([400, 'pdf_off']);
    expect((await start({ type: 'image/jpeg', size: 5 })).status).toBe(200);
    missing = true;
    expect(await code({ type: 'image/jpeg', size: 5 })).toEqual([503, 'unavailable']);
  });
  it('what arrived is what is checked: nothing there, bigger than it said, not a PDF', async () => {
    caller = admin;
    const code = async (b: Row = {}) => { const r = await finish({ uploadId: ID_CLUB, type: PDF_TYPE, title: 'x', ...b }); return [r.status, (await r.json()).code]; };
    expect(await code()).toEqual([409, 'not_uploaded']);
    expect(await code({ uploadId: '../x' })).toEqual([400, 'bad_request']);
    sent[waits(ID_CLUB)] = { bytes: PDF, size: MAX_FILE_BYTES + 1 };
    expect(await code()).toEqual([413, 'too_large']);
    expect(sent).toEqual({});
    sent[waits(ID_CLUB)] = { bytes: PNG };
    expect(await code()).toEqual([400, 'bad_request']);
    expect(sent).toEqual({});
    expect([uploads.length, inserts.length]).toEqual([0, 0]);
  });
  it('an error of ours keeps the sent file for another try', async () => {
    caller = admin; uploadFails = true;
    sent[waits(ID_CLUB)] = { bytes: PDF };
    expect((await finish({ uploadId: ID_CLUB, type: PDF_TYPE, title: 'x' })).status).toBe(500);
    expect(Object.keys(sent)).toEqual([waits(ID_CLUB)]);
    uploadFails = false;
    expect((await finish({ uploadId: ID_CLUB, type: PDF_TYPE, title: 'x' })).status).toBe(201);
  });
  it('a file nobody published is removed after a day, and only from the waiting folder', async () => {
    caller = admin;
    sent = {
      [waits('old')]: { bytes: PDF, at: new Date(Date.now() - 25 * 3600_000).toISOString() },
      [waits('new')]: { bytes: PDF },
      'white-papers/old.pdf': { bytes: PDF, at: '2026-01-01T00:00:00Z' },
    };
    await start({ type: PDF_TYPE, size: 5 });
    expect(removed).toEqual([waits('old')]);
  });
});

describe('DELETE /api/pro/white-papers/:id', () => {
  it('no session 401; a member 403; flag off 404', async () => {
    const { one } = await routes();
    caller = null;
    expect((await one.DELETE(...del(ID_CLUB))).status).toBe(401);
    caller = runner;
    expect((await one.DELETE(...del(ID_CLUB))).status).toBe(403);
    caller = admin; flagOn = false;
    expect((await one.DELETE(...del(ID_CLUB))).status).toBe(404);
    expect(deletes).toHaveLength(0);
  });
  it('an admin deletes the row and its file', async () => {
    const { one } = await routes();
    caller = admin;
    expect((await one.DELETE(...del(ID_CLUB))).status).toBe(204);
    expect(deletes).toEqual([ID_CLUB]);
    expect(removed).toEqual(['white-papers/aaaaaaaa-0000-4000-8000-000000000001.pdf', `white-papers-covers/${ID_CLUB}.photo.webp`, `white-papers-covers/${ID_CLUB}.page.webp`]);
  });
  it('a content item that is not a white paper, or a bad id, is 404', async () => {
    const { one } = await routes();
    caller = admin;
    expect((await one.DELETE(...del(ID_OTHER))).status).toBe(404);
    expect((await one.DELETE(...del('nope'))).status).toBe(404);
    expect(deletes).toHaveLength(0);
  });
  it('the academy manager removes academy items only', async () => {
    const { one } = await routes();
    caller = manager; openToStaff();
    expect((await one.DELETE(...del(ID_CLUB))).status).toBe(403);
    expect((await one.DELETE(...del(ID_ACAD))).status).toBe(204);
  });
});

describe('the picture in the list', () => {
  const path = (id: string, kind: string) => `white-papers-covers/${id}.${kind}.webp`;
  const put = async (id: string, kind?: string, file: { bytes: Uint8Array; type: string } | null = { bytes: PNG, type: 'image/png' }) => {
    const f = new FormData();
    if (kind) f.set('kind', kind);
    if (file) f.set('file', new File([file.bytes as BlobPart], 'x', { type: file.type }));
    const { PUT } = await import('@/app/api/pro/white-papers/[id]/cover/route');
    return PUT(new Request(`http://x/api/pro/white-papers/${id}/cover`, { method: 'PUT', body: f }), { params: Promise.resolve({ id }) });
  };
  const listed = async () => {
    const { list } = await routes();
    const j = await (await list.GET(get())).json();
    return Object.fromEntries(j.items.map((i: { id: string; cover: unknown }) => [i.id, i.cover]));
  };

  it('a chosen picture wins over the first page; none is null', async () => {
    caller = trainee;
    expect(await listed()).toEqual({ [ID_CLUB]: null, [ID_ACAD]: null });
    covers = [path(ID_CLUB, 'page')];
    expect((await listed())[ID_CLUB]).toEqual({ kind: 'page', url: `https://signed/${path(ID_CLUB, 'page')}` });
    covers.push(path(ID_CLUB, 'photo'));
    expect((await listed())[ID_CLUB]).toEqual({ kind: 'photo', url: `https://signed/${path(ID_CLUB, 'photo')}` });
  });
  it('a picture of an academy paper never reaches a club member', async () => {
    const { list } = await routes();
    covers = [path(ID_ACAD, 'photo')];
    expect(await (await list.GET(get())).text()).not.toContain(ID_ACAD);
  });
  it('an admin sets one: re-encoded, under the paper\'s own name', async () => {
    caller = admin;
    const res = await put(ID_CLUB);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ cover: { kind: 'photo', url: `https://signed/${path(ID_CLUB, 'photo')}` } });
    expect((await put(ID_CLUB, 'page')).status).toBe(200);
    expect(uploads.map((u) => [u.path, u.type])).toEqual([[path(ID_CLUB, 'photo'), 'image/webp'], [path(ID_CLUB, 'page'), 'image/webp']]);
  });
  it('the same callers as the delete', async () => {
    caller = null;
    expect((await put(ID_CLUB)).status).toBe(401);
    for (const c of [runner, trainee, staff, manager, { ...admin, viewingAsBy: 'x' }]) { caller = c; expect((await put(ID_CLUB)).status).toBe(403); }
    openToStaff(); caller = manager;
    expect([(await put(ID_CLUB)).status, (await put(ID_ACAD)).status]).toEqual([403, 200]);
    caller = admin; flagOn = false;
    expect((await put(ID_CLUB)).status).toBe(404);
    expect(uploads).toHaveLength(1);
  });
  it('refused: no file, a PDF, an unreadable or heavy picture, a page of a poster, another kind of item', async () => {
    caller = admin;
    expect((await put(ID_CLUB, 'photo', null)).status).toBe(400);
    expect((await put(ID_CLUB, 'photo', { bytes: PDF, type: 'application/pdf' })).status).toBe(400);
    expect((await put(ID_CLUB, 'other')).status).toBe(400);
    expect((await put(ID_ACAD, 'page')).status).toBe(400);
    expect((await put(ID_CLUB, 'photo', { bytes: new Uint8Array(4_400_001), type: 'image/png' })).status).toBe(413);
    expect((await put(ID_OTHER)).status).toBe(404);
    expect((await put('nope')).status).toBe(404);
    sharpFails = true;
    expect((await put(ID_CLUB)).status).toBe(400);
    sharpFails = false; missing = true;
    expect((await put(ID_CLUB)).status).toBe(503);
    expect(uploads).toHaveLength(0);
  });
});
