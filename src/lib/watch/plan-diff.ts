import { after } from 'next/server';
import { headers } from 'next/headers';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import type { createServerClient } from '@/lib/supabase/server';
import type { StoredPaceProfile } from '@/lib/garmin/types';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { packCopies, packWeekForWatch } from '@/lib/plans/pack-copies';
import { isManualPlan } from '@/lib/plans/scope-server';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { extractWorkouts } from '@/lib/plans/workout-parsing';
import { addDaysToDateStr, israelToday } from '@/lib/utils';

/**
 * Question 35: is what goes to a watch what the plan says NOW for that day? Only written down (`watch_plan_diff_log`,
 * default off): the send is not held, changed or waited for, and nothing that goes wrong here reaches it.
 *
 * One `client_events` row per day that differs, `kind` = 'watch_plan_diff', `route` = who sent, `message` = codes and
 * numbers only: `other_steps day=2 ahead=1 plan=same row=pushed`. No person, no name, no text of a workout. The table is the one
 * event log that is still there after two weeks (90 days, lib/retention/policy.ts); its readers ask for other kinds.
 * Read with:
 *   select route, split_part(message, ' ', 1) as reason, substring(message from 'plan=(\w+)') as plan,
 *          substring(message from 'row=(\w+)') as row_state, substring(message from 'ahead=(-?\d+)')::int as days_ahead, app_version, count(*) as sent_days,
 *          min(created_at) as first_at, max(created_at) as last_at
 *   from client_events where kind = 'watch_plan_diff' and created_at >= now() - interval '14 days'
 *   group by 1, 2, 3, 4, 5, 6 order by sent_days desc;   (a day sent twice counts twice)
 *
 *   other_workout  the day holds workouts, and none of this one's name
 *   other_steps    the same workout, with other steps, distances, targets or notes
 *   day_none       the day holds nothing now (or the plan is not there)
 *   plan_not_read  the plan could not be read: nothing is known
 *   `day`    days from the week's start (0 = Sunday) · `ahead` days from today in Israel
 *   `plan`   same = the row that was sent from; newer = a week given to the same people after it; none = the row is not
 *            there for that week any more; unread
 *   `row`    that row's own state. With `draft` the published week may be the one that was sent, and the difference only
 *            the draft saved over it: read those apart
 *
 * NOT a difference: another pack's paces (a club day matches when it is any pack's copy, or the undivided one), a range
 * written as a range, a workout that only has another name, and a session staff moved to another day for one person
 * (it is looked for under its own key). Both sides go through the same conversion before they are compared.
 */

export const WATCH_DIFF_FEATURE = 'watch_plan_diff_log' as const;
export const WATCH_DIFF_KIND = 'watch_plan_diff';

export type WatchSender = 'push-workouts' | 'plan-builder' | 'academy-resend' | 'academy-day' | 'academy-tools' | 'pack-move' | 'own-week' | 'own-day';
export type DiffReason = 'other_workout' | 'other_steps' | 'day_none' | 'plan_not_read';

type Db = ReturnType<typeof createServerClient>;
interface PlanRow { id: string; athlete_id: string | null; status: string | null; created_at: string | null; parsed_workouts: unknown }

export interface AboutToSend {
  supabase: Db;
  athleteId: string;
  /** Null = no week's plan stands behind it (a one-day session, a library workout for a pack): nothing to compare with. */
  planId: string | null;
  weekStartDate: string;
  workouts: ParsedWorkout[];
  paceProfile?: unknown;
  paceTarget: boolean;
  from?: WatchSender;
}

const isUp = (r: PlanRow) => r.status === 'pushed' || r.status === 'partial';

/** The week that stands now for whoever `planId` was for: that row, or one given to the same people after it. Pure. */
export function planNow(rows: PlanRow[], planId: string, athleteId: string): { row: PlanRow; newer: boolean } | null {
  const own = rows.find((r) => r.id === planId);
  // A race written for one runner is a row of its own beside their week: only it says what its day is.
  if (own && isManualPlan(own)) return { row: own, newer: false };
  if (!own) return null;
  const at = (r: PlanRow) => Date.parse(r.created_at ?? '') || 0;
  const later = rows
    .filter((r) => r.id !== own.id && r.athlete_id === own.athlete_id && (!r.athlete_id || r.athlete_id === athleteId) && isUp(r) && !isManualPlan(r) && at(r) > at(own))
    .sort((a, b) => at(b) - at(a))[0];
  return later ? { row: later, newer: true } : { row: own, newer: false };
}

const plainStep = (s: WorkoutStep): WorkoutStep => {
  const rest = { ...s };
  delete rest.groupPaces;
  delete rest.waits;
  if (rest.repeatSteps) rest.repeatSteps = rest.repeatSteps.map(plainStep);
  return rest;
};

/** Key order and absent-or-null do not matter: one side came out of the database, the other from a phone. */
const canonical = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(canonical);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x != null).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canonical(x)]));
};
const words = (s: string | undefined) => (s ?? '').trim().replace(/\s+/g, ' ');

/** The days that differ, one line each. Pure. */
export function planDifferences(o: {
  sending: ParsedWorkout[]; plan: unknown; club: boolean; paceProfile: StoredPaceProfile; paceTarget: boolean;
}): Array<{ day: number; reason: Exclude<DiffReason, 'plan_not_read'> }> {
  const flat = normalizeWorkoutParts({ workouts: extractWorkouts(o.plan).map((w) => ({ ...w, steps: w.steps ?? [] })) }).workouts as ParsedWorkout[];
  const grouped = !!o.plan && typeof o.plan === 'object' && 'group1' in o.plan;
  const copies = o.club || grouped ? packCopies(o.plan) : null;
  const lanes = [...(copies ? (['group1', 'group2', 'group3'] as const).map((k) => packWeekForWatch(copies, k)) : []), flat];
  const shape = (w: ParsedWorkout) => JSON.stringify(canonical(convertToGarminWorkout({ ...w, name: '' }, o.paceProfile, { paceTarget: o.paceTarget })));

  const worst = new Map<number, Exclude<DiffReason, 'plan_not_read'>>();
  const RANK = { other_steps: 0, other_workout: 1, day_none: 2 };
  for (const w of o.sending) {
    const plain = { ...w, steps: w.steps.map(plainStep) };
    const forms = new Set([shape(plain), ...(copies ? [shape(withGroupPaces([plain], copies)[0]!)] : [])]);
    let found = false, any = false, same = false;
    for (const lane of lanes) {
      const moved = w.originalKey ? lane.filter((x) => x.workoutKey === w.originalKey) : [];
      const there = (moved.length ? moved : lane.filter((x) => x.dayOfWeek === w.dayOfWeek)).filter((x) => x.steps?.length);
      any ||= there.length > 0;
      same ||= !!words(w.name) && there.some((x) => words(x.name) === words(w.name));
      if (there.some((x) => forms.has(shape(x)) || forms.has(shape({ ...x, steps: x.steps.map(plainStep) })))) { found = true; break; }
    }
    if (found) continue;
    const reason = !any ? 'day_none' : same ? 'other_steps' : 'other_workout';
    const had = worst.get(w.dayOfWeek);
    if (!had || RANK[reason] > RANK[had]) worst.set(w.dayOfWeek, reason);
  }
  return [...worst].sort(([a], [b]) => a - b).map(([day, reason]) => ({ day, reason }));
}

/** The app says its build in the user agent it sends anyway ("Madregot/123 CFNetwork/…"); a browser says none of ours. */
export const appBuildOf = (ua: string | null | undefined): string | null => /^Madregot\w*\/(\d[\d.]{0,15})(?:\s|$)/.exec(ua ?? '')?.[1] ?? null;

/** One read a minute per database client, whatever is being sent. */
const switchRead = new WeakMap<object, { at: number; on: Promise<boolean> }>();
function isOn(db: Db): Promise<boolean> {
  const known = switchRead.get(db);
  if (known && Date.now() - known.at < 60_000) return known.on;
  const on = enablementRows(WATCH_DIFF_FEATURE, db).then((rows) => resolveClubScope(WATCH_DIFF_FEATURE, rows ?? []), () => false);
  switchRead.set(db, { at: Date.now(), on });
  return on;
}

const rowState = (r: PlanRow) => (r.status === 'draft' || r.status === 'partial' || r.status === 'pushed' ? r.status : 'other');
const DAY_MS = 86_400_000;

async function compare(o: AboutToSend & { planId: string }): Promise<void> {
  if (!(await isOn(o.supabase))) return;
  const { data, error } = await o.supabase.from('weekly_plans').select('id, athlete_id, status, created_at, parsed_workouts')
    .eq('week_start_date', o.weekStartDate).or(`athlete_id.is.null,athlete_id.eq.${o.athleteId}`);
  const days = [...new Set(o.workouts.map((w) => w.dayOfWeek))].sort((a, b) => a - b);
  const now = error ? null : planNow((data ?? []) as unknown as PlanRow[], o.planId, o.athleteId);
  const found: Array<{ day: number; reason: DiffReason }> = error ? days.map((day) => ({ day, reason: 'plan_not_read' as const }))
    : !now ? days.map((day) => ({ day, reason: 'day_none' as const }))
      : planDifferences({ sending: o.workouts, plan: now.row.parsed_workouts, club: !now.row.athlete_id, paceProfile: (o.paceProfile || {}) as StoredPaceProfile, paceTarget: o.paceTarget });
  if (!found.length) return;

  let build: string | null = null;
  try { build = appBuildOf((await headers()).get('user-agent')); } catch { /* not inside a request */ }
  const today = Date.parse(`${israelToday()}T00:00:00Z`);
  const rows = found.map(({ day, reason }) => ({
    kind: WATCH_DIFF_KIND,
    route: o.from ?? 'unknown',
    message: `${reason} day=${day} ahead=${Math.round((Date.parse(`${addDaysToDateStr(o.weekStartDate, day)}T00:00:00Z`) - today) / DAY_MS)} plan=${now ? (now.newer ? 'newer' : 'same') : error ? 'unread' : 'none'}${now ? ` row=${rowState(now.row)}` : ''}`,
    app_version: build,
  }));
  const { error: lost } = await o.supabase.from('client_events').insert(rows);
  if (lost) console.warn('[watch-plan-diff] not kept', JSON.stringify(rows));
}

/** Called right before the workouts go. Returns at once and never throws. */
export function notePlanDiff(o: AboutToSend): void {
  try {
    const { planId } = o;
    const workouts = o.workouts.filter((w) => w.steps?.length);
    if (!planId || !workouts.length) return;
    const work = compare({ ...o, planId, workouts }).catch(() => { console.warn('[watch-plan-diff] could not compare'); });
    try { after(work); } catch { /* outside a request: it runs all the same */ }
  } catch { /* never the send's problem */ }
}
