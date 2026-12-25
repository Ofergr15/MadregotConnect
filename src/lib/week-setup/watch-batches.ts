import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { clubPaceGroupOf, type PaceGroupKey, type PaceGroupSource } from '@/lib/plans/pace-group';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { packCopies, packWeekForWatch } from '@/lib/plans/pack-copies';
import { selectedSessions } from '@/lib/plans/push-selection';
import { isAcademyOnly } from '@/lib/plans/scope';
import { membershipFor } from '@/lib/auth/membership';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import type { ParsedWorkout } from '@/lib/ai/types';

type Db = ReturnType<typeof createServerClient>;

interface Person {
  id: string; group_id: string | null; is_academy: boolean | null; approved: boolean | null; status: string | null;
  role: string | null; extra_roles: string[] | null; is_super_user: boolean | null;
}
/** Not let into the club yet (lib/auth/membership): nothing goes to their watch. */
const isWaiting = (a: Person) =>
  membershipFor(a, a.is_super_user === true || holdsStaffRole(heldRoles(a.role, a.extra_roles))) === 'pending';

async function packSources(supabase: Db, groups: unknown): Promise<PaceGroupSource[]> {
  const testOnly = await testOnlyGroupIds(supabase, { orThrow: true });
  return ((groups ?? []) as Array<{ id: string; pace_profile: { marathonGoal?: string | number } | null }>)
    .map((g) => ({ id: g.id, marathonGoal: g.pace_profile?.marathonGoal || '', testOnly: testOnly.has(g.id) }));
}
/** The pack whose week this runner is sent; null when the club week is not theirs. */
const packFor = (a: Person, sources: PaceGroupSource[]) => (isAcademyOnly(a) || isWaiting(a) ? null : clubPaceGroupOf(sources, a.group_id));
const PERSON = 'id, group_id, is_academy, approved, status, role, extra_roles, is_super_user';

/** Which of these a send of the club week reaches, by the rules of `watchBatches`. Throws when not read. */
export async function clubWeekGetters(supabase: Db, ids: string[]): Promise<Set<string>> {
  const [groupsRead, athletesRead] = await Promise.all([
    supabase.from('groups').select('id, pace_profile').eq('coach_id', COACH_ID).order('created_at', { ascending: true }),
    supabase.from('athletes').select(PERSON).in('id', ids).eq('status', 'active').eq('has_garmin', true),
  ]);
  const failed = groupsRead.error ?? athletesRead.error;
  if (failed) throw new Error(`club week runners: ${failed.message}`);
  const sources = await packSources(supabase, groupsRead.data);
  return new Set(((athletesRead.data ?? []) as unknown as Person[]).filter((a) => packFor(a, sources)).map((a) => a.id));
}

/**
 * The week's send to the watches, prepared on the server for the Saturday screen's last step
 * (lib/week-setup, 10-24) — the planner's own recipe (plan/new pushToAthletes), not a second
 * one: every active runner with Garmin, batched by pace group (lib/plans/pace-group, fastest
 * goal first, the groups in /api/groups' order), each group the whole week of its variant
 * (lib/plans/push-selection). The send itself is the same route the planner calls
 * (api/garmin/push-workouts). Personal weeks are a planner-sheet-only thing (never stored),
 * so a whole-week send here has none. `only`: a resend to these runners.
 *
 * Each pack's week comes from lib/plans/pack-copies, whichever way the week is stored. It used to
 * read group1/2/3 alone, so a week stored flat (`{ workouts }`: the plan builder, the PDF import)
 * gave no batches at all and the send that followed reached nobody and answered 200.
 * Left out: whoever is outside pace groups 1–3, academy-only trainees (their week is the one
 * their coach writes), and people still waiting for approval. This only prepares; it sends nothing.
 */
export async function watchBatches(supabase: Db, weekStart: string, only?: string[] | null): Promise<{
  planId: string; batches: Array<{ workouts: ParsedWorkout[]; athleteIds: string[] }>; runners: number;
} | null> {
  const [plansRead, groupsRead, athletesRead] = await Promise.all([
    supabase.from('weekly_plans').select('id, parsed_workouts, created_at').eq('coach_id', COACH_ID).is('athlete_id', null)
      .eq('week_start_date', weekStart).order('created_at', { ascending: false }).limit(1),
    supabase.from('groups').select('id, pace_profile').eq('coach_id', COACH_ID).order('created_at', { ascending: true }),
    supabase.from('athletes').select(PERSON).eq('coach_id', COACH_ID).eq('status', 'active').eq('has_garmin', true),
  ]);
  // A failed read is an error, never "nobody to send to".
  const failed = plansRead.error ?? groupsRead.error ?? athletesRead.error;
  if (failed) throw new Error(`watch batches: ${failed.message}`);
  const plan = (plansRead.data ?? [])[0] as { id: string; parsed_workouts: unknown } | undefined;
  if (!plan) return null;
  const sources = await packSources(supabase, groupsRead.data);
  const people = ((athletesRead.data ?? []) as unknown as Person[]).filter((a) => !only || only.includes(a.id));
  const byGroup: Record<PaceGroupKey, string[]> = { group1: [], group2: [], group3: [] };
  // Only pace groups 1–3 receive the club week (2026-12-01): no group2 default for the rest.
  for (const a of people) {
    const key = packFor(a, sources);
    if (key) byGroup[key].push(a.id);
  }
  const copies = packCopies(plan.parsed_workouts);
  const batches = (Object.entries(byGroup) as Array<[PaceGroupKey, string[]]>)
    .filter(([, ids]) => ids.length)
    .map(([g, ids]) => ({ workouts: copies ? selectedSessions(packWeekForWatch(copies, g), null) : [], athleteIds: ids }))
    .filter((b) => b.workouts.length);
  return { planId: plan.id, batches, runners: batches.reduce((a, b) => a + b.athleteIds.length, 0) };
}
