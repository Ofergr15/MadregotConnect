import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_FILE_BYTES, sectionPosition, classifyUpload, looksLikePdf, mayPublish, paperOut, parseLimit, parseMeta, readableAudiences,
} from '@/lib/pro/white-papers';

/**
 * Owner item 21 — white papers in the "מקצועי" tab: the upload rules (type, PDF signature, size, title),
 * the auth matrix of GET / POST / DELETE /api/pro/white-papers, flag off → 404, the audience line
 * (academy items only for academy members and staff), private files through signed links, and the clean
 * answers before migration 421.
 */
type Row = Record<string, unknown>;
let caller: Record<string, unknown> | null = null;
let flagOn = true;
let pdfOn = true;
let positionRow: Row | null = null;
let missing = false;
let tables: Record<string, Row[]> = {};
const inserts: Row[] = [];
const deletes: string[] = [];
const uploads: Array<{ path: string; type: string; bytes: number }> = [];
const removed: string[] = [];
let sharpFails = false;

const missingCol = { code: '42703', message: 'column content_items.category does not exist' };
function builder(table: string) {
  const eqs: Array<[string, unknown]> = [];
  const ins: Array<[string, unknown[]]> = [];
  let op: 'select' | 'delete' = 'select';
  let inserted: Row | null = null;
  const b: Record<string, unknown> = {};
  const err = () => (table === 'content_items' && missing ? missingCol : null);
  const rows = () => (tables[table] || []).filter((r) => eqs.every(([c, v]) => r[c] === v) && ins.every(([c, vs]) => vs.includes(r[c])));
  b.select = () => b;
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
    upload: async (path: string, buf: Buffer, o: { contentType: string }) => { uploads.push({ path, type: o.contentType, bytes: buf.length }); return { error: null }; },
    remove: async (paths: string[]) => { removed.push(...paths); return { error: null }; },
    createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://signed/${path}` }, error: null }),
    createSignedUrls: async (paths: string[]) => ({ data: paths.map((p) => ({ path: p, signedUrl: `https://signed/${p}` })), error: null }),
  }),
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t), storage }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => caller
    ? { denied: null, caller }
    : { denied: Response.json({ error: 'auth' }, { status: 401 }), caller: null },
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => (k === 'pro_white_papers_pdf' ? flagOn && pdfOn : flagOn) }));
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

const staff = { isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'], athleteId: 'dan' };
const manager = { isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner', 'academy_manager'], athleteId: 'mgr' };
const runner = { isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'], athleteId: 'r1' };
const trainee = { isStaff: false, isSuperUser: false, role: 'academy_user', roles: ['academy_user'], athleteId: 't1' };

const ID_CLUB = '11111111-1111-4111-8111-111111111111';
const ID_ACAD = '22222222-2222-4222-8222-222222222222';
const ID_OTHER = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  caller = runner; flagOn = true; pdfOn = true; positionRow = null; missing = false; sharpFails = false;
  inserts.length = 0; deletes.length = 0; uploads.length = 0; removed.length = 0;
  tables = {
    athletes: [
      { id: 'r1', coach_id: 'COACH', is_academy: false },
      { id: 't1', coach_id: 'COACH', is_academy: true },
    ],
    app_settings: positionRow ? [positionRow] : [],
    content_items: [
      { id: ID_CLUB, title: 'סיכום הרצאת תזונה', body: null, audience: 'club', category: 'white_paper', file_path: 'white-papers/a.pdf', file_mime: 'application/pdf', file_bytes: 1200, created_at: '2026-12-13T10:00:00Z' },
      { id: ID_ACAD, title: 'פוסטר קצבים', body: 'לתלות במקרר', audience: 'academy', category: 'white_paper', file_path: 'white-papers/b.webp', file_mime: 'image/webp', file_bytes: 900, created_at: '2026-12-12T10:00:00Z' },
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
    expect(mayPublish({ isStaff: true, isManager: false }, 'club')).toBe(true);
    expect(mayPublish({ isStaff: false, isManager: true }, 'academy')).toBe(true);
    expect(mayPublish({ isStaff: false, isManager: true }, 'club')).toBe(false);
    expect(mayPublish({ isStaff: false, isManager: false }, 'academy')).toBe(false);
    expect(readableAudiences({ isStaff: false, isManager: false, isAcademy: false })).toEqual(['club']);
    expect(readableAudiences({ isStaff: false, isManager: false, isAcademy: true })).toEqual(['club', 'academy']);
    expect(readableAudiences({ isStaff: true, isManager: false, isAcademy: false })).toEqual(['club', 'academy']);
  });
  it('limit 1–100, default 50; the out shape', () => {
    expect(parseLimit(null)).toBe(50);
    expect(parseLimit('100')).toBe(100);
    expect(parseLimit('0')).toBeNull();
    expect(parseLimit('abc')).toBeNull();
    const out = paperOut({ id: 'a', title: 't', audience: 'club', file_path: 'p', file_mime: 'application/pdf', file_bytes: 5, created_at: 'c' }, 'https://s', 0);
    expect(out).toEqual({ id: 'a', title: 't', body: null, audience: 'club', kind: 'pdf', mime: 'application/pdf', bytes: 5, url: 'https://s', urlExpiresAt: new Date(600_000).toISOString(), createdAt: 'c' });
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
    expect(j.items[0]).toMatchObject({ kind: 'pdf', url: 'https://signed/white-papers/a.pdf' });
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
    expect(await (await list.GET(get())).json()).toEqual({ available: false, section: { position: 'last' }, items: [] });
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
    caller = staff; flagOn = false;
    expect((await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(404);
    expect(uploads).toHaveLength(0);
  });
  it('viewing-as is read-only', async () => {
    const { list } = await routes();
    caller = { ...staff, viewingAsBy: 'admin' };
    expect((await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(403);
  });
  it('staff upload a PDF: stored as is in the private bucket, a white_paper content item', async () => {
    const { list } = await routes();
    caller = staff;
    const res = await list.POST(form({ title: 'סיכום הרצאה', body: 'עם דן' }, { bytes: PDF, type: 'application/pdf' }));
    expect(res.status).toBe(201);
    expect(uploads[0]).toMatchObject({ type: 'application/pdf', bytes: PDF.length });
    expect(uploads[0].path).toMatch(/^white-papers\/[0-9a-f-]{36}\.pdf$/);
    expect(inserts[0]).toMatchObject({ kind: 'content', category: 'white_paper', audience: 'academy', title: 'סיכום הרצאה', file_mime: 'application/pdf', created_by: 'dan' });
    const j = await res.json();
    expect(j.item).toMatchObject({ kind: 'pdf', audience: 'academy', url: `https://signed/${uploads[0].path}` });
  });
  it('a PDF needs pro_white_papers_pdf: off → 400 pdf_off, nothing uploaded; an image still goes', async () => {
    const { list } = await routes();
    caller = staff; pdfOn = false;
    const res = await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'application/pdf' }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('pdf_off');
    expect(uploads).toHaveLength(0);
    expect((await list.POST(form({ title: 'x' }, { bytes: PNG, type: 'image/png' }))).status).toBe(201);
  });
  it('a poster is re-encoded to WebP (EXIF stripped); an unreadable image is 400', async () => {
    const { list } = await routes();
    caller = staff;
    const res = await list.POST(form({ title: 'פוסטר' }, { bytes: PNG, type: 'image/png' }));
    expect(res.status).toBe(201);
    expect(uploads[0]).toMatchObject({ type: 'image/webp' });
    expect(uploads[0].path).toMatch(/\.webp$/);
    sharpFails = true;
    expect((await list.POST(form({ title: 'פוסטר' }, { bytes: PNG, type: 'image/png' }))).status).toBe(400);
  });
  it('validation: no file, a fake PDF, a wrong type, no title → 400 and nothing uploaded', async () => {
    const { list } = await routes();
    caller = staff;
    expect((await list.POST(form({ title: 'x' }))).status).toBe(400);
    expect((await list.POST(form({ title: 'x' }, { bytes: PNG, type: 'application/pdf' }))).status).toBe(400);
    expect((await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'text/plain' }))).status).toBe(400);
    expect((await list.POST(form({ title: ' ' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(400);
    expect(uploads).toHaveLength(0);
  });
  it('the academy manager: academy items only', async () => {
    const { list } = await routes();
    caller = manager;
    expect((await list.POST(form({ title: 'x', audience: 'club' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(403);
    expect((await list.POST(form({ title: 'x', audience: 'academy' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(201);
    // no audience = the academy default, so the manager's plain upload goes through
    expect((await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(201);
    expect(inserts.at(-1)).toMatchObject({ audience: 'academy' });
  });
  it('staff reach the club only by naming it: audience=club is stored as club', async () => {
    const { list } = await routes();
    caller = staff;
    expect((await list.POST(form({ title: 'x', audience: 'club' }, { bytes: PDF, type: 'application/pdf' }))).status).toBe(201);
    expect(inserts.at(-1)).toMatchObject({ audience: 'club' });
  });
  it('before migration 421: 503 unavailable and the uploaded file is removed again', async () => {
    const { list } = await routes();
    caller = staff; missing = true;
    const res = await list.POST(form({ title: 'x' }, { bytes: PDF, type: 'application/pdf' }));
    expect(res.status).toBe(503);
    expect(removed).toEqual([uploads[0].path]);
  });
});

describe('DELETE /api/pro/white-papers/:id', () => {
  it('no session 401; a member 403; flag off 404', async () => {
    const { one } = await routes();
    caller = null;
    expect((await one.DELETE(...del(ID_CLUB))).status).toBe(401);
    caller = runner;
    expect((await one.DELETE(...del(ID_CLUB))).status).toBe(403);
    caller = staff; flagOn = false;
    expect((await one.DELETE(...del(ID_CLUB))).status).toBe(404);
    expect(deletes).toHaveLength(0);
  });
  it('staff delete the row and its file', async () => {
    const { one } = await routes();
    caller = staff;
    expect((await one.DELETE(...del(ID_CLUB))).status).toBe(204);
    expect(deletes).toEqual([ID_CLUB]);
    expect(removed).toEqual(['white-papers/a.pdf']);
  });
  it('a content item that is not a white paper, or a bad id, is 404', async () => {
    const { one } = await routes();
    caller = staff;
    expect((await one.DELETE(...del(ID_OTHER))).status).toBe(404);
    expect((await one.DELETE(...del('nope'))).status).toBe(404);
    expect(deletes).toHaveLength(0);
  });
  it('the academy manager removes academy items only', async () => {
    const { one } = await routes();
    caller = manager;
    expect((await one.DELETE(...del(ID_CLUB))).status).toBe(403);
    expect((await one.DELETE(...del(ID_ACAD))).status).toBe(204);
  });
});
