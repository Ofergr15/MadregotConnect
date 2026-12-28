import { apiError } from '@/lib/api-error';
import { fileKind, fileLink } from '@/lib/health-declaration/files';
import { failed, memberGate, newestSignature, NO_STORE, off } from '@/lib/health-declaration/service';

export const dynamic = 'force-dynamic';

/** GET ?kind=pdf|signature → { url, expiresIn }: a link of one minute to the caller's own newest signed declaration. */
export async function GET(request: Request) {
  try {
    const g = await memberGate(request);
    if (g.denied) return g.denied;
    const kind = fileKind(new URL(request.url).searchParams.get('kind'));
    if (!kind) return apiError(400, 'kind is pdf or signature', 'bad_request');
    const row = await newestSignature(g.db, g.athleteId);
    const path = kind === 'pdf' ? row?.pdf_path : row?.signature_path;
    return path ? Response.json(await fileLink(g.db, path, kind), { headers: NO_STORE }) : off();
  } catch (error) {
    return failed('health-declaration/file', error);
  }
}
