import { hasRole } from '@/lib/auth/roles';
import { COACH_ID } from '@/lib/constants';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { isAcademyManager } from './pairing-server';
import { coverStart } from './coach-cover';
import { coveredTrainees } from './coach-cover-server';
import { traineeIdsOfCoach } from './trainee-coaches';

type Db = { from: (table: string) => any };

/**
 * Whose records a STAFF caller may read in a club-wide list (launch report BL9 / N8c, N8d).
 *
 * "Staff" includes academy coaches, and the club-wide lists — workout feedback with pain
 * details, pending benchmark results — handed an academy coach every club member's rows.
 *
 *  - `null` — the whole club: the super user, an admin, an approver, a club `coach`;
 *  - every academy member — an academy manager (the academy is theirs, the club is not);
 *  - the caller's own trainees — an academy coach.
 */
export interface ScopeCaller {
  isSuperUser: boolean;
  canApprove?: boolean;
  athleteId: string | null;
  role?: string | null;
  roles?: string[];
}

export function isClubStaff(caller: ScopeCaller): boolean {
  return caller.isSuperUser || !!caller.canApprove || hasRole(caller, 'admin') || hasRole(caller, 'coach');
}

/**
 * `orThrow`: an academy coach whose trainees could not be read gets an error; without it, nobody (their lists look empty).
 * `cover`: with the trainees this coach covers today (./coach-cover-server.ts), for who hears and for what is of now. A list of
 * what was written asks `staffScopeSince`.
 */
export async function staffAthleteScope(supabase: Db, caller: ScopeCaller, opts: { orThrow?: boolean; cover?: boolean } = {}): Promise<Set<string> | null> {
  if (isClubStaff(caller)) return null;
  if (isAcademyManager({ isSuperUser: caller.isSuperUser, role: caller.role, roles: caller.roles })) {
    // Thrown, not an empty set: every list would then say "nothing here" to the one who runs the academy.
    const { data, error } = await supabase.from('athletes').select('id').eq('coach_id', COACH_ID).eq('is_academy', true);
    if (error && !isMissingColumn(error)) throw error;
    return new Set(((data || []) as Array<{ id: string }>).map((r) => r.id));
  }
  if (!caller.athleteId) return new Set();
  const own = opts.orThrow
    ? await traineeIdsOfCoach(supabase as never, caller.athleteId, { orThrow: true })
    : await traineeIdsOfCoach(supabase as never, caller.athleteId).catch(() => [] as string[]);
  return new Set(opts.cover ? [...own, ...(await coveredTrainees(supabase as never, caller.athleteId)).keys()] : own);
}

/**
 * The same with the covered ones, for a list of what was written. `from`: those who are in it only by a cover, each with the
 * moment (ms) before which nothing of theirs is shown or counted (`openFrom`), and `to` the last day of it. Whoever is not in `from` is read whole.
 */
export async function staffScopeSince(supabase: Db, caller: ScopeCaller, opts: { orThrow?: boolean } = {}): Promise<{ scope: Set<string> | null; from: Map<string, number>; to: Map<string, string> }> {
  const own = await staffAthleteScope(supabase, caller, opts);
  if (!own || isAcademyManager({ isSuperUser: caller.isSuperUser, role: caller.role, roles: caller.roles })) return { scope: own, from: new Map(), to: new Map() };
  const covered = [...await coveredTrainees(supabase as never, caller.athleteId)].filter(([id]) => !own.has(id));
  return { scope: new Set([...own, ...covered.map(([id]) => id)]), from: new Map(covered.map(([id, c]) => [id, coverStart(c)])), to: new Map(covered.map(([id, c]) => [id, c.to])) };
}

export function inScope<T>(rows: T[] | null | undefined, scope: Set<string> | null, idOf: (r: T) => string | null | undefined): T[] {
  const list = rows || [];
  if (!scope) return list;
  return list.filter((r) => {
    const id = idOf(r);
    return !!id && scope.has(id);
  });
}
