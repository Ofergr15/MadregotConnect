import { createHash } from 'crypto';
import type { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { selectKnownColumns } from '@/lib/supabase/schema-drift';
import { notifyAthletes, type NotifyAthleteOptions } from '@/lib/push';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { splitGivenPlans } from '@/lib/plans/given-plan';
import { isManualPlan } from '@/lib/plans/scope-server';
import { isPushCategoryMuted } from '@/lib/notifications/prefs';
import { planChangedCopyFor, planWeekCopy, type PlanAudience } from '@/lib/notifications/catalog';
import { workoutLine } from '@/lib/notifications/watch-push-copy';
import { planPushedUrl } from '@/lib/academy/member-links';
import { trackOf } from '@/lib/academy/online';
import { hasSteps } from '@/lib/plans/workout-parsing';
import { addDaysToDateStr, israelNow, israelToday } from '@/lib/utils';
import { israelWallToUtc } from './schedule';

/**
 * "There is a plan for the week", once per runner and week (item 153, switch `saturday_plan_push`, off by default).
 *
 * THE RECORD: one `scheduled_notifications` row per runner and week, whose primary key is made of them (`toldId`), so
 * the database itself refuses the second one and no migration is needed. It is written BEFORE the message goes out, by
 * every door that tells: the publish message, a timed publish, the watch push, the round hour and Saturday 18:00
 * (week-told-clock.ts). A record that could not be written = nothing is sent. Its status is not one that any inbox,
 * sender or ledger reader looks at. The club's week and a trainee's own are two plans with a record each: a trainee who
 * is in a pack too hears of their own week also after the club's, and never of the club's once they have their own.
 */
type Db = ReturnType<typeof createServerClient>;

export const PLAN_TELL_FEATURE = 'saturday_plan_push' as const;
export const TOLD_KIND = 'plan_told';
/** People per claim: a run that is cut leaves at most this many recorded and not told. */
const TELL_BATCH = 25;

/** One switch for the whole club. A failed read is off: every door does what it did before. */
export const planTellOn = async (db: Db): Promise<boolean> => (await planTellSince(db)) !== null;

/** Since when it is on (epoch ms), or null = off. A week that went up before that was told of with nothing recorded. */
export async function planTellSince(db: Db): Promise<number | null> {
  try {
    const { rows, failed } = await readEnablementRows([PLAN_TELL_FEATURE], db);
    if (failed || !resolveClubScope(PLAN_TELL_FEATURE, rows ?? [])) return null;
    return ms((rows ?? []).find((r) => r.scope_type === 'club' && r.enabled)?.set_at);
  } catch {
    return null;
  }
}

export type Whose = 'club' | 'own';
/** The record's id: always the same for this runner and this week. */
export function toldId(week: string, athleteId: string, whose: Whose): string {
  const h = createHash('sha256').update(`plan-told:${whose}:${week.slice(0, 10)}:${athleteId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Records these runners as told of this week. Answers who was NOT told before; null = not known, so nobody may be told. */
export async function claimTold(db: Db, week: string, whose: Whose, athleteIds: string[], door: string): Promise<string[] | null> {
  const byId = new Map(athleteIds.map((id) => [toldId(week, id, whose), id]));
  if (!byId.size) return [];
  const at = new Date().toISOString();
  try {
    const { data, error } = await db.from('scheduled_notifications').upsert([...byId].map(([id, athleteId]) => ({
      id, kind: TOLD_KIND, title_he: 'plan told', body_he: door, url: `#ledger:plan-told:${week.slice(0, 10)}`,
      audience_type: 'athlete', audience_id: athleteId, schedule_type: 'now', status: 'cancelled', last_sent_at: at, sent_count: 0,
    })), { onConflict: 'id', ignoreDuplicates: true }).select('id');
    if (error) throw error;
    return ((data ?? []) as Array<{ id: string }>).flatMap((r) => byId.get(r.id) ?? []);
  } catch (e) {
    console.error('[plan-told] not recorded, so nobody is told', door, week, byId.size, (e as { code?: string })?.code ?? (e as Error)?.name);
    return null;
  }
}

/** Of these, who has the record. Throws when it could not be read. */
export async function toldOfWeek(db: Db, week: string, whose: Whose, athleteIds: string[]): Promise<Set<string>> {
  const byId = new Map(athleteIds.map((id) => [toldId(week, id, whose), id]));
  const out = new Set<string>();
  const ids = [...byId.keys()];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('scheduled_notifications').select('id').in('id', ids.slice(i, i + 100));
    if (error) throw error;
    for (const r of (data ?? []) as Array<{ id: string }>) out.add(byId.get(r.id)!);
  }
  return out;
}

const QUIET_FROM = 22, QUIET_TO = 7;
/** May a message nobody pressed "send" for go out at this hour (Israel)? */
export const tellingHour = (now: Date) => { const { hour } = israelNow(now); return hour >= QUIET_TO && hour < QUIET_FROM; };

/**
 * The next round hour in Israel, never between 22:00 and 07:00 (then 07:00). Israel's clock differs from UTC by whole
 * hours on both sides of a clock change, so the next round hour is the next one in UTC too. On a Saturday before 18:00
 * it is by itself never later than 18:00.
 */
export function nextRoundHour(at: Date): Date {
  const next = new Date((Math.floor(at.getTime() / 3_600_000) + 1) * 3_600_000);
  if (tellingHour(next)) return next;
  const day = israelToday(next);
  return new Date(israelWallToUtc(israelNow(next).hour >= QUIET_FROM ? addDaysToDateStr(day, 1) : day, QUIET_TO));
}

/** The trainees whose own week was given to them. `unread`: whose week could not be read; they are told of nothing now. */
export interface Own { given: Set<string>; unread: Set<string> }
export async function ownWeeks(db: Db, week: string): Promise<Own> {
  type Row = { id: string; athlete_id: string; week_start_date: string; status: string | null; parsed_workouts: unknown };
  const rows = await fetchAllRows<Row>((from, to) => db.from('weekly_plans').select('id, athlete_id, week_start_date, status, parsed_workouts')
    .eq('week_start_date', week).not('athlete_id', 'is', null).order('id').range(from, to));
  // Written by hand over the club's week: that person's week is the club's, with a day of their own.
  const coached = rows.filter((r) => !isManualPlan(r));
  if (!coached.length) return { given: new Set(), unread: new Set() };
  const { given, unread } = await splitGivenPlans(db, coached);
  // Only while they are in the academy, as every send of a trainee's week.
  const ids = [...new Set(given.map((r) => r.athlete_id))];
  const { data, error } = ids.length ? await db.from('athletes').select('id, is_academy').in('id', ids) : { data: [], error: null };
  if (error) throw error;
  const inAcademy = new Set(((data ?? []) as Array<{ id: string; is_academy: boolean | null }>).filter((a) => a.is_academy).map((a) => a.id));
  return { given: new Set(ids.filter((id) => inAcademy.has(id))), unread: new Set(unread.map((r) => r.athlete_id)) };
}

interface ToldVersion {
  state: string; published_at: string | null; week_start: string;
  publish_opts: { notify?: boolean; announce?: 'now' | 'hour' } | null;
  source?: { takenBackAt?: string; kind?: string; quiet?: boolean } | null;
}
/** Whoever put it up asked to say nothing: the publish without a message, a send with "tell the runners" off. */
export const saysNothing = (v: ToldVersion) => v.publish_opts?.notify === false || v.source?.quiet === true;
const ms = (v: string | null | undefined) => Date.parse(v ?? '') || 0;

/** The week that stands, and the publishes since it was last taken back, first to last. Null = nothing is published. */
export function standing<V extends ToldVersion>(versions: V[]): { live: V; since: V[] } | null {
  const live = versions.find((v) => v.state === 'published' && v.published_at);
  if (!live) return null;
  const back = Math.max(0, ...versions.filter((v) => v.state === 'unpublished').map((v) => ms(v.source?.takenBackAt ?? v.published_at)));
  const since = versions.filter((v) => (v.state === 'published' || v.state === 'superseded') && ms(v.published_at) > back)
    .sort((a, b) => ms(a.published_at) - ms(b.published_at));
  return { live, since };
}

/** Of those publishes, the first that was not asked to say nothing. */
export const firstTelling = <V extends ToldVersion>(versions: V[]): V | undefined => standing(versions)?.since.find((v) => !saysNothing(v));

/**
 * When this week's runners are told by themselves, or null: the publish told them, or was asked not to. It counts from
 * the first publish that had no choice, so a week replaced before its hour is told once, at that hour, as it is by then.
 * No choice = `announce: 'hour'`, or a week that another door published (no publish_opts: the web planner); of those only
 * this week and the next, not one written further ahead. Not the academy's day tools: they tell at once, or the coach
 * asked them not to (`quiet`), and nothing on the version says which. Saturday 18:00 is there for those.
 */
export function tellAt(versions: ToldVersion[], today: string): Date | null {
  const first = firstTelling(versions);
  // The last publish was asked to say nothing: it says nothing for the one it replaced either.
  if (!first || saysNothing(standing(versions)!.live)) return null;
  const opts = first.publish_opts;
  const daysAhead = (Date.parse(`${first.week_start.slice(0, 10)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
  const chosen = typeof opts?.notify === 'boolean' || first.source?.kind === 'academy';
  if (opts?.announce !== 'hour' && (chosen || daysAhead > 7)) return null;
  return nextRoundHour(new Date(first.published_at!));
}

export interface TellWeek {
  week: string;
  /** Null = the club's week. A runner's id = that trainee's own week, `workouts` in it. */
  who: string | null;
  workouts?: ParsedWorkout[];
  /** The coach's own words, sent as written. */
  message?: string | null;
  /** "Week X of the preparation": only the number the coach typed. */
  prepWeek?: number | null;
  door: 'publish' | 'round-hour' | 'saturday';
  /** A person pressed "send now" for a week some were told of before (it was taken back since): those get "updated". */
  again?: boolean;
  /** Date.now() from which nobody more is taken. Whoever is left was not recorded, so the next run finds them. */
  until?: number;
}
export interface Told { told: string[]; already: string[]; failed: boolean }

type Person = { id: string; is_academy?: boolean | null; academy_track?: string | null; notification_prefs?: Record<string, unknown> | null };

/** Tells these runners, each one who was not told yet of this week. Never throws. */
export async function tellWeek(db: Db, t: TellWeek, athleteIds: string[]): Promise<Told> {
  const out: Told = { told: [], already: [], failed: false };
  if (!athleteIds.length) return out;
  const { data, error } = await selectKnownColumns(
    (cols) => db.from('athletes').select(cols).in('id', athleteIds), 'id, is_academy, academy_track, notification_prefs');
  if (error) {
    console.error('[plan-told] the runners were not read, so nobody is told', t.door, t.week, athleteIds.length, (error as { code?: string }).code ?? '');
    return { ...out, failed: true };
  }
  const people = new Map(((data ?? []) as unknown as Person[]).map((p) => [p.id, p]));
  const workouts = (t.workouts ?? []).filter(hasSteps);
  const days = workouts.map((w) => w.dayOfWeek);
  const ids = athleteIds.filter((id) => people.has(id));
  for (let i = 0; i < ids.length; i += TELL_BATCH) {
    if (t.until !== undefined && Date.now() >= t.until) break;
    const batch = ids.slice(i, i + TELL_BATCH);
    const mine = await claimTold(db, t.week, t.who ? 'own' : 'club', batch, t.door);
    if (!mine) { out.failed = true; continue; }
    const before = batch.filter((id) => !mine.includes(id));
    out.told.push(...mine);
    out.already.push(...before);
    const base = (id: string) => ({ athleteId: id, url: planPushedUrl(!!t.who, t.week, days), tag: `plan-week-${t.week}` });
    await notifyAthletes([
      ...mine.map((id): NotifyAthleteOptions => {
        const p = people.get(id)!;
        const audience: PlanAudience = !t.who ? 'pack' : trackOf(p.academy_track);
        // "Tell me when the plan is up" is its own switch: whoever closed the plan messages and asked for this one still gets it.
        const own = isPushCategoryMuted('program', p.notification_prefs) && p.notification_prefs?.plan_ready === true;
        return {
          ...base(id), ...(own ? { kind: 'plan_ready', category: 'plan_ready' } : { kind: 'plan_published', category: 'program' }),
          copy: (locale) => planWeekCopy(locale, {
            audience, week: t.week, message: t.message ?? null, prepWeek: t.prepWeek ?? null,
            workouts: audience === 'online' ? workouts.map((w) => ({ day: w.dayOfWeek, text: workoutLine(w, locale, {}, true) })) : [],
          }),
        };
      }),
      ...(t.again ? before : []).map((id): NotifyAthleteOptions => ({
        ...base(id), kind: 'plan_changed', category: 'program', copy: (locale) => planChangedCopyFor(locale, { week: t.week, body: t.message ?? null }),
      })),
    ]);
  }
  return out;
}

/**
 * Another message about this runner's workouts is about to go out (they are on the watch, a session was saved): may it?
 * It records the runner as told. For a week that has not begun, whoever was told already does not hear of it a second
 * time; news of its own (`news`: a correction, a watch that failed) and a send in the middle of the week go as before.
 */
export async function mayTellOf(db: Db, week: string, athleteId: string, door: 'watch' | 'day-plan', o: { today: string; news: boolean; plan: PlanOf }): Promise<boolean> {
  if (!(await planTellOn(db))) return true;
  const mine = await claimTold(db, week, await whoseWeek(db, o.plan), [athleteId], door);
  return o.news || week.slice(0, 10) <= o.today || !!mine?.length;
}

/** The plan row the workouts came from; without one, whether this runner's plan is their own (an academy trainee). */
export type PlanOf = Whose | { planId?: string | null; academy?: boolean | null };
async function whoseWeek(db: Db, plan: PlanOf): Promise<Whose> {
  if (typeof plan === 'string') return plan;
  if (plan.planId) {
    try {
      const { data } = await db.from('weekly_plans').select('athlete_id').eq('id', plan.planId).maybeSingle();
      if (data) return data.athlete_id ? 'own' : 'club';
    } catch { /* not read: by the runner */ }
  }
  return plan.academy ? 'own' : 'club';
}
