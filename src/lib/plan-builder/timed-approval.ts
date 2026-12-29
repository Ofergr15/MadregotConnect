import type { createServerClient } from '@/lib/supabase/server';
import { planPublishedCopy } from '@/lib/notifications/catalog';
import {
  ASK_AHEAD_MS, askTexts, isLate, isStopped, markSent, onePersonGoes, readHeld, sendApprovalOn, startSending, stopsBefore, toOnePerson, withApproval, withoutGroupSends, type AskText, type HeldRow,
} from '@/lib/notifications/send-approval';
import { workoutsOf } from '@/lib/plans/week-guard';
import { addDaysToDateStr, israelNow, israelToday } from '@/lib/utils';
import { errorCode } from '@/lib/errors/swallowed';
import { affectedGroups, changeMessage, diffPlans } from './diff';
import { israelWallToUtc } from './schedule';
import { athletesForPush, versionsFor, type VersionRow } from './server';
import { PLAN_RULE, SATURDAY_HOUR, planTellOn, planWordsHash, saturdayGroupOf, tellWeek, type ToldMessage } from './week-told';

/**
 * Item 142: the message of a week that is published at an hour somebody chose. It is asked about an hour ahead; the week itself and the
 * watches never wait for the answer. The yes is for the text and the hour: more weeks with the same words may join until then.
 */
type Db = ReturnType<typeof createServerClient>;
const MIN = 60_000;
/** Closer than this to its hour it is not asked ahead: it is published, and its message waits for an answer from then. */
const NOTICE_MS = 15 * MIN;
/** Whether it was approved was not read: the week waits for the next tick, up to this long. Then it goes, and the transport keeps its message: the minute job sends it, or asks. */
const WAIT_MS = 15 * MIN;

interface Timed { group: string; dueAt: number; text: AskText }

/** What a timed week says and to whom. Null = nothing, or it is told by another door (the round hour). */
export async function timedMessage(db: Db, v: VersionRow, tells: boolean, skipSaturday = false): Promise<Timed | null> {
  const o = v.publish_opts, dueAt = Date.parse(v.publish_at ?? ''), who = v.athlete_id ?? null;
  if (who && onePersonGoes('own_week')) return null;
  if (o?.notify === false || o?.announce === 'hour' || !Number.isFinite(dueAt)) return null;
  const prev = (await versionsFor(db, v.week_start, who)).find((x) => x.id !== v.id && x.state === 'published' && x.published_at);
  const changes = prev ? diffPlans(prev.body, v.body) : null;
  // Asked about with Saturday's message, by the clock: nobody is read for it here.
  if (skipSaturday && tells && !changes && isSaturdays(v, dueAt)) return null;
  const ids = ((await athletesForPush(db, changes && o?.scope !== 'everyone' ? affectedGroups(changes) : null, who)) as Array<{ id: string }>).map((a) => a.id);
  if (tells && !changes) {
    const all: ToldMessage[] = [];
    const r = await tellWeek(db, { week: v.week_start, who, workouts: workoutsOf(v.body), message: o?.message, prepWeek: o?.prepWeek, door: 'publish', preview: (m) => all.push(m) }, ids);
    if (r.failed) throw new Error('the runners were not read');
    if (!all.length) return null;
    // At Saturday 18:00 it is Saturday's message (week-told-clock.ts asks about both together).
    const saturday = isSaturdays(v, dueAt), m = all[0];
    return {
      group: saturday ? saturdayGroupOf(v.week_start.slice(0, 10)) : `plan:timed:${dueAt}`, dueAt,
      text: { ...m.shown.he, titleEn: m.shown.en.title, bodyEn: m.shown.en.body, ids, sameHash: planWordsHash(m.shown) },
    };
  }
  const body = o?.message || (changes ? changeMessage(changes) : null);
  const [he, en] = (['he', 'en'] as const).map((l) => planPublishedCopy(l, { changed: !!changes, body, week: v.week_start.slice(0, 10) }));
  return { group: `plan:timed:${dueAt}`, dueAt, text: { ...he, titleEn: en.title, bodyEn: en.body, ids, sameHash: planWordsHash({ he, en }) } };
}
const isSaturdays = (v: VersionRow, dueAt: number) => {
  const day = israelToday(new Date(dueAt));
  return israelNow(new Date(dueAt)).weekday === 6 && v.week_start.slice(0, 10) === addDaysToDateStr(day, 1) && dueAt === Date.parse(israelWallToUtc(day, SATURDAY_HOUR));
};

/** The timed weeks of the coming hour. Throws when they were not read. */
export async function timedAhead(db: Db, now: number, tells: boolean, which: 'saturday' | 'other'): Promise<Timed[]> {
  const { data, error } = await db.from('weekly_plan_versions').select('*').eq('state', 'scheduled').lte('publish_at', new Date(now + ASK_AHEAD_MS).toISOString());
  if (error) throw error;
  const out: Timed[] = [];
  for (const v of (data ?? []) as VersionRow[]) {
    const dueAt = Date.parse(v.publish_at ?? '');
    if (dueAt <= now || (which === 'saturday' && !isSaturdays(v, dueAt))) continue;
    try { const t = await timedMessage(db, v, tells, which === 'other'); if (t && t.group.startsWith('plan:saturday:') === (which === 'saturday')) out.push(t); } catch (e) { console.error('[plan-builder] a timed week was not asked about', v.id, errorCode(e)); }
  }
  return out;
}

/** cron/tick, before the timed publishes. Never throws: what was not asked about waits for an answer once it is published. */
export async function askTimedWeeks(db: Db, now: number, count?: (group: string, people: Array<{ hash: string; id: string }>) => void): Promise<void> {
  try {
    if (!(await sendApprovalOn())) return;
    const all = await timedAhead(db, now, await planTellOn(db), 'other');
    for (const group of new Set(all.map((t) => t.group))) {
      const some = all.filter((t) => t.group === group), dueAt = some[0].dueAt;
      if (count) count(group, some.flatMap((t) => t.text.ids.map((id) => ({ hash: t.text.sameHash!, id }))));
      else if (dueAt - now >= NOTICE_MS) await askTexts(db, { group, kind: 'plan_published', rule: PLAN_RULE, dueAt, until: dueAt, grows: true, texts: some.map((t) => t.text) }, now);
    }
  } catch (e) { console.error('[plan-builder] the timed weeks were not asked about', errorCode(e)); }
}

/** The switch is off again, and the owner stopped this week's message before that. Not read = no. */
async function stoppedBefore(db: Db, v: VersionRow, now: number): Promise<boolean> {
  try {
    if (await sendApprovalOn()) return false;
    const stops = await stopsBefore(now);
    const t = stops.length ? await timedMessage(db, v, await planTellOn(db)) : null;
    return !!t && isStopped(stops, t.group, t.text.sameHash);
  } catch { return false; }
}
/** As below; what was stopped before the switch was turned off is published without its message too. */
export async function publishAsAnswered<T extends { notified: number }>(db: Db, v: VersionRow, now: number, publish: () => Promise<T>): Promise<T | null> {
  const stopped = await stoppedBefore(db, v, now);
  return asAnswered(db, v, now, stopped ? () => withoutGroupSends(publish) : publish);
}
/** Publishes a timed week with its message approved, dropped, or (nobody was asked in time) held by the transport. Null = not now: the next tick. */
async function asAnswered<T extends { notified: number }>(db: Db, v: VersionRow, now: number, publish: () => Promise<T>): Promise<T | null> {
  if (v.athlete_id && onePersonGoes('own_week')) return toOnePerson('own_week', publish);
  let rows: HeldRow[] = [], says: 'send' | 'drop' | 'hold' = 'hold';
  let on: boolean;
  try { on = await sendApprovalOn(); } catch { return late(v, now) ? publish() : null; }
  // Outside the try: a week that was stopped has to say so to the caller, which tells the coach.
  if (!on) return publish();
  try {
    const t = await timedMessage(db, v, await planTellOn(db));
    const mine = !t ? [] : (await readHeld(db, now)).filter((r) => r.held.group === t.group && r.held.texts.some((x) => x.hash === t.text.sameHash));
    rows = mine.filter((r) => ['approved', 'sending', 'sent'].includes(r.held.state));
    if (rows.length) says = (await startSending(db, rows)) ? 'send' : 'drop';
    // No answer to a question asked less than an hour ahead is asked again, with a full hour.
    else if (mine.some(({ held: h }) => h.state === 'stopped' || ((h.state === 'expired' || isLate(h, now)) && Date.parse(h.answerBy) - Date.parse(h.createdAt) >= 54 * MIN))) says = 'drop';
  } catch (e) {
    console.error('[plan-builder] whether a timed week may be told of was not read', v.id, errorCode(e));
    if (!late(v, now)) return null;
    says = 'hold'; // kept and asked about; dropped, nobody would know of it
  }
  if (says === 'hold') return publish();
  if (says === 'drop') return withoutGroupSends(publish);
  const r = await withApproval(publish);
  await markSent(db, rows, null);
  return r;
}
const late = (v: VersionRow, now: number) => now - Date.parse(v.publish_at ?? '') >= WAIT_MS;
