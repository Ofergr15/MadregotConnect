import { apiError } from '@/lib/api-error';
import { answer, filesGate, trouble, UUID } from '@/lib/file-library/gate';
import { confirmUpload } from '@/lib/file-library/store';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/** POST /api/admin/files/[id]/confirm — the file was sent: its size and first bytes are read from storage, and only then it is shown. Admin only; logged. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await filesGate(request);
  if (gate.out) return gate.out;
  const { id } = await params;
  if (!UUID.test(id)) return apiError(404, 'Not found');
  try {
    return answer({ item: await confirmUpload(gate.db, id.toLowerCase(), gate.me) });
  } catch (err) {
    return trouble('POST /api/admin/files/[id]/confirm', err);
  }
}
