import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { fail, publishTo, sweepIncoming, whitePapersGate, writerDenied } from '@/lib/pro/white-papers-server';
import { CONTENT_FILES_BUCKET, checkDeclared, incomingPath } from '@/lib/pro/white-papers';

export const dynamic = 'force-dynamic';

// POST /api/pro/white-papers/upload { type, size } → { uploadId, url, contentType }
//
// Where to PUT one file, straight to the private bucket: the host refuses a request body over about 4.5 MB. Then
// POST /api/pro/white-papers { uploadId, type, title, body?, audience? } checks the file itself and publishes it; until then
// nobody can read it. The same callers as the upload there. The address works once. Contract docs/native-contracts/pro-white-papers.md.
export async function POST(request: Request) {
  const g = await whitePapersGate(request);
  if (g.denied) return g.denied;
  const no = writerDenied(g.who, await publishTo(g.db, g.who));
  if (no) return no;
  const body = (await request.json().catch(() => null)) as { type?: unknown; size?: unknown } | null;
  const file = checkDeclared(body?.type, body?.size);
  if (!file.ok) return fail(file.status, file.code, file.error);
  if (file.kind === 'pdf' && !g.who.pdfOn) return fail(400, 'pdf_off', 'PDF summaries are not switched on; upload an image');
  try {
    await sweepIncoming(g.db);
    const uploadId = crypto.randomUUID();
    const { data, error } = await g.db.storage.from(CONTENT_FILES_BUCKET).createSignedUploadUrl(incomingPath(uploadId)); // no upsert: one upload
    if (error || !data) {
      // Before 421 there is no bucket; storage says so in words only.
      if (/bucket not found|related resource does not exist/i.test(error?.message ?? '')) return fail(503, 'unavailable', 'White papers are not available yet');
      throw error ?? new Error('no upload address');
    }
    return NextResponse.json({ uploadId, url: data.signedUrl, contentType: file.mime });
  } catch (err) {
    console.error('[pro/white-papers/upload] POST failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to start the upload'), { status: 500 });
  }
}
