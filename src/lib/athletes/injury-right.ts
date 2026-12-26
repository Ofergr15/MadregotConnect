import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { coachIdsForWrite } from '@/lib/academy/trainee-coaches';
import { staffMaySeePain } from '@/lib/feedback/pain';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';

type Db = ReturnType<typeof createServerClient>;

/**
 * WHO MARKS AN INJURY AND CLEARS IT (Ofer, 25.12), where only staff may: whoever may see this runner's pain
 * (`staffMaySeePain`). A club runner: the club's coaches and the admins. An academy trainee: their own coach, the academy
 * managers and the admins, and that goes for a trainee who is on staff too. Other staff about themselves: they may.
 * Under 21: nobody, until it is decided.
 */
export type InjuryRight = 'may' | 'not_staff' | 'not_theirs' | 'under_21';

export interface InjuryAccess {
  right: InjuryRight;
  /** The day it was marked, too: for the runner and for whoever may mark it. Nothing for an under-21. */
  sees: boolean;
}

interface PersonRow { is_academy: boolean | null; birth_date?: string | null; is_youth?: boolean | null }

/** Marked as youth, or not 21 yet by the birth date. With neither there is nothing to tell it from. */
export function isUnder21(p: Pick<PersonRow, 'birth_date' | 'is_youth'>, today = israelToday()): boolean {
  if (p.is_youth === true) return true;
  const born = typeof p.birth_date === 'string' ? p.birth_date.slice(0, 10) : '';
  return born > `${Number(today.slice(0, 4)) - 21}${today.slice(4)}`;
}

/** null = it could not be read: then nobody marks and nobody clears. */
export async function injuryAccess(db: Db, caller: VerifiedCaller, runnerId: string): Promise<InjuryAccess | null> {
  try {
    const read = (cols: string) => db.from('athletes').select(cols).eq('id', runnerId).maybeSingle();
    let res = await read('is_academy, birth_date, is_youth');
    if (res.error && isMissingColumn(res.error, 'is_youth')) res = await read('is_academy, birth_date'); // before 414: no youth
    if (res.error || !res.data) return null;
    const runner = res.data as unknown as PersonRow;
    const self = !!caller.athleteId && caller.athleteId === runnerId;
    const under21 = isUnder21(runner);
    if (!caller.isStaff && !caller.isSuperUser) return { right: 'not_staff', sees: self && !under21 };

    const isAcademy = runner.is_academy === true;
    const who = { athleteId: caller.athleteId, isSuperUser: caller.isSuperUser, roles: caller.roles ?? [caller.role] };
    let may = (self && !isAcademy) || staffMaySeePain(who, { isAcademy, academyCoachIds: [] });
    if (!may && isAcademy) {
      const academyCoachIds = await coachIdsForWrite(db, runnerId);
      if (!academyCoachIds) return null;
      may = staffMaySeePain(who, { isAcademy, academyCoachIds });
    }
    if (!may) return { right: 'not_theirs', sees: self && !under21 };
    return under21 ? { right: 'under_21', sees: false } : { right: 'may', sees: true };
  } catch {
    return null;
  }
}
