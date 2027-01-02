import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { fail, publishTo, whitePapersGate, writerDenied } from '@/lib/pro/white-papers-server';
import {
  CONTENT_FILES_BUCKET, COVER_KINDS, COVER_MAX_PX, IMAGE_INPUT_MIMES, MAX_COVER_BYTES, POSTER_MIME, SIGNED_URL_TTL_SEC, WHITE_PAPER_CATEGORY,
  coverKindsOf, coverPath, isUuid, type CoverKind, type WhitePaperAudience,
} from '@/lib/pro/white-papers';

export const dynamic = 'force-dynamic';

// PUT /api/pro/white-papers/:id/cover (multipart: file, kind photo (default) | page) → { cover: { kind, url } }
//
// The paper's picture in the list, set or replaced. `photo` is a picture somebody chose and wins over `page`, the first page of
// a PDF. Whoever may publish to the item's audience, as for the delete. Re-encoded to WebP, all metadata stripped, in the same
// private bucket; readers get it signed with the list. Nobody is notified. Contract docs/native-contracts/pro-white-papers.md.

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(request: Request, ctx: Ctx) {
  const g = await whitePapersGate(request);
  if (g.denied) return g.denied;
  const to = await publishTo(g.db, g.who);
  const no = writerDenied(g.who, to);
  if (no) return no;
  const { id } = await ctx.params;
  if (!isUuid(id)) return fail(404, 'not_found', 'Not found');

  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  if (!form || !file || typeof file === 'string') return fail(400, 'bad_request', 'file is required');
  const kind = (form.get('kind') || 'photo') as CoverKind;
  if (!COVER_KINDS.includes(kind)) return fail(400, 'bad_request', `kind must be one of ${COVER_KINDS.join(', ')}`);
  if (file.size > MAX_COVER_BYTES) return fail(413, 'too_large', 'picture is too large');
  if (!(IMAGE_INPUT_MIMES as readonly string[]).includes(file.type)) return fail(400, 'bad_request', 'file must be an image (jpeg, png, webp, heic)');

  try {
    const { data: row, error } = await g.db.from('content_items').select('id, audience, file_mime')
      .eq('id', id).eq('category', WHITE_PAPER_CATEGORY).maybeSingle<{ id: string; audience: string; file_mime: string | null }>();
    if (error) {
      if (isMissingTable(error) || isMissingColumn(error)) return fail(503, 'unavailable', 'White papers are not available yet');
      throw error;
    }
    if (!row) return fail(404, 'not_found', 'Not found');
    if (!to.includes(row.audience as WhitePaperAudience)) return fail(403, 'forbidden', 'The academy manager changes academy items only');
    if (!coverKindsOf(row.file_mime).includes(kind)) return fail(400, 'bad_request', 'only a PDF has a first page');

    let out: Buffer;
    try {
      // rotate() applies the EXIF orientation; the WebP re-encode drops all metadata (EXIF, GPS).
      out = await sharp(Buffer.from(await file.arrayBuffer())).rotate()
        .resize({ width: COVER_MAX_PX, height: COVER_MAX_PX, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 }).toBuffer();
    } catch {
      return fail(400, 'bad_request', 'file is not a readable image');
    }
    const files = g.db.storage.from(CONTENT_FILES_BUCKET);
    const path = coverPath(kind, row.id);
    const up = await files.upload(path, out, { contentType: POSTER_MIME, upsert: true });
    if (up.error) throw up.error;
    const { data: signed } = await files.createSignedUrl(path, SIGNED_URL_TTL_SEC);
    return NextResponse.json({ cover: signed?.signedUrl ? { kind, url: signed.signedUrl } : null });
  } catch (err) {
    console.error('[pro/white-papers/:id/cover] PUT failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to save the picture'), { status: 500 });
  }
}
