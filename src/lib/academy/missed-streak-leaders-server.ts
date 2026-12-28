// "Missed in a row", to the leader of a pack (switch `missed_streak_leaders`; the rules: ./missed-streak.ts). Server-only.
//
// A leader is a runner, not staff. So the message is a count and nothing else: no name, and no word of who was left out or
// why. It counts only what "השבוע של הדבוקה" (GET /api/packs/[id]/leader-status) already shows that same leader: this plan
// week, by that page's own marks, of the members they see there. An academy trainee, and whoever has another week than the
// pack's, has no marks on it and is in no count here either.

import type { createServerClient } from '@/lib/supabase/server';
import { settled } from '@/lib/athletes/away';
import { readAway } from '@/lib/athletes/away-server';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { backOn } from '@/lib/coach/attention';
import { errorCode } from '@/lib/errors/swallowed';
import { featureKnown, featureOnForAnyone } from '@/lib/features/server';
import { PackLaneUnknownError } from '@/lib/groups/pack-lane';
import { missedStreakLeaderCopy } from '@/lib/notifications/copy';
import { buildMemberStatus, LEADER_STATUS_FEATURE, ownWeekIds, packWeekWorkouts, planDays, traineeIds, weekRuns } from '@/lib/packs/leader-status';
import { packMembers } from '@/lib/packs/server';
import { notifyAthlete } from '@/lib/push';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { addDaysToDateStr, israelNow, israelToday } from '@/lib/utils';
import { isPlanOutside, planOutsideFrom } from '@/lib/watch/monitor-only';
import { inTheClub, under21 as under21ByMark } from './ask-coach-unhandled-server';
import { alreadyTold, countStreak, dataSince, LEADER_STREAK_TAG, leaderStreakTag, STREAK_WEEKS, toldDays } from './missed-streak';
import { appleIds, MISSED_STREAK_HOUR, readRaceDays, readRunDays, readSyncs, type Ledger } from './missed-streak-server';
import { readAcademySettings } from './settings-server';

type Db = ReturnType<typeof createServerClient>;

export const MISSED_STREAK_LEADERS_FEATURE = 'missed_streak_leaders' as const;
export const MISSED_STREAK_LEADER_KIND = 'missed_streak_leader';

const AT_ONCE = 100;

/** Under 21 by the mark or the role, or by the birth date (`isUnder21`). THROWS when it was not read: then nobody is counted and nobody is told. */
async function under21(db: Db, ids: string[], today: string): Promise<Set<string>> {
  const out = await under21ByMark(db, ids);
  for (let i = 0; i < ids.length; i += AT_ONCE) {
    const read = (cols: string) => db.from('athletes').select(cols).in('id', ids.slice(i, i + AT_ONCE));
    let r = await read('id, birth_date, is_youth');
    if (r.error && isMissingColumn(r.error, 'is_youth')) r = await read('id, birth_date'); // before 414: no youth
    if (r.error) throw r.error;
    for (const p of (r.data ?? []) as unknown as Array<{ id: string; birth_date?: string | null; is_youth?: boolean | null }>) if (isUnder21(p, today)) out.add(p.id);
  }
  return out;
}

interface PackMissed { athleteId: string; first: string; lastRun: string | null; since: string | null }

/**
 * Of this pack, who missed `threshold` or more in a row this week, and we know it. THROWS on a read that failed. Nobody
 * under 21, injured or on a break, and nobody whose data stopped: they are not in the answer, and nothing says so.
 */
async function packMissed(db: Db, packId: string, today: string, threshold: number): Promise<PackMissed[]> {
  const members = await packMembers(db, packId);
  const all = members.map((m) => m.athleteId);
  if (!all.length) return [];
  const [{ weekStart, workouts }, awayRows, young, outside] = await Promise.all([
    packWeekWorkouts(db, today, packId), readAway(db, all), under21(db, all, today), planOutsideFrom(db, all),
  ]);
  if (!awayRows) throw new Error('who is out was not read');
  if (!workouts.length) return [];
  const away = new Map(awayRows.map((a) => [a.id, settled(a, today)]));
  const ids = all.filter((id) => !young.has(id) && (away.get(id)?.availability ?? 'active') === 'active' && !isPlanOutside(outside, id, weekStart));
  if (!ids.length) return [];

  const from = addDaysToDateStr(weekStart, -7 * (STREAK_WEEKS - 1));
  const [runs, trainees, ownWeek, runDays, races] = await Promise.all([
    weekRuns(db, ids, weekStart), traineeIds(db, ids), ownWeekIds(db, ids, weekStart), readRunDays(db, ids, from), readRaceDays(db, ids),
  ]);
  const marked = buildMemberStatus(members.filter((m) => ids.includes(m.athleteId)), planDays(weekStart, workouts), runs, new Map(), today, trainees, ownWeek)
    .filter((m) => !m.noMarks);
  const counted = marked.map((m) => {
    const row = away.get(m.athleteId);
    const since = row ? backOn(row) : null;
    const planned = m.days.filter((d) => d.status === 'missed' || d.status === 'done' || d.status === 'partial')
      .map((d) => ({ date: d.date, completed: d.status !== 'missed' }));
    return { id: m.athleteId, since, streak: countStreak({ today, planned, runDays: runDays.get(m.athleteId) ?? [], since, races: races.get(m.athleteId) ?? [] }) };
  }).filter((c) => c.streak.count >= threshold);
  if (!counted.length) return [];

  const who = counted.map((c) => c.id);
  const [syncs, apple] = await Promise.all([readSyncs(db, who), appleIds(db, who)]);
  return counted.filter((c) => dataSince(syncs.get(c.id), apple.has(c.id), c.streak.last!).known)
    .map((c) => ({ athleteId: c.id, first: c.streak.first!, lastRun: c.streak.lastRun, since: c.since }));
}

/** leader → the packs they lead. Before migration 215 nobody leads. THROWS on any other failure. */
async function ledPacks(db: Db): Promise<Map<string, string[]>> {
  const rows = await fetchAllRows<{ pack_id: string; athlete_id: string }>((a, b) => db.from('pack_leaders').select('pack_id, athlete_id')
    .order('pack_id').order('athlete_id').range(a, b)).catch((err: unknown) => { if (isSchemaMissing(err)) return []; throw err; });
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.athlete_id, [...(out.get(r.athlete_id) ?? []), r.pack_id]);
  return out;
}

/**
 * The tick's step in the 10:00 hour: at most one message a day to a leader, of the runners of their own packs who were
 * added today. Each streak is told once.
 *
 * Off at first, and with any of these off nothing of anybody is read and nothing is sent: `missed_streak_leaders`, the
 * academy's setting `missedStreak.on` (its number is the number here), and `pack_leader_status`, the page the message leads
 * to. The two switches are asked for each leader: one who may not open the page is not told.
 *
 * The day's row is held while it runs and given back when somebody who should have been told was not, as in runMissedStreakPush.
 */
export async function runMissedStreakLeadersPush(db: Db, now: Date, ledger: Ledger): Promise<number> {
  if (israelNow(now).hour !== MISSED_STREAK_HOUR) return 0;
  if ((await featureOnForAnyone(MISSED_STREAK_LEADERS_FEATURE, db)) !== true) return 0;
  if ((await featureOnForAnyone(LEADER_STATUS_FEATURE, db)) !== true) return 0;
  const { missedStreak } = await readAcademySettings();
  if (missedStreak.on !== true) return 0;
  const today = israelToday(now);
  const dayTag = `missed-streak-leaders-day:${today}`;
  if ((await ledger.already(dayTag)) !== false || !(await ledger.claimFired(dayTag))) return 0;
  let done: { sent: number; again: boolean };
  try {
    done = await tellLeaders(db, today, missedStreak.count, ledger);
  } catch (err) {
    await ledger.releaseFired(dayTag);
    throw err;
  }
  if (done.again) await ledger.releaseFired(dayTag);
  else await ledger.markFired(dayTag, done.sent);
  return done.sent;
}

/**
 * Where the message leads: "השבוע של הדבוקה" of the one pack that holds everybody it counts (the app's address; an older app and the website
 * open the home by it, as by the bare one). From two packs or more, or not known: the bare home, where the leader has a row for each pack.
 */
const leaderWeekUrl = (counted: string[], byPack: Map<string, Set<string>>): string => {
  const pack = counted.length ? [...byPack].find(([, who]) => counted.every((id) => who.has(id)))?.[0] : undefined;
  return pack ? `/dashboard?packWeek=${encodeURIComponent(pack)}` : '/dashboard';
};

async function tellLeaders(db: Db, today: string, threshold: number, ledger: Ledger): Promise<{ sent: number; again: boolean }> {
  let sent = 0;
  let again = false;
  const led = await ledPacks(db);
  if (!led.size) return { sent, again };
  // In the club now, and nobody under 21.
  const inClub = await inTheClub(db, [...led.keys()]);
  for (const id of await under21(db, [...inClub.keys()], today)) inClub.delete(id);
  const leaders: string[] = [];
  for (const id of inClub.keys()) {
    const on = [await featureKnown(MISSED_STREAK_LEADERS_FEATURE, id, db), await featureKnown(LEADER_STATUS_FEATURE, id, db)];
    if (on.includes(false)) continue;
    if (on.includes(null)) again = true; // not read is not "off": the next run of the hour asks again
    else leaders.push(id);
  }
  if (!leaders.length) return { sent, again };

  const missed = new Map<string, PackMissed[]>();
  for (const pack of new Set(leaders.flatMap((id) => led.get(id) ?? []))) {
    try {
      missed.set(pack, await packMissed(db, pack, today, threshold));
    } catch (err) {
      // Nobody can say which week is this pack's: the page says so too, and there is nothing to count.
      if (!(err instanceof PackLaneUnknownError)) throw err;
      console.error('[missed-streak-leaders] a pack whose week is not known:', errorCode(err));
    }
  }
  if (![...missed.values()].some((m) => m.length)) return { sent, again };

  const told = toldDays((await fetchAllRows<{ url: string }>((a, b) => db.from('scheduled_notifications').select('url')
    .eq('kind', 'training_before').eq('status', 'sent').like('url', `#ledger:${LEADER_STREAK_TAG}%`).order('id').range(a, b))).map((r) => r.url), LEADER_STREAK_TAG);
  const toldToday = new Set([...told].filter(([, day]) => day === today).map(([key]) => key.split(':')[0]));

  for (const leaderId of leaders) {
    if (toldToday.has(leaderId)) continue; // by an earlier run of this hour
    const fresh = new Map<string, PackMissed>();
    const byPack = new Map<string, Set<string>>();
    for (const pack of led.get(leaderId) ?? []) {
      const theirs = missed.get(pack) ?? [];
      if (!theirs.length) continue;
      // Only whom the page shows this leader: never staff's view of the pack.
      const seen = new Set((await packMembers(db, pack, { athleteId: leaderId, isStaff: false })).map((m) => m.athleteId));
      const added = theirs.filter((p) => p.athleteId !== leaderId && seen.has(p.athleteId) && !alreadyTold(told.get(`${leaderId}:${p.athleteId}`), p));
      for (const p of added) fresh.set(p.athleteId, p);
      byPack.set(pack, new Set(added.map((p) => p.athleteId)));
    }
    if (!fresh.size) continue;
    // Written before the push: one that was not written is not in the count, and is asked again tomorrow.
    const tags: string[] = [];
    const counted: string[] = [];
    for (const p of fresh.values()) {
      const tag = leaderStreakTag(leaderId, p.athleteId, p.first, today);
      if (await ledger.claimFired(tag)) { tags.push(tag); counted.push(p.athleteId); }
    }
    if (!tags.length) { again = true; continue; }
    let reached = false;
    try {
      const r = await notifyAthlete({
        athleteId: leaderId,
        kind: MISSED_STREAK_LEADER_KIND,
        actorAthleteId: null,
        copy: (locale) => missedStreakLeaderCopy(locale, { threshold, added: tags.length, packs: led.get(leaderId)?.length ?? 1 }),
        url: leaderWeekUrl(counted, byPack),
        tag: 'missed-streak-leader',
        category: 'coach',
      });
      // No device took it and no inbox row was written. One that may have arrived is not sent again.
      reached = !(r.lost && r.delivered === 0 && !r.unsure);
    } catch (err) {
      // notifyAthlete throws only before the push: nobody was told.
      console.error('[missed-streak-leaders] push failed:', errorCode(err));
    }
    if (!reached) {
      for (const t of tags) await ledger.releaseFired(t);
      again = true;
      continue;
    }
    for (const t of tags) await ledger.markFired(t, 1);
    sent += 1;
  }
  return { sent, again };
}
