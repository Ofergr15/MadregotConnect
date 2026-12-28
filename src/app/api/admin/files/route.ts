import { apiError } from '@/lib/api-error';
import { answer, filesGate, folderId, trouble } from '@/lib/file-library/gate';
import { listFolder, listTrash, search } from '@/lib/file-library/store';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/files?folder=<id> | ?q=<part of a name> | ?trash=1 — one folder of the club's file library with the way to it, a search
 * in all of it, or the trash. Admin only; behind `file_library` (off = 404). Not set up = 503 `not_set_up`, never an empty list.
 */
export async function GET(request: Request) {
  const gate = await filesGate(request);
  if (gate.out) return gate.out;
  const q = new URL(request.url).searchParams;
  const folder = folderId(q.get('folder'));
  if (folder === undefined) return apiError(400, 'bad folder');
  try {
    if (q.get('trash') === '1') return answer(await listTrash(gate.db));
    if (q.has('q')) return answer(await search(gate.db, q.get('q') ?? ''));
    return answer(await listFolder(gate.db, folder));
  } catch (err) {
    return trouble('GET /api/admin/files', err);
  }
}
