import type { TickLedger } from '@/lib/cron/tick-ledger';
import { errorCode, noteSwallowed } from '@/lib/errors/swallowed';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { meetupCancelledCopy } from '@/lib/notifications/copy';
import { contentKey, keyed } from '@/lib/notifications/told';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isStaffRow, youthAthleteIds } from '@/lib/youth/world';
import { addDaysIso } from './meetups';
import { rosterFull, type Db, type MeetupRow, type RequestRow } from './meetups-server';
import { changeFanout, clockMin } from './together';

/**
 * A run was cancelled and the server stopped before everybody was told: the tick tells the rest, once.
 *
 * Who: whoever `cancelRun` tells (going or waiting, never the host), is still in the club, and has no message that this run is off. The same words
 * and the same key, so a host who cancels again after this tells nobody twice.
 *
 * Once: a ledger row for each run and person, written before the push. Two servers, or a run of the tick that was cut,
 * find it taken. Not read who was told: nobody is told now, the next tick asks again.
 *
 * The run's row does not say when it was cancelled. So the first tick that sees it only writes that down, and people are
 * told from the next ones: the host's own request, which may still be sending, has ended by then.
 */
export const CANCEL_REST_FEATURE = 'cancelled_run_tell_rest' as const;
/** Longer than a request may take. */
export const CANCEL_SEEN_MS = 4 * 60_000;
/** The default quiet hours (lib/notifications/quiet-hours.ts): a message in them makes no sound. */
const NIGHT = { from: 22 * 60, to: 7 * 60 };
/** A run from this hour on: told at 07:00 there is still time to hear it. */
const MORNING_ENOUGH = 8 * 60;

type Ledger = Pick<TickLedger, 'claimFired' | 'releaseFired' | 'markFired'>;
type Now = { date: string; minute: number };

/** Still ahead, and now is a time to say so. At night only a run that starts before the morning can be heard of. */
export function tellNow(run: { date: string; startTime: string }, now: Now): boolean {
  const start = clockMin(run.startTime);
  if (Number.isNaN(start) || run.date < now.date || (run.date === now.date && start <= now.minute)) return false;
  const late = now.minute >= NIGHT.from;
  if (!late && now.minute >= NIGHT.to) return true;
  const morning = late ? addDaysIso(now.date, 1) : now.date;
  return run.date < morning || (run.date === morning && start < MORNING_ENOUGH);
}

export async function tellRestOfCancelled(db: Db, now: Now, ledger: Ledger, nowMs = Date.now()): Promise<number> {
  if (!(await clubSwitchOn(CANCEL_REST_FEATURE, db))) return 0;
  const runs = (await fetchAllRows<MeetupRow>((a, b) => db.from('run_meetups').select('*')
    .eq('status', 'cancelled').gte('date', now.date).order('id').range(a, b) as never))
    .filter((m) => tellNow({ date: m.date, startTime: m.start_time }, now));
  let told = 0;
  for (const m of runs) {
    try { told += await tellRest(db, m, ledger, nowMs); } catch (err) { noteSwallowed('runs.cancel-rest', err); }
  }
  return told;
}

/** THROWS on a read that failed, before anything is sent. */
async function tellRest(db: Db, m: MeetupRow, ledger: Ledger, nowMs: number): Promise<number> {
  const { data: reqs, error } = await db.from('run_meetup_requests').select('athlete_id, status').eq('meetup_id', m.id);
  if (error) throw error;
  const all = changeFanout({ hostId: m.host_athlete_id, rows: ((reqs || []) as Array<{ athlete_id: string; status: RequestRow['status'] }>).map((r) => ({ athleteId: r.athlete_id, status: r.status })) });
  if (!all.length) return 0;

  const url = `/dashboard/run-together/${m.id}`;
  const kind = 'meetup_cancelled';
  // By the page it opens, so messages from before there were keys count too, whatever the note said.
  const had = await fetchAllRows<{ audience_id: string | null }>((a, b) => db.from('scheduled_notifications').select('audience_id')
    .eq('kind', kind).eq('url', url).order('id').range(a, b) as never);
  const heard = new Set(had.map((r) => r.audience_id));
  const missed = all.filter((id) => !heard.has(id));
  if (!missed.length) return 0;
  const { data: rows, error: peopleError } = await db.from('athletes').select('id, status, role, extra_roles').in('id', [m.host_athlete_id, ...missed]);
  if (peopleError) throw peopleError;
  const people = new Map(((rows || []) as Array<{ id: string; status: string | null; role: string | null; extra_roles: string[] | null }>).map((r) => [r.id, r]));
  // Somebody removed from the club, or deleted, hears nothing.
  const rest = missed.filter((id) => people.has(id) && people.get(id)?.status !== 'removed');
  if (!rest.length) return 0;

  const seenTag = `cancel-seen:${m.id}`;
  const { data: seen, error: seenError } = await db.from('scheduled_notifications').select('last_sent_at').eq('url', `#ledger:${seenTag}`).limit(1);
  if (seenError) throw seenError;
  const seenAt = (seen as Array<{ last_sent_at: string | null }> | null)?.[0]?.last_sent_at;
  if (!seenAt) { await ledger.markFired(seenTag, 0); return 0; }
  if (nowMs - Date.parse(seenAt) < CANCEL_SEEN_MS) return 0;

  // notifyAthlete also says "suppressed" when it could not read who is under 21 or who is staff. The first is asked here, and
  // a good answer stays good in this process; the second is known from the rows above.
  const youth = await youthAthleteIds(db as never);
  if (youth.failed) throw new Error('who is under 21 was not read');
  const isStaff = (id: string) => { const p = people.get(id); return !!p && isStaffRow(p); };
  const mayPass = (id: string) => (youth.ids.has(id) || youth.ids.has(m.host_athlete_id)) && (isStaff(id) || isStaff(m.host_athlete_id));

  const { notifyAthlete } = await import('@/lib/push');
  const ros = await rosterFull(db).catch((err) => { noteSwallowed('runs.cancel-rest', err); return null; });
  const note = m.cancel_note ?? null;
  const objectId = `${m.id}:${contentKey(note)}`;
  let told = 0;
  for (const athleteId of rest) {
    const tag = `cancel-told:${m.id}:${athleteId}`;
    if (!(await ledger.claimFired(tag))) continue;
    let reached = false;
    try {
      const r = await notifyAthlete({
        athleteId, kind, ...keyed(kind, objectId, athleteId), actorAthleteId: m.host_athlete_id, url, tag: `meetup-${m.id}`, category: 'teammates',
        copy: (locale) => meetupCancelledCopy(locale, { hostName: ros?.people.get(m.host_athlete_id)?.name, startTime: m.start_time, note }),
      });
      // Suppressed though a member of staff is in the pair: staff were not read there, and the next tick asks again. Any other
      // suppressed one (under 21, a test account, a host not approved) is for good, and keeps its row.
      reached = r.suppressed ? !mayPass(athleteId) : !(r.lost && r.delivered === 0 && !r.unsure);
      if (r.suppressed && reached) { await ledger.markFired(tag, 0); continue; }
    } catch (err) {
      // notifyAthlete throws only before the push.
      console.error('[cancel-rest] push failed:', errorCode(err));
    }
    if (!reached) { await ledger.releaseFired(tag); continue; }
    await ledger.markFired(tag, 1);
    told += 1;
  }
  return told;
}
