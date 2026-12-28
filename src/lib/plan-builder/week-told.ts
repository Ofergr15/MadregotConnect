import { createHash } from 'crypto';
import type { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { selectKnownColumns } from '@/lib/supabase/schema-drift';
import { sameHashOf } from '@/lib/notifications/send-approval';
import { notifyAthletes, type NotifyAthleteOptions } from '@/lib/push';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { splitGivenPlans } from '@/lib/plans/given-plan';
import { isManualPlan } from '@/lib/plans/scope-server';
import { isPushCategoryMuted } from '@/lib/notifications/prefs';
import { planChangedCopyFor, planKindSample, planWeekCopy, type PlanAudience } from '@/lib/notifications/catalog';
import type { PushCopy } from '@/lib/notifications/copy';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { workoutLine } from '@/lib/notifications/watch-push-copy';
import { planPushedUrl } from '@/lib/academy/member-links';
import { trackOf } from '@/lib/academy/online';
import { hasSteps } from '@/lib/plans/workout-parsing';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { storedWeekVersion } from '@/lib/plans/week-guard';
import { youthAthleteIds } from '@/lib/youth/world';
import { addDaysToDateStr, israelNow, israelToday } from '@/lib/utils';
import { israelWallToUtc } from './schedule';
import { withoutMarks } from './week-version';

/**
 * "There is a plan for the week", once per runner and week (item 153, switch `saturday_plan_push`, off by default).
 *
 * THE RECORD: one `scheduled_notifications` row per runner and week, whose primary key is made of them (`toldId`), so
 * the database itself refuses the second one and no migration is needed. It is written BEFORE the message goes out, by
 * every door that tells: the publish message, a timed publish, the watch push, the round hour and Saturday 18:00
 * (week-told-clock.ts). A record that could not be written = nothing is sent. Its status is not one that any inbox,
 * sender or ledger reader looks at. The club's week and a trainee's own are two plans with a record each: a trainee who
 * is in a pack too hears of their own week also after the club's, and never of the club's once they have their own.
 * A week that was taken back and put up again is told as "updated" to whoever was told before: one more record each (`back`).
 */
type Db = ReturnType<typeof createServerClient>;

export const PLAN_TELL_FEATURE = 'saturday_plan_push' as const;
export const TOLD_KIND = 'plan_told';
/** Whom the owner's approval of the week's message is for (item 142): the rule, not the list. */
export const PLAN_RULE = 'everybody with a published plan for the week who was not told of it';
/** The approval is of all the words, in both languages. */
export const planWordsHash = (w: { he: PushCopy; en: PushCopy }) => sameHashOf(PLAN_RULE, [w.he.title, w.he.body, w.en.title, w.en.body]);
export const SATURDAY_HOUR = 18;
export const saturdayGroupOf = (week: string) => `plan:saturday:${week}`;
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
/** The record's id: always the same for this runner and this week. `back`: when the week was taken back, for its second telling. */
export function toldId(week: string, athleteId: string, whose: Whose, back = 0): string {
  const h = createHash('sha256').update(`plan-told:${whose}:${week.slice(0, 10)}:${athleteId}${back ? `:again:${back}` : ''}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Records these runners as told of this week. Answers who was NOT told before; null = not known, so nobody may be told. */
export async function claimTold(db: Db, week: string, whose: Whose, athleteIds: string[], door: string, back = 0): Promise<string[] | null> {
  const byId = new Map(athleteIds.map((id) => [toldId(week, id, whose, back), id]));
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

/** Of these, who has the record, and since when (epoch ms). Throws when it could not be read. */
export async function toldOfWeek(db: Db, week: string, whose: Whose, athleteIds: string[], back = 0): Promise<Map<string, number>> {
  const byId = new Map(athleteIds.map((id) => [toldId(week, id, whose, back), id]));
  const out = new Map<string, number>();
  const ids = [...byId.keys()];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('scheduled_notifications').select('id, last_sent_at').in('id', ids.slice(i, i + 100));
    if (error) throw error;
    for (const r of (data ?? []) as Array<{ id: string; last_sent_at: string | null }>) out.set(byId.get(r.id)!, ms(r.last_sent_at));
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

/** Of these, who is in the academy: only there does a week written for one person count as theirs. Throws when not read. */
async function inAcademy(db: Db, ids: string[]): Promise<Set<string>> {
  const { data, error } = ids.length ? await db.from('athletes').select('id, is_academy').in('id', ids) : { data: [], error: null };
  if (error) throw error;
  return new Set(((data ?? []) as Array<{ id: string; is_academy: boolean | null }>).filter((a) => a.is_academy).map((a) => a.id));
}

/** The trainees whose own week was given to them. `unread`: whose week could not be read; they are told of nothing now. */
export interface Own { given: Set<string>; unread: Set<string> }
export async function ownWeeks(db: Db, week: string, only?: string): Promise<Own> {
  type Row = { id: string; athlete_id: string; week_start_date: string; status: string | null; parsed_workouts: unknown };
  const rows = await fetchAllRows<Row>((from, to) => {
    const q = db.from('weekly_plans').select('id, athlete_id, week_start_date, status, parsed_workouts').eq('week_start_date', week).not('athlete_id', 'is', null);
    return (only ? q.eq('athlete_id', only) : q).order('id').range(from, to);
  });
  // Written by hand over the club's week: that person's week is the club's, with a day of their own.
  const coached = rows.filter((r) => !isManualPlan(r));
  if (!coached.length) return { given: new Set(), unread: new Set() };
  const { given, unread } = await splitGivenPlans(db, coached);
  // Only while they are in the academy, as every send of a trainee's week.
  const ids = [...new Set(given.map((r) => r.athlete_id))];
  const members = await inAcademy(db, ids);
  return { given: new Set(ids.filter((id) => members.has(id))), unread: new Set(unread.map((r) => r.athlete_id)) };
}

interface ToldVersion {
  state: string; published_at: string | null; week_start: string;
  publish_opts: { notify?: boolean; announce?: 'now' | 'hour' } | null;
  source?: { takenBackAt?: string; kind?: string; quiet?: boolean } | null;
  body?: unknown;
  version?: number;
}
/** Whoever put it up asked to say nothing: the publish without a message, a send with "tell the runners" off. */
export const saysNothing = (v: ToldVersion) => v.publish_opts?.notify === false || v.source?.quiet === true;
const ms = (v: string | null | undefined) => Date.parse(v ?? '') || 0;

/** The week that stands, and the publishes since it was last taken back (`back`, 0 = never), first to last. Null = nothing is published. */
export function standing<V extends ToldVersion>(versions: V[]): { live: V; since: V[]; back: number } | null {
  const live = versions.find((v) => v.state === 'published' && v.published_at);
  if (!live) return null;
  const back = Math.max(0, ...versions.filter((v) => v.state === 'unpublished').map((v) => ms(v.source?.takenBackAt ?? v.published_at)));
  const since = versions.filter((v) => (v.state === 'published' || v.state === 'superseded') && ms(v.published_at) > back)
    .sort((a, b) => ms(a.published_at) - ms(b.published_at) || (a.version ?? 0) - (b.version ?? 0));
  return { live, since, back };
}

/** Nothing a runner sees is different: only the coach's marks (`important`), which the week's version ends with. */
export const onlyMarks = (a: ToldVersion, b: ToldVersion) => {
  const [x, y] = [a, b].map((v) => v.body && withoutMarks(storedWeekVersion(normalizeParsedWorkouts(v.body as never))));
  return !!x && x === y;
};
/** The publish whose message stands: the last one, or the one before it when the last only marked workouts and said nothing. */
export function speaking<V extends ToldVersion>(versions: V[]): V | undefined {
  const s = standing(versions);
  if (!s) return undefined;
  let i = s.since.length - 1;
  while (i > 0 && s.since[i].publish_opts?.notify === false && onlyMarks(s.since[i - 1], s.since[i])) i--;
  return s.since[i] ?? s.live;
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
  // The last publish was asked to say nothing: it says nothing for the one it replaced either. Not when it only marked workouts.
  if (!first || saysNothing(speaking(versions)!)) return null;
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
  /** Whoever was told before gets "updated": a person pressed "send now", or a timed week changes one they know or was taken back since. */
  again?: boolean;
  /** When the week was last taken back (`standing`): "updated" is recorded for it, so the round hour does not say it a second time. */
  back?: number;
  /** These were told before it was taken back: each gets "updated", once for this `back`. */
  renew?: boolean;
  /** Date.now() from which nobody more is taken. Whoever is left was not recorded, so the next run finds them. */
  until?: number;
  /**
   * Item 142. `preview`: nothing is recorded or sent, each person's message is handed over instead. `allow`: only these messages go,
   * and nobody else is recorded. The words of the one are the words of the other: both come from here.
   */
  preview?: (m: ToldMessage) => void;
  allow?: (m: ToldMessage) => boolean;
  /** Given to both: what the first call read is there for the second, a moment later. */
  kept?: { people?: Map<string, Person> };
}
/** `shown`: the words the owner sees and approves: what goes out, with a mark in place of an online trainee's own days and workouts. */
export interface ToldMessage { athleteId: string; kind: string; he: PushCopy; en: PushCopy; shown: { he: PushCopy; en: PushCopy } }
/** `updated`: of `already`, who was sent "updated" now. */
export interface Told { told: string[]; already: string[]; updated: string[]; failed: boolean }

type Person = { id: string; is_academy?: boolean | null; academy_track?: string | null; notification_prefs?: Record<string, unknown> | null };

/** Tells these runners, each one who was not told yet of this week. Never throws. */
export async function tellWeek(db: Db, t: TellWeek, athleteIds: string[]): Promise<Told> {
  const out: Told = { told: [], already: [], updated: [], failed: false };
  if (!athleteIds.length) return out;
  const { data, error } = t.kept?.people ? { data: [], error: null } : await selectKnownColumns(
    (cols) => db.from('athletes').select(cols).in('id', athleteIds), 'id, is_academy, academy_track, notification_prefs');
  if (error) {
    console.error('[plan-told] the runners were not read, so nobody is told', t.door, t.week, athleteIds.length, (error as { code?: string }).code ?? '');
    return { ...out, failed: true };
  }
  const people = t.kept?.people ?? new Map(((data ?? []) as unknown as Person[]).map((p) => [p.id, p]));
  if (t.kept) t.kept.people = people;
  const workouts = (t.workouts ?? []).filter(hasSteps);
  const days = workouts.map((w) => w.dayOfWeek);
  const base = (id: string) => ({ athleteId: id, url: planPushedUrl(!!t.who, t.week, days), tag: `plan-week-${t.week}` });
  const audienceOf = (id: string): PlanAudience => { const p = people.get(id)!; return !t.who ? 'pack' : trackOf(p.academy_track); };
  const first = (id: string): NotifyAthleteOptions & { copy: (l: NotificationLocale) => PushCopy } => {
    const p = people.get(id)!;
    const audience = audienceOf(id);
    // "Tell me when the plan is up" is its own switch: whoever closed the plan messages and asked for this one still gets it.
    const own = isPushCategoryMuted('program', p.notification_prefs) && p.notification_prefs?.plan_ready === true;
    return {
      ...base(id), ...(own ? { kind: 'plan_ready', category: 'plan_ready' } : { kind: 'plan_published', category: 'program' }),
      copy: (locale) => planWeekCopy(locale, {
        audience, week: t.week, message: t.message ?? null, prepWeek: t.prepWeek ?? null,
        workouts: audience === 'online' ? workouts.map((w) => ({ day: w.dayOfWeek, text: workoutLine(w, locale, {}, true) })) : [],
      }),
    };
  };
  const update = (id: string): NotifyAthleteOptions & { copy: (l: NotificationLocale) => PushCopy } => ({
    ...base(id), kind: 'plan_changed', category: 'program', copy: (locale) => planChangedCopyFor(locale, { week: t.week, body: t.message ?? null }),
  });
  let ids = athleteIds.filter((id) => people.has(id));
  if (t.preview || t.allow) {
    const message = (id: string): ToldMessage => {
      const m = t.renew ? update(id) : first(id), he = m.copy('he'), en = m.copy('en');
      const own = !t.renew && !t.message && workouts.length > 0 && audienceOf(id) === 'online';
      const sample = (l: NotificationLocale) => planKindSample(l, 'online', { week: t.week, prepWeek: t.prepWeek ?? null });
      return { athleteId: id, kind: m.kind, he, en, shown: own ? { he: sample('he'), en: sample('en') } : { he, en } };
    };
    if (t.preview) { for (const id of ids) t.preview(message(id)); return out; }
    ids = ids.filter((id) => t.allow!(message(id)));
  }
  for (let i = 0; i < ids.length; i += TELL_BATCH) {
    if (t.until !== undefined && Date.now() >= t.until) break;
    const batch = ids.slice(i, i + TELL_BATCH);
    const mine = await claimTold(db, t.week, t.who ? 'own' : 'club', batch, t.door, t.renew ? t.back : 0);
    if (!mine) { out.failed = true; continue; }
    const before = batch.filter((id) => !mine.includes(id));
    out.told.push(...mine);
    out.already.push(...before);
    let updated = t.renew ? mine : t.again ? before : [];
    if (!t.renew && t.back && updated.length && !(await claimTold(db, t.week, t.who ? 'own' : 'club', updated, t.door, t.back))) { out.failed = true; updated = []; }
    if (!t.renew) out.updated.push(...updated);
    await notifyAthletes([...(t.renew ? [] : mine).map(first), ...updated.map(update)]);
  }
  return out;
}

/**
 * Another message about this runner's workouts is about to go out (they are on the watch, a session was saved): may it?
 * It records the runner as told. For a week that has not begun, whoever was told already does not hear of it a second
 * time; news of its own (`news`: a correction, a watch that failed) and a send in the middle of the week go as before.
 * Workouts that came from no plan of the week (a pack's library workout, a one-day session) say nothing about the week:
 * their message goes, and nobody is recorded.
 */
export async function mayTellOf(db: Db, week: string, athleteId: string, door: 'watch' | 'day-plan', o: { today: string; news: boolean; plan: PlanOf }): Promise<boolean> {
  if (typeof o.plan !== 'string' && !o.plan.planId) return true;
  if (!(await planTellOn(db))) return true;
  const mine = await claimTold(db, week, await whoseWeek(db, week, athleteId, o.plan), [athleteId], door);
  return o.news || week.slice(0, 10) <= o.today || !!mine?.length;
}

/** The plan row the workouts came from (none = not of the week); when it can't be read, `academy` says whether this runner's plan is their own. */
export type PlanOf = Whose | { planId?: string | null; academy?: boolean | null };
/**
 * The rule of `ownWeeks`, for a plan that is being sent: a week by hand is the club's, unless its runner has a coach's week
 * beside it, and a coach's week is theirs only while they are in the academy. Not asked whether it was given: this send
 * gives it. A youth's own week is theirs without the academy, as in `athletesForPush`.
 */
async function whoseWeek(db: Db, week: string, athleteId: string, plan: PlanOf): Promise<Whose> {
  if (typeof plan === 'string') return plan;
  let own = !!plan.academy;
  if (plan.planId) {
    try {
      const { data } = await db.from('weekly_plans').select('athlete_id, parsed_workouts').eq('id', plan.planId).maybeSingle();
      if (data && !data.athlete_id) return 'club';
      if (data) {
        own = !isManualPlan(data);
        if (!own) {
          const theirs = await ownWeeks(db, week.slice(0, 10), athleteId);
          own = theirs.given.has(athleteId) || theirs.unread.has(athleteId);
        } else if (!(await inAcademy(db, [athleteId])).has(athleteId)) {
          const youth = await youthAthleteIds(db);
          own = youth.failed || youth.ids.has(athleteId);
        }
      }
    } catch { /* not read: by what is known so far */ }
  }
  return own ? 'own' : 'club';
}
