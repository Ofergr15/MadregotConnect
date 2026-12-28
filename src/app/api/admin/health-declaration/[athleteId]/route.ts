import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { failed } from '@/lib/health-declaration/service';
import { managerRead } from '@/lib/health-declaration/staff';

export const dynamic = 'force-dynamic';

/**
 * One member's newest health declaration with its answers, for whoever may read them (`mayReadAnswers`, lib/health-declaration/rules).
 * Each opening is written down first: who, whose, when. 403 for everybody else, 404 for a member who is not theirs.
 */
export async function GET(request: Request, { params }: { params: Promise<{ athleteId: string }> }) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    return denied ?? (await managerRead(caller, (await params).athleteId));
  } catch (error) {
    return failed('admin/health-declaration/one', error);
  }
}
