import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { internalErrorBody } from '@/lib/api-error';
import { COACH_ID } from '@/lib/constants';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { fail, whitePapersGate, writerDenied } from '@/lib/pro/white-papers-server';
import {
  CONTENT_FILES_BUCKET, PDF_MIME, WHITE_PAPERS_POSITION_KEY, sectionPosition, POSTER_MAX_PX, POSTER_MIME, SIGNED_URL_TTL_SEC, WHITE_PAPER_CATEGORY,
  classifyUpload, mayPublish, paperOut, parseLimit, parseMeta, readableAudiences, storagePath,
  type WhitePaperRow,
} from '@/lib/pro/white-papers';

export const dynamic = 'force-dynamic';

// GET  /api/pro/white-papers[?limit=50] → { available: true, section, items } | { available: false, section, items: [] }
// POST /api/pro/white-papers (multipart: file, title, body?, audience? academy (default)|club) → 201 { item }
//
// Owner item 21: summaries (PDF) and posters (image) in the "מקצועי" tab. Contract
// docs/native-contracts/pro-white-papers.md. Flag `pro_white_papers` (per caller, default off → 404).
//  - GET: every verified member. The club audience; the academy audience too for an academy member, staff or
//    the academy manager. Files come as signed links to the private `content-files` bucket (10 minutes).
//    PDF items only with `pro_white_papers_pdf` (default off). `section.position` = app_settings
//    `pro_white_papers_position` ('first' | 'last', default 'last'): where the app draws the section.
//  - POST: staff (any audience) or the academy manager (academy only). Images are re-encoded to WebP
//    (EXIF stripped); a PDF must start with %PDF- and needs `pro_white_papers_pdf` (off → 400 pdf_off); 15 MB max.
// Before migration 421: GET { available: false }, POST 503 `unavailable`.

const COLS = 'id, title, body, audience, file_path, file_mime, file_bytes, created_by, created_at';
const unavailable = () => fail(503, 'unavailable', 'White papers are not available yet');

export async function GET(request: Request) {
  const g = await whitePapersGate(request);
  if (g.denied) return g.denied;
  const limit = parseLimit(new URL(request.url).searchParams.get('limit'));
  if (limit == null) return fail(400, 'bad_request', 'limit must be an integer 1–100');
  try {
    let isAcademy = false;
    if (!g.who.isStaff && !g.who.isManager && g.who.caller.athleteId) {
      const { data } = await g.db.from('athletes').select('is_academy')
        .eq('id', g.who.caller.athleteId).eq('coach_id', COACH_ID).maybeSingle<{ is_academy: boolean | null }>();
      isAcademy = !!data?.is_academy;
    }
    const audiences = readableAudiences({ ...g.who, isAcademy });
    const [{ data, error }, pos] = await Promise.all([
      g.db.from('content_items').select(COLS)
        .eq('category', WHITE_PAPER_CATEGORY).in('audience', audiences)
        .order('created_at', { ascending: false }).limit(limit),
      g.db.from('app_settings').select('value').eq('key', WHITE_PAPERS_POSITION_KEY).maybeSingle<{ value: string | null }>(),
    ]);
    // A failed settings read is the default, never a failed list.
    const section = { position: sectionPosition(pos?.error ? null : pos?.data?.value) };
    if (error) {
      if (isMissingTable(error) || isMissingColumn(error)) return NextResponse.json({ available: false, section, items: [] });
      throw error;
    }
    const rows = ((data || []) as WhitePaperRow[])
      .filter((r) => !!r.file_path && (g.who.pdfOn || r.file_mime !== PDF_MIME));
    const urls = new Map<string, string>();
    if (rows.length) {
      const { data: signed, error: signErr } = await g.db.storage.from(CONTENT_FILES_BUCKET)
        .createSignedUrls(rows.map((r) => r.file_path as string), SIGNED_URL_TTL_SEC);
      // Signing failed: the list still shows, each item with url null. The reason stays in the log.
      if (signErr) console.error('[pro/white-papers] signing failed:', signErr.message);
      for (const s of signed || []) if (s.path && s.signedUrl) urls.set(s.path, s.signedUrl);
    }
    return NextResponse.json({ available: true, section, items: rows.map((r) => paperOut(r, urls.get(r.file_path as string) ?? null)) });
  } catch (err) {
    console.error('[pro/white-papers] GET failed:', err);
    return NextResponse.json(internalErrorBody('Failed to load white papers'), { status: 500 });
  }
}

export async function POST(request: Request) {
  const g = await whitePapersGate(request);
  if (g.denied) return g.denied;
  const no = writerDenied(g.who);
  if (no) return no;

  const form = await request.formData().catch(() => null);
  if (!form) return fail(400, 'bad_request', 'multipart form required');
  const file = form.get('file');
  if (!file || typeof file === 'string') return fail(400, 'bad_request', 'file is required');
  const meta = parseMeta({ title: form.get('title'), body: form.get('body'), audience: form.get('audience') });
  if (!meta.ok) return fail(400, 'bad_request', meta.error);
  if (!mayPublish(g.who, meta.meta.audience)) return fail(403, 'forbidden', 'The academy manager publishes to the academy only');

  const raw = new Uint8Array(await file.arrayBuffer());
  const kind = classifyUpload(file.type, raw.byteLength, raw.subarray(0, 8));
  if (!kind.ok) return fail(400, 'bad_request', kind.error);
  if (kind.kind === 'pdf' && !g.who.pdfOn) return fail(400, 'pdf_off', 'PDF summaries are not switched on; upload an image');

  let out: Buffer;
  let mime: string;
  if (kind.kind === 'pdf') {
    out = Buffer.from(raw);
    mime = PDF_MIME;
  } else {
    try {
      // rotate() applies the EXIF orientation; the WebP re-encode drops all metadata (EXIF, GPS).
      out = await sharp(Buffer.from(raw)).rotate()
        .resize({ width: POSTER_MAX_PX, height: POSTER_MAX_PX, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 }).toBuffer();
    } catch {
      return fail(400, 'bad_request', 'file is not a readable image');
    }
    mime = POSTER_MIME;
  }

  try {
    const id = crypto.randomUUID();
    const path = storagePath(kind.kind, id);
    const up = await g.db.storage.from(CONTENT_FILES_BUCKET).upload(path, out, { contentType: mime, upsert: false });
    if (up.error) {
      // Before 421 there is no bucket. The storage error names buckets and paths: logged, never sent.
      console.error('[pro/white-papers] upload rejected:', up.error.message);
      return /bucket not found/i.test(up.error.message) ? unavailable() : NextResponse.json(internalErrorBody('Failed to upload the file'), { status: 500 });
    }
    const { data, error } = await g.db.from('content_items').insert({
      id, kind: 'content', category: WHITE_PAPER_CATEGORY, title: meta.meta.title, body: meta.meta.body,
      audience: meta.meta.audience, pack_id: null, created_by: g.who.caller.athleteId,
      file_path: path, file_mime: mime, file_bytes: out.length,
    }).select(COLS).single<WhitePaperRow>();
    if (error) {
      await g.db.storage.from(CONTENT_FILES_BUCKET).remove([path]).catch(() => undefined);
      if (isMissingTable(error) || isMissingColumn(error)) return unavailable();
      throw error;
    }
    const { data: signed } = await g.db.storage.from(CONTENT_FILES_BUCKET).createSignedUrl(path, SIGNED_URL_TTL_SEC);
    return NextResponse.json({ item: paperOut(data, signed?.signedUrl ?? null) }, { status: 201 });
  } catch (err) {
    console.error('[pro/white-papers] POST failed:', err);
    return NextResponse.json(internalErrorBody('Failed to save the white paper'), { status: 500 });
  }
}
