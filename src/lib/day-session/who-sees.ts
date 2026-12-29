import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID, isSuperUser } from '@/lib/constants';
import { heldRoles } from '@/lib/auth/roles';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import type { ParsedWorkout } from '@/lib/ai/types';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { pickPlan, withoutDraftsFor } from '@/lib/plans/scope';
import { isManualPlan, noClubWeekIds, ownPlanRowsCount, withoutOwnRows } from '@/lib/plans/scope-server';
import { personalDates } from '@/lib/plans/personal-week';
import { onlineApart } from '@/lib/academy/online-apart';
import { approvedForWatch } from '@/lib/watch/approved';
import { planWeekStartOf } from '@/lib/utils';
import { mayEditDaySession } from './model';
import { haveSecond } from './second';
import { mergeDaySessions } from './week-merge';

type Db = ReturnType<typeof createServerClient>;
type OwnRow = { athlete_id: string; parsed_workouts: unknown; status: string | null };

/** Ids per request: they travel in the address. */
const PAGE = 100;

/**
 * Of these people, the ones who can see the one-day session of `date` (R2-09): who is told of it, and who is
 * asked in the evening whether they come (api/cron/tick). Each rule is asked
 * where it lives, none is written again here:
 *   - somebody the club has not let in, or removed (lib/watch/approved);
 *   - somebody with no club week: a youth, and an academy trainee with no pack (noClubWeekIds);
 *   - somebody whose own week has a workout of theirs on that date: their week shows that one (week-merge).
 *   - somebody whose pack has the date's second session (`day_session_second`): theirs is that one.
 * A day the CLUB's week already has a session on hides it from nobody here: the pack's page and the pack leader's screen
 * show the one-day session on that date, and it goes to the watches.
 * Whoever may edit one-day sessions has the list of them, so they see it whatever their own week holds.
 * `practice`: about the club's practice and not a workout in somebody's week (the evening "are you coming?"): their own
 * week is not asked, because a trainee with a pack may come whatever is in it.
 * With `academy_online_apart` on, a trainee the staff marked online is not asked it at all; not read = asked, as before.
 * THROWS when any of it was not read: "could not tell" is neither "sees it" nor "does not".
 */
export async function whoOfTheseSees(db: Db, ids: string[], date: string, opts: { practice?: boolean } = {}): Promise<string[]> {
  const pages = Array.from({ length: Math.ceil(ids.length / PAGE) }, (_, i) => ids.slice(i * PAGE, (i + 1) * PAGE));
  return (await Promise.all(pages.map((p) => onePage(db, p, date, !!opts.practice)))).flat();
}

type RightsRow = { id: string; role?: string | null; email?: string | null; extra_roles?: unknown; is_super_user?: boolean | null };

/** Of these, whoever may edit one-day sessions, by every role they hold (as lib/auth/row-powers reads one member's). */
async function editorsOf(db: Db, ids: string[]): Promise<ReadonlySet<string>> {
  let later = ['extra_roles', 'is_super_user'];
  for (;;) {
    const { data, error } = await db.from('athletes').select(['id', 'role', 'email', ...later].join(', ')).in('id', ids);
    if (!error) {
      return new Set(((data || []) as unknown as RightsRow[]).filter((a) => mayEditDaySession({
        isSuperUser: a.is_super_user === true || isSuperUser(a.email), role: a.role, roles: heldRoles(a.role, a.extra_roles),
      })).map((a) => a.id));
    }
    // A database without a later column has nobody with that right.
    const gone = later.find((c) => isMissingColumn(error, c));
    if (!gone) throw error;
    later = later.filter((c) => c !== gone);
  }
}

async function onePage(db: Db, ids: string[], date: string, practice: boolean): Promise<string[]> {
  const week = planWeekStartOf(date);
  const [approved, editors, noClub, apart, rows, second] = await Promise.all([
    approvedForWatch(db, ids, { orThrow: true }),
    editorsOf(db, ids),
    noClubWeekIds(db, ids),
    practice ? onlineApart(db) : new Set<string>(),
    practice ? [] : fetchAllRows<OwnRow>((from, to) => db.from('weekly_plans').select('id, athlete_id, parsed_workouts, status')
      .eq('coach_id', COACH_ID).in('athlete_id', ids).eq('week_start_date', week)
      .order('created_at').order('id').range(from, to) as never),
    practice ? new Set<string>() : haveSecond(db, ids, date),
  ]);
  const seen = await Promise.all(ids.map(async (id) => {
    if (!approved.has(id)) return false;
    if (editors.has(id)) return true;
    if (noClub.has(id) || apart.has(id) || second.has(id)) return false;
    return !(await ownWorkoutOn(rows.filter((r) => r.athlete_id === id), id, week, date));
  }));
  return ids.filter((_, i) => seen[i]);
}

/** The week this person reads is their own, and it has a workout of theirs on the date. */
async function ownWorkoutOn(rows: OwnRow[], id: string, week: string, date: string): Promise<boolean> {
  const sent = withoutDraftsFor(rows, false, true);
  if (!sent.length) return false;
  let unread = false;
  const counts = await ownPlanRowsCount(id, () => { unread = true; });
  if (unread) throw new Error('whoOfTheseSees: whose week it is was not read');
  const plan = pickPlan(withoutOwnRows(sent, counts), id);
  if (!plan) return false;
  // In a week written by hand only these days are theirs; the others are the club's.
  if (isManualPlan(plan)) return personalDates(plan, week).includes(date);
  const day = { dayOfWeek: new Date(`${date}T12:00:00Z`).getUTCDay(), workoutKey: `day:${date}`, steps: [] } as unknown as ParsedWorkout;
  return !mergeDaySessions(plan.parsed_workouts, [day]).workouts.includes(day);
}
