import { apiError } from '@/lib/api-error';
import { answer, bodyOf, filesGate, folderId, trouble } from '@/lib/file-library/gate';
import { listFolders, makeFolder } from '@/lib/file-library/store';

export const dynamic = 'force-dynamic';

/** GET /api/admin/files/folders — every folder one can move to, with its way from the top. Admin only; behind `file_library`. */
export async function GET(request: Request) {
  const gate = await filesGate(request);
  if (gate.out) return gate.out;
  try {
    return answer(await listFolders(gate.db));
  } catch (err) {
    return trouble('GET /api/admin/files/folders', err);
  }
}

/** POST /api/admin/files/folders { name, parentId? } — a new folder. Admin only; logged. */
export async function POST(request: Request) {
  const gate = await filesGate(request);
  if (gate.out) return gate.out;
  const body = await bodyOf(request);
  const parent = folderId(body.parentId);
  if (parent === undefined) return apiError(400, 'bad folder');
  try {
    return answer({ item: await makeFolder(gate.db, { name: body.name, parent, me: gate.me }) });
  } catch (err) {
    return trouble('POST /api/admin/files/folders', err);
  }
}
