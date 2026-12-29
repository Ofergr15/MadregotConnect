import { NextResponse } from 'next/server';
import { notTheirTrainees } from '@/lib/academy/pairing-server';
import { mayWriteClubPlan } from '@/lib/auth/roles';
import { clubSwitchOn } from '@/lib/features/club-switch';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;
type Caller = { isSuperUser: boolean; role?: string | null; roles?: string[]; athleteId?: string | null };

/** The app and the web show `error` as it is; `code` is the pack send's, for the same reason. */
export const CLUB_WEEK_REFUSED = { error: 'השבוע של המועדון הוא של צוות המועדון. אפשר לקרוא אותו, ולכתוב ולשלוח שבועות רק למתאמנים שלך.', code: 'club_plan_role' } as const;
export const CLUB_RUNNER_REFUSED = { error: 'אפשר לכתוב ולשלוח שבוע אישי רק למתאמנים שלך באקדמיה. זה של צוות המועדון.', code: 'club_plan_role' } as const;

/**
 * May this staff caller write (save, publish, take back, delete, send) these weeks? `owners`: whose personal weeks, or null for
 * the club's. Null = yes. Asked after the staff gate and after `academyTraineesNotYours`, whose answers stay as they are.
 * Behind `club_week_club_staff_only`: off or not read = nobody is refused here. A super user, an admin and a club coach (also
 * one who is in the academy too) never are, and cost no read.
 */
export async function clubWeekDenied(caller: Caller | null | undefined, owners: string[] | null, db: Db): Promise<Response | null> {
  if (mayWriteClubPlan(caller)) return null;
  if (!(await clubSwitchOn('club_week_club_staff_only', db))) return null;
  if (!owners) return NextResponse.json(CLUB_WEEK_REFUSED, { status: 403 });
  return caller && !(await notTheirTrainees({ ...caller, athleteId: caller.athleteId ?? null }, owners)).length ? null : NextResponse.json(CLUB_RUNNER_REFUSED, { status: 403 });
}
