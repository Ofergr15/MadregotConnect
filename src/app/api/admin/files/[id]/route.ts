import { apiError } from '@/lib/api-error';
import { answer, bodyOf, filesGate, folderId, trouble, UUID } from '@/lib/file-library/gate';
import { change, type Change } from '@/lib/file-library/store';

export const dynamic = 'force-dynamic';

/**
 * PATCH /api/admin/files/[id] { action: 'rename', name } | { action: 'move', to: <folder or null> } | { action: 'trash' } | { action: 'restore' }.
 * Admin only; each change is logged. The trash is a mark: nothing is deleted. `toTop`: its folder is gone, so it is at the top now.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await filesGate(request);
  if (gate.out) return gate.out;
  const { id } = await params;
  if (!UUID.test(id)) return apiError(404, 'Not found');
  const body = await bodyOf(request);
  const to = folderId(body.to);
  let ask: Change;
  if (body.action === 'rename') ask = { action: 'rename', name: body.name };
  else if (body.action === 'move' && to !== undefined && 'to' in body) ask = { action: 'move', to };
  else if (body.action === 'trash' || body.action === 'restore') ask = { action: body.action };
  else return apiError(400, 'bad change');
  try {
    return answer(await change(gate.db, id.toLowerCase(), ask, gate.me));
  } catch (err) {
    return trouble('PATCH /api/admin/files/[id]', err);
  }
}
