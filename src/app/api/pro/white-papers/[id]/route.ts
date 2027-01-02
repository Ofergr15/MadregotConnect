import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { fail, publishTo, whitePapersGate, writerDenied } from '@/lib/pro/white-papers-server';
import { CONTENT_FILES_BUCKET, COVER_KINDS, WHITE_PAPER_CATEGORY, coverPath, isPaperPath, isUuid, type WhitePaperAudience } from '@/lib/pro/white-papers';

export const dynamic = 'force-dynamic';

// DELETE /api/pro/white-papers/:id → 204
//
// Whoever may publish to the item's audience (the same line as the upload). Removes the row and
// then its file and its picture in the list (best effort: a file left behind is unreachable without a row to sign it). Only a
// white_paper row: every other content item is the same 404 as a missing one. Flag `native_white_papers`
// (off → 404); before migration 421 → 503 `unavailable`. Contract docs/native-contracts/pro-white-papers.md.

type Ctx = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, ctx: Ctx) {
  const g = await whitePapersGate(request);
  if (g.denied) return g.denied;
  const to = await publishTo(g.db, g.who);
  const no = writerDenied(g.who, to);
  if (no) return no;
  const { id } = await ctx.params;
  if (!isUuid(id)) return fail(404, 'not_found', 'Not found');
  try {
    const { data: row, error } = await g.db.from('content_items').select('id, audience, file_path')
      .eq('id', id).eq('category', WHITE_PAPER_CATEGORY).maybeSingle<{ id: string; audience: string; file_path: string | null }>();
    if (error) {
      if (isMissingTable(error) || isMissingColumn(error)) return fail(503, 'unavailable', 'White papers are not available yet');
      throw error;
    }
    if (!row) return fail(404, 'not_found', 'Not found');
    if (!to.includes(row.audience as WhitePaperAudience)) return fail(403, 'forbidden', 'The academy manager removes academy items only');
    const del = await g.db.from('content_items').delete().eq('id', id).eq('category', WHITE_PAPER_CATEGORY);
    if (del.error) throw del.error;
    // The covers by name, there or not: removing a file that isn't there is no error.
    const files = [...(isPaperPath(row.file_path) ? [row.file_path] : []), ...COVER_KINDS.map((k) => coverPath(k, row.id))];
    const rm = await g.db.storage.from(CONTENT_FILES_BUCKET).remove(files);
    if (rm.error) console.error('[pro/white-papers/:id] file left behind:', errorCode(rm.error));
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    console.error('[pro/white-papers/:id] DELETE failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to delete the white paper'), { status: 500 });
  }
}
