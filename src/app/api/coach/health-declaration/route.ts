import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { failed } from '@/lib/health-declaration/service';
import { coachList } from '@/lib/health-declaration/staff';

export const dynamic = 'force-dynamic';

/** Which of a coach's own runners are "in check" (health declaration): { inCheck, notFilled: [{ athleteId, name }] }. Never why. `notFilled` is for an academy coach's own trainees alone, else []. */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    return denied ?? (await coachList(caller));
  } catch (error) {
    return failed('coach/health-declaration', error);
  }
}
