import { apiError } from '@/lib/api-error';
import { answer, bodyOf, filesGate, folderId, trouble } from '@/lib/file-library/gate';
import { startUpload } from '@/lib/file-library/store';

export const dynamic = 'force-dynamic';

/**
 * POST /api/admin/files/upload { name, size, parentId? } → { id, url, contentType } — where to PUT one file, straight to storage: the host
 * refuses bodies over 4.5 MB. Nobody sees it before POST /api/admin/files/[id]/confirm. Admin only; type and size are checked here and there.
 */
export async function POST(request: Request) {
  const gate = await filesGate(request);
  if (gate.out) return gate.out;
  const body = await bodyOf(request);
  const parent = folderId(body.parentId);
  if (parent === undefined) return apiError(400, 'bad folder');
  try {
    return answer(await startUpload(gate.db, { name: body.name, size: body.size, parent, me: gate.me }));
  } catch (err) {
    return trouble('POST /api/admin/files/upload', err);
  }
}
