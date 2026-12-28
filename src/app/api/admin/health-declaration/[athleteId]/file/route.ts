import { apiError } from '@/lib/api-error';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { fileKind } from '@/lib/health-declaration/files';
import { failed } from '@/lib/health-declaration/service';
import { managerFile } from '@/lib/health-declaration/staff';

export const dynamic = 'force-dynamic';

/** GET ?kind=pdf|signature → { url, expiresIn }: a link of one minute, for whoever may read this member's answers. Written down first, as the answers are. */
export async function GET(request: Request, { params }: { params: Promise<{ athleteId: string }> }) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const kind = fileKind(new URL(request.url).searchParams.get('kind'));
    if (!kind) return apiError(400, 'kind is pdf or signature', 'bad_request');
    return await managerFile(caller, (await params).athleteId, kind);
  } catch (error) {
    return failed('admin/health-declaration/file', error);
  }
}
