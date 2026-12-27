import type { createServerClient } from '@/lib/supabase/server';
import { notPausedToday } from '@/lib/athletes/away-server';
import { selectKnownColumns } from '@/lib/supabase/schema-drift';
import { publishedClubWeek } from '@/lib/plans/published-week';
import { workoutsOf } from '@/lib/plans/week-guard';
import { approvedForWatch } from '@/lib/watch/approved';
import { youthAthleteIds } from '@/lib/youth/world';
import { addDaysToDateStr, israelNow, israelToday, planWeekStartOf } from '@/lib/utils';
import { athletesForPush, versionsFor, type VersionRow } from './server';
import { israelWallToUtc } from './schedule';
import { ownWeeks, planTellSince, saysNothing, speaking, standing, tellAt, tellWeek, tellingHour, toldOfWeek, type Own, type TellWeek, type Whose } from './week-told';

/**
 * The two doors nobody presses (item 153, cron/tick): the round hour after a week was published with no choice, and
 * Saturday 18:00 for whoever has a published plan for the coming week and was not told of it. Whatever could not be read
 * is "not now": nothing is sent and the next run looks again, up to the end of its window.
 */
type Db = ReturnType<typeof createServerClient>;
type Fail = (what: string, err: unknown) => void;

/** A round hour the clock missed is still told this long after it. */
const LATE_MS = 3 * 3_600_000;
export const SATURDAY_HOUR = 18;
/** Runs until 20:00, for what an earlier run could not read or finish. */
const SATURDAY_UNTIL = 20;

/**
 * UNDER 21 ARE LEFT OUT, HERE ONLY (24.12: on hold until Ofer decides). To include them: return `ids` as they are, and
 * let `ownWeeks` keep a youth who is not in the academy.
 */
async function withoutYouth(db: Db, ids: string[]): Promise<string[]> {
  const youth = await youthAthleteIds(db);
  if (youth.failed) throw new Error('who is under 21 was not read');
  return ids.filter((id) => !youth.ids.has(id));
}

/** Who may get a message nobody pressed "send" for: active, approved, not injured and not on a break. Throws when not read. */
async function reachable(db: Db, athleteIds: string[], now: Date): Promise<string[]> {
  if (!athleteIds.length) return [];
  const { data, error } = await selectKnownColumns((cols) => db.from('athletes').select(cols).in('id', athleteIds), 'id, status, availability, removed_at');
  if (error) throw error;
  const rows = (data ?? []) as unknown as Array<{ id: string; status?: string | null; availability?: string | null; removed_at?: string | null }>;
  // A break with days ends by itself (lib/athletes/away).
  const back = await notPausedToday(db, rows.filter((a) => a.availability === 'paused').map((a) => a.id), israelToday(now));
  if (!back) throw new Error('who is on a break was not read');
  const fit = rows.filter((a) => a.status === 'active' && !a.removed_at && ((a.availability ?? 'active') === 'active' || back.has(a.id))).map((a) => a.id);
  const approved = await approvedForWatch(db, fit, { orThrow: true });
  return withoutYouth(db, fit.filter((id) => approved.has(id)));
}

/** The club's week is for its packs, without those who have a week of their own (or may have: it was not read). */
const clubAudience = async (db: Db, own: Own): Promise<string[]> =>
  ((await athletesForPush(db, null, null)) as Array<{ id: string }>).map((a) => a.id).filter((id) => !own.given.has(id) && !own.unread.has(id));

/** Of these, who is still to be told and may be. */
async function left(db: Db, week: string, whose: Whose, athleteIds: string[], now: Date): Promise<string[]> {
  const told = await toldOfWeek(db, week, whose, athleteIds);
  return reachable(db, athleteIds.filter((id) => !told.has(id)), now);
}

/** `live`: the workouts. `says`: the words, of the publish before it when the last one only marked workouts. */
const tellLive = (db: Db, week: string, who: string | null, { live, says }: { live: VersionRow | null; says?: VersionRow }, door: TellWeek['door'], to: string[], until?: number, back?: number) => tellWeek(db, {
  week, who, door, until, message: says?.publish_opts?.message, prepWeek: says?.publish_opts?.prepWeek, workouts: live ? workoutsOf(live.body) : [],
  ...(back ? { back, renew: true } : {}),
}, to);

/** Up before the switch was turned on: its runners were told then, and nothing says who. Silent, so nobody hears of it twice. */
const upBefore = (vs: VersionRow[], on: number) => Date.parse(standing(vs)?.since[0]?.published_at ?? '') < on;

/** Whom the round hour of this week will tell. `again`: told before it was taken back. `heard`: who was told since, so not by that hour. */
export interface HourPeople { to: string[]; again: string[]; heard: string[]; back: number }
export async function hourPeople(db: Db, week: string, who: string | null, vs: VersionRow[], on: number, now: Date): Promise<HourPeople> {
  const s = standing(vs);
  if (!s?.since.length) return { to: [], again: [], heard: [], back: 0 };
  const own = await ownWeeks(db, week);
  const all = who ? (own.given.has(who) ? [who] : []) : await clubAudience(db, own), whose: Whose = who ? 'own' : 'club';
  if (upBefore(vs, on)) return { to: [], again: [], heard: all, back: 0 };
  const told = await toldOfWeek(db, week, whose, all);
  const up = Date.parse(s.since[0].published_at!);
  const before = s.back ? all.filter((id) => told.has(id) && told.get(id)! < up) : [];
  const renewed = before.length ? await toldOfWeek(db, week, whose, before, s.back) : new Map<string, number>();
  return {
    to: await reachable(db, all.filter((id) => !told.has(id)), now), again: await reachable(db, before.filter((id) => !renewed.has(id)), now),
    heard: all.filter((id) => told.has(id) && (renewed.has(id) || !before.includes(id))), back: s.back,
  };
}

/**
 * For the page of the week (`announceAt` of GET weeks/:week): when its message goes out by itself. Null = none waits, or
 * nobody is left to get it. Undefined = the switch is off, or it could not be read: nothing is said. Never throws.
 */
export async function waitingAt(db: Db, week: string, who: string | null, now = new Date()): Promise<string | null | undefined> {
  try {
    const on = await planTellSince(db);
    if (on === null) return undefined;
    const vs = await versionsFor(db, week, who), at = tellAt(vs, israelToday(now));
    if (!at || at.getTime() <= now.getTime()) return null;
    const p = await hourPeople(db, week, who, vs, on, now);
    return p.to.length || p.again.length ? at.toISOString() : null;
  } catch (e) {
    console.error('[plan-told] when the week is told was not read', week, (e as { code?: string })?.code ?? (e as Error)?.name);
    return undefined;
  }
}

export async function runPlanTelling(db: Db, now: Date, o: { until?: number; onFail?: Fail } = {}): Promise<string[]> {
  const fired: string[] = [];
  const failed = (what: string, err: unknown) => { fired.push(`${what} → waits, not read`); o.onFail?.(what, err); };
  if (!tellingHour(now)) return fired;
  const on = await planTellSince(db);
  if (on === null) return fired;
  const today = israelToday(now);
  const spent = () => o.until !== undefined && Date.now() >= o.until;
  const report = (what: string, r: Awaited<ReturnType<typeof tellWeek>>) => {
    if (r.told.length) fired.push(`${what} → ${r.told.length}`);
    if (r.failed) failed(what, new Error('who was told was not recorded'));
  };

  // ── The round hour ──
  try {
    // A week that waits was published within the longest wait (22:00 to 07:00) and the time a late run may still take.
    const { data, error } = await db.from('weekly_plan_versions').select('week_start, athlete_id').eq('state', 'published')
      .gte('published_at', new Date(now.getTime() - 24 * 3_600_000).toISOString()).gte('week_start', planWeekStartOf(today));
    if (error) throw error;
    for (const { week_start, athlete_id } of (data ?? []) as Array<{ week_start: string; athlete_id: string | null }>) {
      if (spent()) { fired.push('planTold → waits, no time'); break; }
      const week = week_start.slice(0, 10), who = athlete_id ?? null, what = `planTold ${week} ${who ? 'trainee' : 'club'}`;
      try {
        const vs = await versionsFor(db, week, who);
        if (upBefore(vs, on)) continue;
        const at = tellAt(vs, today)?.getTime();
        if (at === undefined || at > now.getTime() || now.getTime() - at > LATE_MS) continue;
        const { to, again, back } = await hourPeople(db, week, who, vs, on, now), v = { live: standing(vs)!.live, says: speaking(vs) };
        if (to.length) report(what, await tellLive(db, week, who, v, 'round-hour', to, o.until));
        if (again.length) report(`${what} again`, await tellLive(db, week, who, v, 'round-hour', again, o.until, back));
      } catch (e) { failed(what, e); }
    }
  } catch (e) { failed('planTold', e); }

  // ── Saturday 18:00 ──
  const il = israelNow(now);
  if (il.weekday !== 6 || il.hour < SATURDAY_HOUR || il.hour >= SATURDAY_UNTIL) return fired;
  const week = addDaysToDateStr(today, 1), opens = Date.parse(israelWallToUtc(today, SATURDAY_HOUR));
  /** The week as it stands, or null when it is not for this door: it waits for its own round hour, or went up after 18:00 and the coach asked to say nothing. */
  const ready = async (who: string | null): Promise<{ live: VersionRow | null; says?: VersionRow } | null> => {
    const vs = await versionsFor(db, week, who);
    const s = standing(vs);
    // No version of it (its record failed): its time is not known, so only when the switch was on all week.
    if (!s) return on < opens - 7 * 86_400_000 ? { live: null } : null;
    if (upBefore(vs, on)) return null;
    if ((tellAt(vs, today)?.getTime() ?? 0) > now.getTime()) return null;
    const says = speaking(vs)!;
    if (saysNothing(says) && Date.parse(s.since[0]?.published_at ?? '') >= opens) return null;
    return { live: s.live, says };
  };
  try {
    const own = await ownWeeks(db, week);
    if (own.unread.size) failed(`planSaturday ${week} trainees`, new Error(`${own.unread.size} weeks not read`));
    const club = (await publishedClubWeek(db, week)) ? await clubAudience(db, own) : [];
    const open = new Set([...await left(db, week, 'own', [...own.given], now), ...await left(db, week, 'club', club, now)]);
    for (const who of [...own.given].filter((id) => open.has(id))) {
      if (spent()) { fired.push('planSaturday → waits, no time'); return fired; }
      try {
        const r = await ready(who);
        if (r) report(`planSaturday ${week} trainee`, await tellLive(db, week, who, r, 'saturday', [who], o.until));
      } catch (e) { failed(`planSaturday ${week} trainee`, e); }
    }
    if (spent()) { fired.push('planSaturday → waits, no time'); return fired; }
    const packs = club.filter((id) => open.has(id));
    const r = packs.length ? await ready(null) : null;
    if (r) report(`planSaturday ${week} club`, await tellLive(db, week, null, r, 'saturday', packs, o.until));
  } catch (e) { failed(`planSaturday ${week}`, e); }
  return fired;
}
