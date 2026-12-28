import { isUnder21 } from '@/lib/athletes/injury-right';
import { joinedOn } from '@/lib/athletes/joined';
import { isCoreRunner } from '@/lib/core-runner';
import { resolveGroup } from '@/lib/utils';
import { AUDIENCES, type Audience } from './club';

/** Somebody who joined up to this many days ago is a new registrant. */
export const NEW_MEMBER_DAYS = 60;

export interface ReaderRow {
  status?: string | null; approved?: boolean | null; removed_at?: string | null; role?: string | null; is_core_runner?: boolean | null; is_academy?: boolean | null;
  group_id?: string | null; birth_date?: string | null; is_youth?: boolean | null; approved_at?: string | null; created_at?: string | null;
}

/**
 * Whose texts this person gets. Nobody's: who waits to be approved, who left, who is under 21, and who has no birth date on file:
 * nobody can say they are not (only here; the shared rule stays as it is).
 * `packs` is packs 1-3 of the club. An academy member (Teams or Online) is never in it, also with a pack to run with; `core` and `new`
 * they are like everybody.
 */
export function audiencesOf(p: ReaderRow | null | undefined, groupName: string | null | undefined, today: string): Audience[] {
  if (!p || p.status !== 'active' || p.approved === false || p.removed_at || !p.birth_date || isUnder21({ birth_date: p.birth_date, is_youth: p.is_youth }, today)) return [];
  const joined = joinedOn(p);
  const days = joined ? (Date.parse(today) - Date.parse(joined)) / 86_400_000 : NaN;
  const is: Record<Audience, boolean> = {
    core: isCoreRunner(p),
    new: days >= 0 && days <= NEW_MEMBER_DAYS,
    academy: p.is_academy === true,
    packs: p.is_academy !== true && resolveGroup(groupName).index >= 0,
  };
  return AUDIENCES.filter((a) => is[a]);
}
