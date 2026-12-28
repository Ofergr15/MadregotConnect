import { createHash } from 'node:crypto';
import type { createServerClient } from '@/lib/supabase/server';
import { planPushedUrl } from '@/lib/academy/member-links';
import { errorCode } from '@/lib/errors/swallowed';
import { planChangedCopyFor, planWeekCopy } from '@/lib/notifications/catalog';
import { planLinesCopy, type CoachLine } from '@/lib/notifications/plan-lines-copy';
import { isLate, readBodies, readHeld } from '@/lib/notifications/send-approval';
import { claimTold, planTellOn, toldOfWeek } from '@/lib/plan-builder/week-told';
import { SATURDAY_HOUR, waitingAt } from '@/lib/plan-builder/week-told-clock';
import { israelWallToUtc } from '@/lib/plan-builder/schedule';
import { notifyAthletes, type NotifyAthleteOptions } from '@/lib/push';
import { inChunks } from '@/lib/supabase/by-parts';
import { addDaysToDateStr } from '@/lib/utils';

type Db = ReturnType<typeof createServerClient>;
/** What a send to one watch would have said (`hand`, lib/garmin/push-week.ts). `updated`: it took the place of a workout they had. `kept`: an earlier send, which was cut, gave it to them. `weeks`: with `own`, the weeks it is about. `coachLines`: the coach's own words for what they got of the club's week; none = the fixed words. */
export interface Handed { message: NotifyAthleteOptions; updated: boolean; kept?: true; weeks?: string[]; coachLines?: CoachLine[] }
/** `corrected`: days of a week that is up were sent again ("update the watches"). `publishes`: no runner saw the week before this send. `keptAt`: when the last `kept` one got it. */
interface OfWeek { week: string; corrected: boolean; publishes: boolean; keptAt?: string }

/** A send that is not the club's week: everybody keeps their own words. `askAs`: what the owner is shown instead of them. `own`: each is about their own weeks (`Handed.weeks`), and is recorded as such. */
interface OfSend { packKey: string; askAs?: NotifyAthleteOptions['askAs']; own?: { today: string } }

const weekCopy = (week: string): NonNullable<NotifyAthleteOptions['copy']> => (l) => planWeekCopy(l, { audience: 'pack', week, message: null, prepWeek: null, workouts: [] });
export const keptWeek = (athleteId: string, week: string, academy: boolean | null | undefined, days: number[]): Handed =>
  ({ message: { athleteId, kind: 'plan_published', url: planPushedUrl(academy, week, days), copy: weekCopy(week) }, updated: false, kept: true });

/** Whoever has the same lines is asked about together, and nobody else with them: the owner sees one set of the coach's words, and for how many. */
const lineKey = (key: string, lines: CoachLine[] | undefined): string =>
  (lines?.length ? `${key}:line:${createHash('sha256').update(JSON.stringify(lines.map((l) => [l.day, l.text]))).digest('hex').slice(0, 16)}` : key);
const linesOfBoth = (a: CoachLine[] = [], b: CoachLine[] = []): CoachLine[] =>
  [...a, ...b.filter((l) => !a.some((x) => x.day === l.day && x.text === l.text))].sort((x, y) => x.day - y.day);

/** One for each person, also when a request names them twice: with the lines of both. `ofEach`: one for each thing they are told. */
const each = (handed: Handed[], ofEach = false): Handed[] => {
  const by = new Map<string, Handed>();
  for (const h of handed) { const key = `${h.message.athleteId} ${ofEach ? h.message.tag : ''}`, was = by.get(key); by.set(key, was ? { ...h, updated: h.updated || was.updated, coachLines: linesOfBoth(was.coachLines, h.coachLines) } : h); }
  return [...by.values()];
};

/** The questions about "there is a plan for this week" of the last days: whose message waits in one, who got it by one, and when the last of the watch sends asked. Of the week as a whole, and of each key alone (the same lines of the coach). Not read = none: then it is asked. */
interface Asked { waits: Set<string>; got: Set<string>; asked: string }
async function questionsOf(db: Db, week: string, keys: string[], ids: string[]): Promise<{ all: Asked; of: Map<string, Asked> }> {
  const none = (): Asked => ({ waits: new Set(), got: new Set(), asked: '' });
  const all = none(), of = new Map(keys.map((k) => [k, none()]));
  try {
    for (const { held: h } of await readHeld(db)) {
      if (h.kind !== 'plan_published' || !h.about?.includes(week)) continue;
      const own = of.get(keys.find((k) => h.group.endsWith(`:${k}`)) ?? '');
      if (own && h.touchedAt > own.asked) own.asked = h.touchedAt;
      const add = (id: string, to: 'waits' | 'got') => { all[to].add(id); own?.[to].add(id); };
      const waiting = (h.state === 'waiting' && !isLate(h, Date.now())) || h.state === 'approved';
      if (waiting || h.state === 'sending') {
        for (const p of (await readBodies(db, h.bodies ?? [])).parts) if (p.t === 'one' && p.o.about === week) add(p.o.athleteId, waiting ? 'waits' : 'got');
      } else if (h.state === 'sent' && h.decidedAt) {
        // Its people are gone with it; their inbox has the message. Another question may have gone out in the same minute: this one's by its words.
        const words = new Set(h.texts.flatMap((t) => [t.body, t.bodyEn]));
        for (const some of inChunks(ids)) {
          const { data, error } = await db.from('scheduled_notifications').select('audience_id, body_he').eq('kind', 'plan_published').in('audience_id', some).gte('last_sent_at', h.decidedAt).lte('last_sent_at', h.sentAt ?? h.touchedAt);
          if (error) throw error;
          for (const r of (data ?? []) as Array<{ audience_id: string; body_he: string | null }>) { all.got.add(r.audience_id); if (words.has(r.body_he ?? '')) own?.got.add(r.audience_id); }
        }
      }
    }
  } catch (err) { console.warn('[watch/group-message] who was asked about before was not read:', errorCode(err)); }
  return { all, of };
}

/**
 * Item 142: what went to many watches is told in ONE message, which waits for the owner's yes; whoever the send did not reach is not in it.
 * A library workout, or a day for academy trainees: the words of each one's own message. The club's week: "the plan is up", or "updated" for whoever had one already and for
 * a correction. Whoever is in a question about this week already is not asked about again, unless this is a correction.
 * With `saturday_plan_push` the round hour and Saturday tell of the week and ask about it themselves: while one of them is still to come,
 * here only an update to whoever was told. The coach's own lines are in the text the owner is shown, word for word, and each set of lines is a
 * question of its own; whoever has one is asked about whatever they were told or wait for already, but not twice about the same lines.
 * Whoever is told from here is recorded as told when it goes out (`tells`), and counts as told while it waits, so they do not tell them again.
 * Answers whose message waits, and whose could not be put to the owner: it is not sent. Never throws: the workouts are on the watches.
 */
export async function askForMany(db: Db, handed: Handed[], of: OfWeek | OfSend): Promise<{ waits: Set<string>; lost: Set<string> }> {
  const waits = new Set<string>(), lost = new Set<string>(), all = each(handed, 'packKey' in of);
  try {
    let list: NotifyAthleteOptions[];
    const record = new Set<string>();
    /** With `own`: of each message, the weeks to record; and who is recorded for each week. */
    let weeksOf: string[][] = [];
    const mineOf = new Map<string, Set<string>>();
    if ('packKey' in of) {
      let to = all;
      if (of.own && await planTellOn(db)) {
        // The rule of mayTellOf, recorded only once it is held.
        const { today } = of.own, told = new Map<string, Map<string, number>>();
        for (const week of new Set(all.flatMap((h) => h.weeks ?? []))) told.set(week, await toldOfWeek(db, week, 'own', all.map((h) => h.message.athleteId)));
        to = all.filter((h) => h.updated || !h.weeks?.length || h.weeks.some((week) => week <= today || !told.get(week)!.has(h.message.athleteId)));
        weeksOf = to.map((h) => h.weeks ?? []);
        to = to.map((h) => (h.weeks?.length ? { ...h, message: { ...h.message, tells: { marks: h.weeks.map((week) => ({ week, whose: 'own' as const })) } } } : h));
      }
      list = to.map(({ message }): NotifyAthleteOptions => ({ ...message, groupSend: true, sendKey: of.packKey, ...(of.askAs ? { askAs: of.askAs } : {}) }));
    } else {
      const { week, corrected } = of, key = `watch-week:${week}`, ids = all.map((h) => h.message.athleteId);
      let to = all;
      const tells = await planTellOn(db);
      if (tells) {
        const told = await toldOfWeek(db, week, 'club', ids);
        const later = !!(await waitingAt(db, week, null))
          || (!corrected && (of.publishes || Date.now() < Date.parse(israelWallToUtc(addDaysToDateStr(week, -1), SATURDAY_HOUR))));
        to = all.filter((h) => h.coachLines?.length || (told.has(h.message.athleteId) ? h.updated || corrected : !later));
        for (const { message: { athleteId: id }, coachLines } of all) if (!told.has(id)) (later && !coachLines?.length ? waits : record).add(id);
      }
      if (!corrected) {
        const before = await questionsOf(db, week, [...new Set([key, ...all.map((h) => lineKey(key, h.coachLines))])], ids);
        to = to.filter(({ message: { athleteId: id }, updated, kept, coachLines }) => {
          const same = before.of.get(lineKey(key, coachLines))!, was = coachLines?.length ? same : before.all;
          if (was.waits.has(id)) { waits.add(id); return false; }
          // The send that was cut did ask, whatever the answer was.
          if (kept && of.keptAt && same.asked >= of.keptAt) return false;
          return updated || !was.got.has(id);
        });
      }
      list = to.map(({ message: { athleteId, url }, updated, coachLines }): NotifyAthleteOptions => ({
        athleteId, url, kind: 'plan_published', category: 'program', tag: `plan-week-${week}`, sendKey: lineKey(key, coachLines), about: week,
        ...(tells ? { tells: { marks: [{ week, whose: 'club' as const }], ...(updated || corrected || coachLines?.length ? {} : { first: true as const }) } } : {}),
        copy: coachLines?.length ? (l) => planLinesCopy(l, { week, changed: updated || corrected, lines: coachLines }) : updated || corrected ? (l) => planChangedCopyFor(l, { week, body: null }) : weekCopy(week),
      }));
    }
    const mine: string[] = [];
    for (const [i, r] of (await notifyAthletes(list)).entries()) {
      const id = list[i].athleteId;
      if (r.status === 'rejected' || r.value.lost) { lost.add(id); continue; }
      if (r.value.held) { waits.add(id); continue; }
      // The switch went off meanwhile: it is out.
      if (record.has(id)) mine.push(id);
      for (const week of weeksOf[i] ?? []) mineOf.set(week, (mineOf.get(week) ?? new Set<string>()).add(id));
    }
    if (mine.length && 'week' in of) await claimTold(db, of.week, 'club', mine, 'watch');
    for (const [week, who] of mineOf) await claimTold(db, week, 'own', [...who], 'day-plan');
  } catch (err) {
    console.error('[watch/group-message] on the watches, and the message was not put to the owner:', all.length, errorCode(err));
    for (const { message: { athleteId: id } } of all) if (!waits.has(id)) lost.add(id);
  }
  return { waits, lost };
}
