import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { failed } from '@/lib/health-declaration/service';
import { managerReviews } from '@/lib/health-declaration/staff';

export const dynamic = 'force-dynamic';

/**
 * POST { declarationId } → "סימון כנבדק" by a manager who is over this member: { status }. From then on it is valid, and a coach
 * no longer sees "in check". 409 when the member signed again since the manager looked. Nothing is sent to anybody.
 */
export async function POST(request: Request, { params }: { params: Promise<{ athleteId: string }> }) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const body = (await request.json().catch(() => null)) as { declarationId?: unknown } | null;
    return await managerReviews(caller, (await params).athleteId, body?.declarationId);
  } catch (error) {
    return failed('admin/health-declaration/review', error);
  }
}
