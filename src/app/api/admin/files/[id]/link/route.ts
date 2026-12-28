import { apiError } from '@/lib/api-error';
import { answer, filesGate, trouble, UUID } from '@/lib/file-library/gate';
import { linkTo } from '@/lib/file-library/store';

export const dynamic = 'force-dynamic';

/** GET /api/admin/files/[id]/link?view=1 → { url, seconds } — a link of ten minutes: to look (images, PDF, video), or without `view` to download. Admin only. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await filesGate(request);
  if (gate.out) return gate.out;
  const { id } = await params;
  if (!UUID.test(id)) return apiError(404, 'Not found');
  try {
    return answer(await linkTo(gate.db, id.toLowerCase(), new URL(request.url).searchParams.get('view') === '1'));
  } catch (err) {
    return trouble('GET /api/admin/files/[id]/link', err);
  }
}
