/**
 * Which `weekly_plans.status` values count as "the athletes were asked to run this".
 *
 * `pushed` is the whole week on watches; `partial` is some athletes' pushes having
 * failed, which still means the plan was published. `draft` is the coach mid-edit —
 * days move, pace bands change, workouts get rewritten — so nothing that judges a
 * run, or draws a target band on a chart, may read one.
 *
 * ONLY values of the Postgres enum `plan_status` (draft | pushed | partial, supabase/schema.sql)
 * may appear here. 'published' was added on 12-16 (#790) for builder-published weeks, but it is
 * not an enum value: Postgres rejects the whole `.in('status', [...])` (22P02 "invalid input value
 * for enum plan_status"), so every reader below got NO rows — rings, pack weeks, verdicts — and the
 * prod logs filled with the error at every app launch (R16, 12-21). The plan builder now writes
 * 'pushed' on publish (lib/plan-builder/server.ts), so its weeks are graded through 'pushed'.
 *
 * Shared so the places that attribute a run to a plan (the matcher, the
 * segments route, the feed badge) can't drift apart on what "published" means.
 */
export const PLAN_STATUSES = ['pushed', 'partial'] as const;

/**
 * The status a coach's SEND leaves on a trainee's plan row, whether or not a watch got it
 * (launch report BL6 / N5). A trainee on Strava only, a newcomer with no watch, or one whose
 * Garmin push failed was left on 'draft' — and every reader above skips a draft, so the
 * board said "✓ לפי התוכנית" while run detail showed no plan at all. The send IS the
 * publication; 'draft' stays for composer edits nobody sent. `partial` when other days of
 * the week were not part of this send (or the push did not land), `pushed` otherwise.
 */
export function sentPlanStatus(opts: { otherDays: boolean; delivered?: boolean }): 'pushed' | 'partial' {
  return opts.otherDays || opts.delivered === false ? 'partial' : 'pushed';
}
