import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { internalErrorBody } from '@/lib/api-error';
import { COACH_ID } from '@/lib/constants';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { dropIncoming, fail, publishTo, readIncoming, signCovers, whitePapersGate, writerDenied, type Db, type Who } from '@/lib/pro/white-papers-server';
import {
  CONTENT_FILES_BUCKET, MAX_FILE_BYTES, PDF_MIME, WHITE_PAPERS_POSITION_KEY, sectionPosition, POSTER_MAX_PX, POSTER_MIME, SIGNED_URL_TTL_SEC, WHITE_PAPER_CATEGORY,
  classifyUpload, isPaperPath, isUuid, paperOut, parseLimit, parseMeta, readableAudiences, storagePath,
  type Cover, type WhitePaperAudience, type WhitePaperRow,
} from '@/lib/pro/white-papers';

export const dynamic = 'force-dynamic';

// GET  /api/pro/white-papers[?limit=50] → { available, section, publishTo, items }
// POST /api/pro/white-papers (multipart: file, title, body?, audience? academy (default)|club) → 201 { item }
// POST … (JSON: uploadId, type, title, body?, audience?) → the same, for a file that was sent to storage first (./upload): the host refuses a
//      body over about 4.5 MB before this route sees it.
//
// Owner item 21: summaries (PDF) and posters (image) in the "מקצועי" tab. Contract
// docs/native-contracts/pro-white-papers.md. Flag `native_white_papers` (per caller, default off → 404).
//  - Only rows with category 'white_paper', which POST here alone writes: no other content item is ever returned.
//  - GET: a verified member, not one under 21 (the same 404 as off). The club audience; the academy audience too for an
//    academy member, staff or the academy manager. Files come as signed links to the private `content-files` bucket (10 minutes).
//    PDF items only with `pro_white_papers_pdf` (default off). `section.position` = app_settings
//    `pro_white_papers_position` ('first' | 'last', default 'last'): where the app draws the section.
//    `publishTo` = the audiences this caller may publish to ([] for a reader).
//    `items[].cover`: the picture in the list (PUT …/:id/cover), or null.
//  - POST: an admin; `app_settings` `pro_white_papers_publishers` = 'staff' opens it to staff and, for the academy, its
//    manager. Images are re-encoded to WebP (EXIF stripped); a PDF must start with %PDF- and needs `pro_white_papers_pdf` (off → 400 pdf_off); 15 MB max.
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
      const { data, error } = await g.db.from('athletes').select('is_academy')
        .eq('id', g.who.caller.athleteId).eq('coach_id', COACH_ID).maybeSingle<{ is_academy: boolean | null }>();
      // Not read is not "not in the academy": a trainee would be told that their papers are gone.
      if (error) throw error;
      isAcademy = !!data?.is_academy;
    }
    const audiences = readableAudiences({ ...g.who, isAcademy });
    let papers = g.db.from('content_items').select(COLS)
      .eq('category', WHITE_PAPER_CATEGORY).eq('kind', 'content').in('audience', audiences);
    // In the query, so hidden PDFs don't use up the limit.
    if (!g.who.pdfOn) papers = papers.eq('file_mime', POSTER_MIME);
    const [{ data, error }, pos, to] = await Promise.all([
      papers.order('created_at', { ascending: false }).limit(limit),
      g.db.from('app_settings').select('value').eq('key', WHITE_PAPERS_POSITION_KEY).maybeSingle<{ value: string | null }>(),
      publishTo(g.db, g.who),
    ]);
    // A failed settings read is the default, never a failed list.
    const section = { position: sectionPosition(pos?.error ? null : pos?.data?.value) };
    if (error) {
      if (isMissingTable(error) || isMissingColumn(error)) return NextResponse.json({ available: false, section, publishTo: to, items: [] });
      throw error;
    }
    const rows = ((data || []) as WhitePaperRow[]).filter((r) => isPaperPath(r.file_path));
    const urls = new Map<string, string>();
    let covers = new Map<string, Cover>();
    if (rows.length) {
      const [{ data: signed, error: signErr }, signedCovers] = await Promise.all([
        g.db.storage.from(CONTENT_FILES_BUCKET).createSignedUrls(rows.map((r) => r.file_path as string), SIGNED_URL_TTL_SEC),
        signCovers(g.db, rows),
      ]);
      covers = signedCovers;
      // Signing failed: the list still shows, each item with url null. The reason stays in the log.
      if (signErr) console.error('[pro/white-papers] signing failed:', errorCode(signErr));
      for (const s of signed || []) if (s.path && s.signedUrl) urls.set(s.path, s.signedUrl);
    }
    return NextResponse.json({ available: true, section, publishTo: to, items: rows.map((r) => paperOut(r, urls.get(r.file_path as string) ?? null, Date.now(), covers.get(r.id) ?? null)) });
  } catch (err) {
    console.error('[pro/white-papers] GET failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load white papers'), { status: 500 });
  }
}

export async function POST(request: Request) {
  const g = await whitePapersGate(request);
  if (g.denied) return g.denied;
  const to = await publishTo(g.db, g.who);
  const no = writerDenied(g.who, to);
  if (no) return no;

  if (/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return publishSent(request, g.db, g.who, to);

  const form = await request.formData().catch(() => null);
  if (!form) return fail(400, 'bad_request', 'multipart form required');
  const file = form.get('file');
  if (!file || typeof file === 'string') return fail(400, 'bad_request', 'file is required');
  if (file.size > MAX_FILE_BYTES) return fail(413, 'too_large', 'file is too large (max 15MB)');
  return publish(g.db, g.who, to, { title: form.get('title'), body: form.get('body'), audience: form.get('audience') }, file.type,
    async () => new Uint8Array(await file.arrayBuffer()));
}

/** The file is in storage already. Published or refused for what it is, the sent copy goes; an error of ours keeps it, so the same id can be tried again. */
async function publishSent(request: Request, db: Db, who: Who, to: WhitePaperAudience[]): Promise<Response> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const uploadId = body?.uploadId;
  if (!body || !isUuid(uploadId)) return fail(400, 'bad_request', 'uploadId is required');
  const id = uploadId.toLowerCase();
  try {
    const sent = await readIncoming(db, id);
    if ('refused' in sent) {
      if (sent.refused === 'not_uploaded') return fail(409, 'not_uploaded', 'The file did not arrive');
      await dropIncoming(db, id);
      return fail(413, 'too_large', 'file is too large (max 15MB)');
    }
    const res = await publish(db, who, to, body, String(body.type ?? ''), async () => sent.bytes);
    if (res.status < 500) await dropIncoming(db, id);
    return res;
  } catch (err) {
    console.error('[pro/white-papers] POST of a sent file failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to save the white paper'), { status: 500 });
  }
}

async function publish(
  db: Db, who: Who, to: WhitePaperAudience[], fields: { title?: unknown; body?: unknown; audience?: unknown }, type: string, read: () => Promise<Uint8Array>,
): Promise<Response> {
  const meta = parseMeta(fields);
  if (!meta.ok) return fail(400, 'bad_request', meta.error);
  if (!to.includes(meta.meta.audience)) return fail(403, 'forbidden', 'The academy manager publishes to the academy only');

  const raw = await read();
  const kind = classifyUpload(type, raw.byteLength, raw.subarray(0, 8));
  if (!kind.ok) return fail(400, 'bad_request', kind.error);
  if (kind.kind === 'pdf' && !who.pdfOn) return fail(400, 'pdf_off', 'PDF summaries are not switched on; upload an image');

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
    const up = await db.storage.from(CONTENT_FILES_BUCKET).upload(path, out, { contentType: mime, upsert: false });
    if (up.error) {
      // Before 421 there is no bucket. The storage error names buckets and paths: logged, never sent.
      console.error('[pro/white-papers] upload rejected:', errorCode(up.error));
      return /bucket not found/i.test(up.error.message) ? unavailable() : NextResponse.json(internalErrorBody('Failed to upload the file'), { status: 500 });
    }
    const { data, error } = await db.from('content_items').insert({
      id, kind: 'content', category: WHITE_PAPER_CATEGORY, title: meta.meta.title, body: meta.meta.body,
      audience: meta.meta.audience, pack_id: null, created_by: who.caller.athleteId,
      file_path: path, file_mime: mime, file_bytes: out.length,
    }).select(COLS).single<WhitePaperRow>();
    if (error) {
      await db.storage.from(CONTENT_FILES_BUCKET).remove([path]).catch(() => undefined);
      if (isMissingTable(error) || isMissingColumn(error)) return unavailable();
      throw error;
    }
    const { data: signed } = await db.storage.from(CONTENT_FILES_BUCKET).createSignedUrl(path, SIGNED_URL_TTL_SEC);
    return NextResponse.json({ item: paperOut(data, signed?.signedUrl ?? null) }, { status: 201 });
  } catch (err) {
    console.error('[pro/white-papers] POST failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to save the white paper'), { status: 500 });
  }
}
