import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { failed } from '@/lib/health-declaration/service';
import { managerList } from '@/lib/health-declaration/staff';

export const dynamic = 'force-dynamic';

/**
 * The health declarations of whoever the caller may read: the owner and admins (club), the academy manager (academy members), an academy
 * coach (their own trainees): { version, scope, notShown, members: [{ athleteId, name, status, validUntil, signedAt, version }] }. Never an
 * answer, and not why a form waits. Everybody else, a club coach too: 403.
 * 404 while the switch is off or there is no approved text.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    return denied ?? (await managerList(caller));
  } catch (error) {
    return failed('admin/health-declaration', error);
  }
}
