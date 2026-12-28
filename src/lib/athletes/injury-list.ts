import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { u21Among } from '@/lib/academy/u21';
import { viewingOwnOf } from '@/lib/auth/view-as';
import { errorCode } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { staffMaySeePain } from '@/lib/feedback/pain';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import type { AwayDbRow } from './away-server';
import type { AwayFields } from './away';
import { isUnder21 } from './injury-right';

type Db = ReturnType<typeof createServerClient>;

export interface InjuryListFields {
  /**
   * This caller may see this trainee's injury and pain, by the same rule as `mayMark` on api/athletes/[id]/availability
   * (./injury-right). The academy list's injury filter, and the pain reports it joins, hold only these. Not in the answer = left
   * out, with no reason: a word of its own would tell a coach the age.
   */
  injuryListed?: true;
  /** The day (Israel) the injury was marked, not the day it began. Only beside an injury that is in the answer already. */
  injurySince?: string;
}

/** Of a roster: whose injury may be listed, and since when it is marked. */
export interface InjuryList {
  of: Map<string, InjuryListFields>;
  /** It was not read who may be listed: "nobody" is not known. */
  unread: boolean;
}

/**
 * For the academy's members list. null while `injury_staff_only` is off for this caller: then the answer says nothing new.
 * `trainees`: the caller's own, or everybody for whoever runs the academy. Never those they only cover for.
 */
export async function injuryList(db: Db, caller: VerifiedCaller, trainees: Array<{ id: string; coachIds: string[] }>, rows: AwayDbRow[] | null, away: Map<string, AwayFields>): Promise<InjuryList | null> {
  if (!(await isFeatureEnabled('injury_staff_only', caller.athleteId, db).catch(() => false))) return null;
  const who = { athleteId: caller.athleteId, isSuperUser: caller.isSuperUser, roles: caller.roles ?? [caller.role] };
  const ids = trainees
    .filter((t) => !viewingOwnOf(caller, t.id) && staffMaySeePain(who, { isAcademy: true, academyCoachIds: t.coachIds }))
    .map((t) => t.id);
  if (!ids.length) return { of: new Map(), unread: false };
  try {
    const read = (cols: string) => db.from('athletes').select(cols).in('id', ids);
    const [births, u21] = await Promise.all([
      read('id, birth_date, is_youth').then((r) => (r.error && isMissingColumn(r.error, 'is_youth') ? read('id, birth_date') : r)),
      u21Among(db, ids),
    ]);
    if (births.error) throw births.error;
    const today = israelToday();
    const since = new Map((rows ?? []).map((r) => [r.id, r.availability_since]));
    const of = new Map<string, InjuryListFields>();
    for (const p of (births.data || []) as unknown as Array<{ id: string; birth_date?: string | null; is_youth?: boolean | null }>) {
      if (u21.has(p.id) || isUnder21(p, today)) continue;
      const at = away.get(p.id)?.availability === 'injured' ? new Date(since.get(p.id) ?? '') : null;
      of.set(p.id, { injuryListed: true, ...(at && !Number.isNaN(at.getTime()) ? { injurySince: israelToday(at) } : {}) });
    }
    return { of, unread: false };
  } catch (e) {
    console.error('[injury list] not read:', errorCode(e));
    return { of: new Map(), unread: true };
  }
}
