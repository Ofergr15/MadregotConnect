// Task 137d: a trainee's Garmin link broke, and their own academy coach hears of it once. Server-only.
//
// What "broken" is comes from where the trainee's own "connect again" comes from (lib/garmin/auth-backoff.ts). A read that
// failed is never "broken": every read here throws, and then nothing is sent and the next hour asks again.
//
// Told once until it was repaired and broke again: the ledger row carries the link's last good sync. Only a good sync moves
// it, so a link refused for weeks, refused after it had stopped, or connected again without one sync is the same break.
//
// Somebody whose plan is kept outside the app IS told of: their coach knows them here only by the runs that arrive.
// Nobody under 21 is.

import type { createServerClient } from '@/lib/supabase/server';
import type { TickLedger } from '@/lib/cron/tick-ledger';
import { errorCode } from '@/lib/errors/swallowed';
import { featureKnown, featureOnForAnyone } from '@/lib/features/server';
import { garminReconnect } from '@/lib/garmin/auth-backoff';
import { garminLinkBrokenCopy } from '@/lib/notifications/copy';
import { notifyAthlete } from '@/lib/push';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { israelNow } from '@/lib/utils';
import { youthAthleteIds } from '@/lib/youth/world';
import { allAcademyTraineeIds } from './book-server';
import { academyTraineeUrl } from './deep-links';
import { activeStaff } from './missed-streak-server';
import { coachesOf, coachIdsByTrainee } from './trainee-coaches';
import { u21Among } from './u21';

type Db = ReturnType<typeof createServerClient>;
type Ledger = Pick<TickLedger, 'claimFired' | 'releaseFired' | 'markFired'>;

export const LINK_BROKEN_FEATURE = 'coach_garmin_link_broken' as const;
export const LINK_BROKEN_KIND = 'academy_link_broken';
/** From 09:00 until before 20:00, Israel. A link that breaks at night is seen at 09:00 and told at 11:00. */
export const LINK_BROKEN_HOURS = { from: 9, until: 20 } as const;
const HOUR_MS = 3_600_000;
/** A refusal that heals by itself is over sooner (auth-backoff tries at every tick of the first hour). */
export const REFUSED_FOR_MS = 2 * HOUR_MS;
/** Nobody in the club synced for this long: it is our sync or Garmin that is down, not one person's link. The sync runs every
 *  five minutes. Always shorter than REFUSED_FOR_MS, or an outage in between would look like everybody's link broke. */
export const CLUB_SYNC_ALIVE_MS = 45 * 60_000;
/** After an outage the first good sync comes at once, and the others within the hour (auth-backoff tries a refused link once an
 *  hour). So a break is told only when it was already seen, with the club's sync alive, this long before. */
export const SEEN_FOR_MS = 65 * 60_000;
const CHUNK = 100;

export interface LinkRow {
  id: string;
  has_garmin?: unknown;
  garmin_last_sync_at?: string | null;
  garmin_auth_failed_at?: string | null;
}

/** The break this link is in, by the moment it last worked. null = not broken, or not for long enough. */
export function brokenSince(row: LinkRow, nowMs: number): string | null {
  const state = garminReconnect({ ...row, garmin_auth: row.has_garmin }, nowMs);
  if (!state.needed) return null;
  if (state.reason === 'refused' && nowMs - Date.parse(row.garmin_auth_failed_at ?? '') < REFUSED_FOR_MS) return null;
  const at = Date.parse(row.garmin_last_sync_at ?? row.garmin_auth_failed_at ?? '');
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

export const linkSeenTag = (athleteId: string, since: string) => `link-seen:${athleteId}:${since}`;
export const linkBrokenTag = (coachId: string, athleteId: string, since: string) => `link-broken:${coachId}:${athleteId}:${since}`;

/** THROWS on a read that failed. */
async function brokenLinks(db: Db, now: Date): Promise<Array<{ athleteId: string; since: string }>> {
  const { data: alive, error } = await db.from('athletes').select('id')
    .gte('garmin_last_sync_at', new Date(now.getTime() - CLUB_SYNC_ALIVE_MS).toISOString()).limit(1);
  if (error) throw error;
  if (!alive?.length) return [];
  const ids = await allAcademyTraineeIds(db as never);
  const broken: Array<{ athleteId: string; since: string }> = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const rows = await fetchAllRows<LinkRow>((a, b) => db.from('athletes')
      .select('id, has_garmin, garmin_last_sync_at, garmin_auth_failed_at').in('id', chunk).order('id').range(a, b) as never);
    for (const r of rows) {
      const since = brokenSince(r, now.getTime());
      if (since) broken.push({ athleteId: r.id, since });
    }
  }
  if (!broken.length) return [];
  const youth = await youthAthleteIds(db as never);
  if (youth.failed) throw new Error('who is under 21 was not read');
  const young = await u21Among(db as never, broken.map((b) => b.athleteId));
  return broken.filter((b) => !youth.ids.has(b.athleteId) && !young.has(b.athleteId));
}

/** Of these, the breaks seen for long enough; one seen for the first time is written down. THROWS on a read that failed. */
async function seenLongEnough(db: Db, broken: Array<{ athleteId: string; since: string }>, now: Date, ledger: Ledger) {
  const url = (b: { athleteId: string; since: string }) => `#ledger:${linkSeenTag(b.athleteId, b.since)}`;
  const seen = new Map<string, number>();
  for (let i = 0; i < broken.length; i += CHUNK) {
    const { data, error } = await db.from('scheduled_notifications').select('url, last_sent_at').in('url', broken.slice(i, i + CHUNK).map(url));
    if (error) throw error;
    for (const r of (data || []) as Array<{ url: string; last_sent_at: string | null }>) seen.set(r.url, Date.parse(r.last_sent_at ?? ''));
  }
  const out: typeof broken = [];
  for (const b of broken) {
    const at = seen.get(url(b));
    if (at === undefined) await ledger.markFired(linkSeenTag(b.athleteId, b.since), 0);
    else if (now.getTime() - at >= SEEN_FOR_MS) out.push(b);
  }
  return out;
}

/**
 * The tick's step, once an hour in the day: one message to a coach about their OWN trainees' links that broke since they
 * last heard, with a count and no name. Not to a manager, not to whoever only covers, not to the trainee.
 *
 * Off (switch `coach_garmin_link_broken`, per coach): nothing past the switch is read, nothing is written or sent.
 */
export async function runLinkBrokenPush(db: Db, now: Date, ledger: Ledger): Promise<number> {
  const { hour } = israelNow(now);
  if (hour < LINK_BROKEN_HOURS.from || hour >= LINK_BROKEN_HOURS.until) return 0;
  if ((await featureOnForAnyone(LINK_BROKEN_FEATURE, db)) !== true) return 0;
  const broken = await brokenLinks(db, now);
  if (!broken.length) return 0;
  const coaches = await coachIdsByTrainee(db as never, broken.map((b) => b.athleteId), undefined, { orThrow: true });
  const staff = await activeStaff(db, [...new Set(broken.flatMap((b) => coachesOf(coaches, b.athleteId)))]);

  let sent = 0;
  for (const coachId of staff) {
    const theirs = broken.filter((b) => b.athleteId !== coachId && coachesOf(coaches, b.athleteId).includes(coachId));
    if (!theirs.length || (await featureKnown(LINK_BROKEN_FEATURE, coachId, db)) !== true) continue;
    // Written before the push, one row for each coach and break: a second server, or the next hour, finds it taken.
    const fresh: Array<{ athleteId: string; tag: string }> = [];
    for (const b of await seenLongEnough(db, theirs, now, ledger)) {
      const tag = linkBrokenTag(coachId, b.athleteId, b.since);
      if (await ledger.claimFired(tag)) fresh.push({ athleteId: b.athleteId, tag });
    }
    if (!fresh.length) continue;
    let reached = false;
    try {
      const r = await notifyAthlete({
        athleteId: coachId,
        kind: LINK_BROKEN_KIND,
        actorAthleteId: null,
        copy: (locale) => garminLinkBrokenCopy(locale, { count: fresh.length }),
        url: fresh.length === 1 ? academyTraineeUrl(fresh[0].athleteId) : '/dashboard/academy?tab=today',
        tag: 'academy-link-broken',
        category: 'management',
      });
      // No device took it and no inbox row was written. One that may have arrived is not sent again.
      reached = !(r.lost && r.delivered === 0 && !r.unsure);
    } catch (err) {
      // notifyAthlete throws only before the push: nobody was told.
      console.error('[link-broken] push failed:', errorCode(err));
    }
    for (const { tag } of fresh) await (reached ? ledger.markFired(tag, 1) : ledger.releaseFired(tag));
    if (reached) sent += 1;
  }
  return sent;
}
