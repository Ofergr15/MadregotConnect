import type { createServerClient } from '@/lib/supabase/server';
import { notPausedToday } from '@/lib/athletes/away-server';
import { selectKnownColumns } from '@/lib/supabase/schema-drift';
import { publishedClubWeek } from '@/lib/plans/published-week';
import { workoutsOf } from '@/lib/plans/week-guard';
import { approvedForWatch } from '@/lib/watch/approved';
import { youthAthleteIds } from '@/lib/youth/world';
import { addDaysToDateStr, israelNow, israelToday, planWeekStartOf } from '@/lib/utils';
import { planKindSample } from '@/lib/notifications/catalog';
import { athletesForPush, versionsFor, type VersionRow } from './server';
import { prepWeekFor } from './prep';
import { israelWallToUtc } from './schedule';
import { isStopped, stopsBefore, ASK_AHEAD_MS, askTexts, counted, markSent, sendApprovalOn, startSending, withApproval, type HeldRow } from '@/lib/notifications/send-approval';
import { askTimedWeeks, timedAhead } from './timed-approval';
import { PLAN_RULE, SATURDAY_HOUR, ownWeeks, planWordsHash, saturdayGroupOf, planTellSince, saysNothing, speaking, standing, tellAt, tellWeek, tellingHour, toldOfWeek, type Own, type TellWeek, type ToldMessage, type Whose } from './week-told';

/**
 * The two doors nobody presses (item 153, cron/tick): the round hour after a week was published with no choice, and
 * Saturday 18:00 for whoever has a published plan for the coming week and was not told of it. Whatever could not be read
 * is "not now": nothing is sent and the next run looks again, up to the end of its window.
 */
type Db = ReturnType<typeof createServerClient>;
type Fail = (what: string, err: unknown) => void;

/** A round hour the clock missed is still told this long after it. */
const LATE_MS = 3 * 3_600_000;
export { SATURDAY_HOUR };
/** Runs until 20:00, for what an earlier run could not read or finish. */
const SATURDAY_UNTIL = 20;
const SATURDAY_MS = (SATURDAY_UNTIL - SATURDAY_HOUR) * 3_600_000;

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
type Gate = Pick<TellWeek, 'preview' | 'allow' | 'kept'>;
const tellLive = (db: Db, week: string, who: string | null, { live, says }: { live: VersionRow | null; says?: VersionRow }, door: TellWeek['door'], to: string[], until?: number, back?: number, gate?: Gate) => tellWeek(db, {
  ...gate,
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

export async function runPlanTelling(db: Db, now: Date, o: { until?: number; onFail?: Fail; /** Only says whom each question is for now: nothing is asked, recorded or sent. */ count?: (group: string, people: Array<{ hash: string; id: string }>) => void } = {}): Promise<string[]> {
  const fired: string[] = [];
  const failed = (what: string, err: unknown) => { fired.push(`${what} → waits, not read`); o.onFail?.(what, err); };
  // Item 142: with the owner's approval on, 07:00 is asked about at 06:00.
  if (!tellingHour(now) && israelNow(now).hour !== 6) return fired;
  const on = await planTellSince(db);
  if (on === null) return fired;
  let gated: boolean;
  try { gated = await sendApprovalOn(); } catch (e) { failed('planTold', e); return fired; }
  if (!gated && (o.count || !tellingHour(now))) return fired;
  const ahead = gated ? ASK_AHEAD_MS : 0;
  // The switch is off again: what the owner stopped before that is not told, and nobody is recorded as told of it.
  const stops = gated ? [] : await stopsBefore(now.getTime());
  const unlessStopped = (group: string): Gate | undefined => (stops.length ? { allow: (m) => !isStopped(stops, group, planWordsHash(m.shown)) } : undefined);
  const today = israelToday(now);
  const spent = () => o.until !== undefined && Date.now() >= o.until;
  const report = (what: string, r: Awaited<ReturnType<typeof tellWeek>>) => {
    if (r.told.length) fired.push(`${what} → ${r.told.length}`);
    if (r.failed) failed(what, new Error('who was told was not recorded'));
  };

  /**
   * Item 142. What would be told now or in the coming hour; all of a `group` is one question. The yes is for the kinds of text and for the
   * rule, not for the list: whoever's week goes up until the hour gets it too. A coach's own words written after the question are asked
   * about beside it: whoever has them waits, not recorded as told, and the rest go.
   */
  const asked: Array<{ what: string; group: string; dueAt: number; until: number; tell: (gate: Gate) => ReturnType<typeof tellWeek> }> = [];
  const saturday = addDaysToDateStr(today, 1), opens = israelNow(now).weekday === 6 ? Date.parse(israelWallToUtc(today, SATURDAY_HOUR)) : NaN;
  const saturdayGroup = saturdayGroupOf(saturday);
  const answerAsked = async () => {
    const early = gated && now.getTime() >= opens - ASK_AHEAD_MS && now.getTime() < opens;
    // Weeks that somebody timed for 18:00 are the same message: asked about here, and told by their own publish.
    const timed = !early ? [] : await timedAhead(db, now.getTime(), true, 'saturday').catch((e) => { failed('planSaturday timed', e); return []; });
    for (const group of new Set([...(early ? [saturdayGroup] : []), ...asked.map((a) => a.group)])) {
      const some = asked.filter((a) => a.group === group), name = some[0]?.what ?? `planSaturday ${saturday}`, kept = some.map((): NonNullable<TellWeek['kept']> => ({}));
      try {
        const messages: Array<{ i: number; m: ToldMessage; hash: string }> = [];
        for (const [i, a] of some.entries()) {
          const r = await a.tell({ kept: kept[i], preview: (m) => messages.push({ i, m, hash: planWordsHash(m.shown) }) });
          if (r.failed) failed(a.what, new Error('the runners were not read'));
        }
        const later = group === saturdayGroup ? timed.filter((t) => t.group === group).map((t) => t.text) : [];
        if (o.count) { o.count(group, [...messages.map(({ m, hash }) => ({ hash, id: m.athleteId })), ...later.flatMap((t) => t.ids.map((id) => ({ hash: t.sameHash!, id })))]); continue; }
        // On Saturday hardly a week is up at 17:00: the kinds of text are asked about all the same.
        if (!messages.length && !(early && group === saturdayGroup)) continue;
        const prepWeek = group === saturdayGroup ? await prepWeekFor(db, saturday) : null;
        const kinds = group !== saturdayGroup ? [] : (['pack', 'academy', 'online'] as const).map((kind) => {
          const [he, en] = (['he', 'en'] as const).map((l) => planKindSample(l, kind, { week: saturday, prepWeek }));
          return { ...he, titleEn: en.title, bodyEn: en.body, ids: [] as string[], sameHash: planWordsHash({ he, en }) };
        });
        const says = (await askTexts(db, {
          group, kind: 'plan_published', rule: PLAN_RULE, dueAt: some[0]?.dueAt ?? opens, until: some[0]?.until ?? opens + SATURDAY_MS, grows: true,
          texts: [...kinds, ...messages.map(({ m, hash }) => ({ ...m.shown.he, titleEn: m.shown.en.title, bodyEn: m.shown.en.body, ids: [m.athleteId], sameHash: hash })), ...later],
        }, now.getTime())).slice(kinds.length);
        const yes = new Set(messages.flatMap(({ hash }, n) => (says[n].say === 'send' ? [hash] : [])));
        if (says.some((s) => s.say === 'wait')) fired.push(`${name} → waits for approval`);
        const rows = says.flatMap((s) => (s.say === 'send' ? [s.held] : []));
        if (!rows.length || !(await startSending(db, rows))) continue;
        for (const i of new Set(messages.filter(({ hash }) => yes.has(hash)).map((x) => x.i))) {
          if (spent()) { fired.push(`${some[i].what} → waits, no time`); break; }
          const r = await withApproval(() => some[i].tell({ kept: kept[i], allow: (m) => yes.has(planWordsHash(m.shown)) }));
          report(some[i].what, r);
        }
        await markSent(db, rows, null);
      } catch (e) { failed(name, e); }
    }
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
        if (at === undefined || at > now.getTime() + ahead || now.getTime() - at > LATE_MS) continue;
        const { to, again, back } = await hourPeople(db, week, who, vs, on, now), v = { live: standing(vs)!.live, says: speaking(vs) };
        const group = at === opens && week === saturday ? saturdayGroup : `plan:hour:${week}:${at}`;
        if (gated) {
          const one = (part: string, ids: string[], b?: number) => ids.length && asked.push({
            // A week that goes up on Saturday from 17:00 has 18:00 for its round hour: that is Saturday's message.
            what: part ? `${what} ${part}` : what, group, dueAt: at, until: at + (group === saturdayGroup ? SATURDAY_MS : LATE_MS),
            tell: (gate) => tellLive(db, week, who, v, 'round-hour', ids, o.until, b, gate),
          });
          one('', to); one('again', again, back);
          continue;
        }
        if (to.length) report(what, await tellLive(db, week, who, v, 'round-hour', to, o.until, undefined, unlessStopped(group)));
        if (again.length) report(`${what} again`, await tellLive(db, week, who, v, 'round-hour', again, o.until, back, unlessStopped(group)));
      } catch (e) { failed(what, e); }
    }
  } catch (e) { failed('planTold', e); }

  // ── Saturday 18:00 ──
  const il = israelNow(now);
  if (il.weekday !== 6 || il.hour < SATURDAY_HOUR - (gated ? 1 : 0) || il.hour >= SATURDAY_UNTIL) { await answerAsked(); return fired; }
  const week = saturday;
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
  const ask = (what: string, who: string | null, r: { live: VersionRow | null; says?: VersionRow }, ids: string[]) => asked.push({
    what, group: saturdayGroup, dueAt: opens, until: opens + SATURDAY_MS,
    tell: (gate) => tellLive(db, week, who, r, 'saturday', ids, o.until, undefined, gate),
  });
  try {
    const own = await ownWeeks(db, week);
    if (own.unread.size) failed(`planSaturday ${week} trainees`, new Error(`${own.unread.size} weeks not read`));
    const club = (await publishedClubWeek(db, week)) ? await clubAudience(db, own) : [];
    const open = new Set([...await left(db, week, 'own', [...own.given], now), ...await left(db, week, 'club', club, now)]);
    for (const who of [...own.given].filter((id) => open.has(id))) {
      if (spent()) { fired.push('planSaturday → waits, no time'); return fired; }
      try {
        const r = await ready(who);
        if (r && gated) ask(`planSaturday ${week} trainee`, who, r, [who]);
        else if (r) report(`planSaturday ${week} trainee`, await tellLive(db, week, who, r, 'saturday', [who], o.until, undefined, unlessStopped(saturdayGroup)));
      } catch (e) { failed(`planSaturday ${week} trainee`, e); }
    }
    if (spent()) { fired.push('planSaturday → waits, no time'); return fired; }
    const packs = club.filter((id) => open.has(id));
    const r = packs.length ? await ready(null) : null;
    if (r && gated) ask(`planSaturday ${week} club`, null, r, packs);
    else if (r) report(`planSaturday ${week} club`, await tellLive(db, week, null, r, 'saturday', packs, o.until, undefined, unlessStopped(saturdayGroup)));
  } catch (e) { failed(`planSaturday ${week}`, e); }
  await answerAsked();
  return fired;
}

/**
 * The owner's list (item 142): the open questions about a week's message with whoever they are for at this moment. Not written, and the
 * version stays. Not read = the count they were asked with.
 */
export async function countedNow(db: Db, rows: HeldRow[], now = new Date()): Promise<HeldRow[]> {
  if (!rows.some((r) => isOpenAndGrows(r))) return rows;
  const people = new Map<string, Array<{ hash: string; id: string }>>();
  let unread = false;
  try {
    await runPlanTelling(db, now, { count: (group, p) => people.set(group, p), onFail: () => { unread = true; } });
    await askTimedWeeks(db, now.getTime(), (group, p) => people.set(group, p));
    if (unread) return rows;
    return await Promise.all(rows.map(async (r) => {
      const atNow = people.get(r.held.group);
      if (!isOpenAndGrows(r) || !atNow) return r;
      const { people: n, roles } = await counted(db, r.held.texts.map((t) => ({ ...t, ids: atNow.filter((p) => p.hash === t.hash).map((p) => p.id) })));
      return { ...r, held: { ...r.held, people: n, roles } };
    }));
  } catch (e) { console.error('[plan-told] not counted again', (e as { code?: string })?.code ?? (e as Error)?.name); return rows; }
}
const isOpenAndGrows = ({ held: h }: HeldRow) => !!h.mayGrow && (h.state === 'waiting' || h.state === 'approved');
