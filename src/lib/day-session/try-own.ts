import { errorCode } from '@/lib/errors/swallowed';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import type { ParsedWorkout } from '@/lib/ai/types';
import { garminAccountRef } from '@/lib/garmin/account-change';
import { GarminClient } from '@/lib/garmin/client';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { persistRefreshedGarminTokens } from '@/lib/garmin/persist-tokens';
import type { StoredPaceProfile } from '@/lib/garmin/types';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { packKeyReader } from '@/lib/plans/pack-key';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import type { createServerClient } from '@/lib/supabase/server';
import { appleCandidates, resolveWatchProvider } from '@/lib/watch';
import { approvedForWatch } from '@/lib/watch/approved';
import { clubSendStop } from '@/lib/watch/easy-hold';
import { withSendLock } from '@/lib/watch/send-lock';
import { readSetting, writeSetting } from '@/lib/week-setup/server';
import type { DaySession } from './model';
import { withDayNote } from './workout';

/**
 * R48-01 "לנסות על השעון שלי": a one-day session, also one that is not published, on the watch of the coach who presses and of
 * nobody else. It is built as the club's send builds it, and named "ניסיון · …" on the watch.
 *
 * It is no delivery. No `workout_deliveries` row is written, so no status, count, reminder, "send again" or run matching can
 * see it, and nothing of the coach's own day is read, replaced or taken off: the trial stands beside it. What is kept is one
 * `app_settings` row per person with the Garmin ids, so that it can be taken off again. There is one trial at a time: the next
 * one takes the earlier one off once it is there itself.
 *
 * Garmin only: an Apple Watch gets its workouts from the delivery rows themselves.
 */
type Db = ReturnType<typeof createServerClient>;

const key = (athleteId: string) => `watch_try:${athleteId}`;
const PREFIX = 'ניסיון · ';

interface Stored { v: 1; date: string; title: string; at: string; ids: string[]; /** The Garmin account the ids are of (a short hash). */ ref?: string | null }
export interface Trial { date: string; title: string; at: string }
export type TryWatch = 'garmin' | 'apple' | 'none';

/** Why nothing was put on the watch, before anything was. */
export class TryRefused extends Error {
  constructor(readonly code: 'no_watch' | 'apple_watch' | 'not_approved' | 'monitor_only' | 'own_week' | 'monitor_unread' | 'busy') { super(code); this.name = 'TryRefused'; }
}

const stored = async (db: Db, athleteId: string) => {
  const s = await readSetting<Stored | null>(db, key(athleteId), null);
  return s && Array.isArray(s.ids) && s.ids.length ? s : null;
};
/** The ids of another Garmin account can't be asked about or taken off with this one: such a trial is not on this watch. */
const ofAccount = (s: Stored | null, auth: unknown): Stored | null => {
  const ref = s?.ref && auth ? garminAccountRef(auth) : null;
  return ref && ref !== s!.ref ? null : s;
};
const shown = (s: Stored | null): Trial | null => s && { date: s.date, title: s.title, at: s.at };

interface Person { id: string; name: string; garmin_auth?: unknown; group_id?: string | null; groups?: { pace_profile?: unknown } | null }

async function person(db: Db, athleteId: string): Promise<{ me: Person | null; watch: TryWatch }> {
  const { data, error } = await db.from('athletes').select('id, name, garmin_auth, group_id, groups!group_id(pace_profile)').eq('id', athleteId).maybeSingle();
  if (error) throw error;
  const me = data as Person | null;
  if (!me) return { me, watch: 'none' };
  const apple = await appleCandidates(db, [me] as never, { orThrow: true });
  return { me, watch: resolveWatchProvider(me as never, apple) === 'apple' ? 'apple' : me.garmin_auth ? 'garmin' : 'none' };
}

/** The trial that is on this person's watch, and whether one can be put there. */
export async function ownTrial(db: Db, athleteId: string): Promise<{ trial: Trial | null; watch: TryWatch }> {
  const [s, p] = await Promise.all([stored(db, athleteId), person(db, athleteId)]);
  return { trial: shown(ofAccount(s, p.me?.garmin_auth)), watch: p.watch };
}

/** Taken off and asked about: only Garmin saying "not there" counts. Answers the ids that are, or may be, still there. */
async function takeOff(garmin: GarminClient, ids: string[]): Promise<string[]> {
  const left: string[] = [];
  for (const id of ids) {
    try { await garmin.deleteWorkout(id); } catch { /* gone already, or not: the next line decides */ }
    if (await garmin.workoutExists(id).catch(() => true)) left.push(id);
  }
  return left;
}

/** The session as this coach's own pack would get it, one Garmin workout for each part. */
async function build(db: Db, s: DaySession, me: Person) {
  const dayOfWeek = new Date(`${s.date}T12:00:00`).getDay();
  const base = normalizeWorkoutParts({ workouts: [{ dayOfWeek, name: s.title || 'אימון', steps: s.steps }] }).workouts;
  const grouped = splitIntoGroups({ workouts: base });
  const own: ParsedWorkout[] = grouped[(await packKeyReader(db))(me.group_id)]?.workouts ?? base;
  const parts = withDayNote(withGroupPaces(normalizeWorkoutParts({ workouts: own }).workouts, grouped), s);
  const pace = (me.groups?.pace_profile || {}) as StoredPaceProfile;
  return parts.filter((w) => w.steps?.length).map((w) => {
    const g = convertToGarminWorkout(w, pace, { paceTarget: false, note: true });
    return { ...g, workoutName: PREFIX + g.workoutName };
  });
}

/** On to the watch of `athleteId`, who is the one asking. Throws TryRefused, or Garmin's own error with nothing of this try left there. */
export async function tryOnOwnWatch(db: Db, s: DaySession, athleteId: string): Promise<Trial> {
  const { me, watch } = await person(db, athleteId);
  if (!me || watch === 'none') throw new TryRefused('no_watch');
  if (watch === 'apple') throw new TryRefused('apple_watch');
  if (!(await approvedForWatch(db, [athleteId], { orThrow: true })).has(athleteId)) throw new TryRefused('not_approved');
  // Marked "monitoring only": nothing of ours on this watch, a trial of their own too.
  const stop = await clubSendStop(db, athleteId, s.date);
  if (stop) throw new TryRefused('easyWeek' in stop ? 'own_week' : 'monitorOnly' in stop ? 'monitor_only' : 'monitor_unread');
  // Built first: what cannot be built must not reach the account in part.
  const workouts = await build(db, s, me);
  if (!workouts.length) throw new Error('the session has no steps to send');
  // Its own turn, not the day's: a trial never holds up the send of the coach's real workout.
  const turn = await withSendLock(db, athleteId, ['try'], async () => {
    const earlier = ofAccount(await stored(db, athleteId), me.garmin_auth);
    const before = earlier?.ids ?? [];
    const garmin = new GarminClient(me.garmin_auth as never);
    const now: Stored = { v: 1, date: s.date, title: s.title || 'אימון', at: new Date().toISOString(), ids: [], ref: garminAccountRef(me.garmin_auth) };
    try {
      for (const w of workouts) {
        now.ids.push(await garmin.createWorkout(w));
        // Kept before it gets its date: this id is the only way to take it off again.
        await writeSetting(db, key(athleteId), { ...now, ids: [...now.ids, ...before] });
        await garmin.scheduleWorkout(now.ids.at(-1)!, s.date);
      }
      await garmin.verifyWorkoutOnAccount(now.ids.at(-1)!);
    } catch (err) {
      const left = await takeOff(garmin, now.ids);
      // The earlier trial, when there was one, is what the watch still has.
      await keep(db, athleteId, earlier ? { ...earlier, ids: [...before, ...left] } : { ...now, ids: left }).catch((e) => console.error('[day-session/try] what is left on the watch was not kept', errorCode(e)));
      await persistRefreshedGarminTokens(db, athleteId, garmin);
      throw err;
    }
    // The new one is there; an earlier one that would not go stays on record for the removal.
    const left = before.length ? await takeOff(garmin, before) : [];
    if (before.length) await keep(db, athleteId, { ...now, ids: [...now.ids, ...left] }).catch((e) => console.error('[day-session/try] the earlier trial is still on record', errorCode(e)));
    await persistRefreshedGarminTokens(db, athleteId, garmin);
    return shown(now)!;
  });
  if (turn.busy) throw new TryRefused('busy');
  return turn.value;
}

/** Nothing left there = no row. */
async function keep(db: Db, athleteId: string, s: Stored): Promise<void> {
  if (s.ids.length) return writeSetting(db, key(athleteId), s);
  const { error } = await db.from('app_settings').delete().eq('key', key(athleteId));
  if (error) throw error;
}

/** Off the watch. False = Garmin still shows it, or did not answer: it stays on record and can be tried again. */
export async function removeOwnTrial(db: Db, athleteId: string): Promise<boolean> {
  const turn = await withSendLock(db, athleteId, ['try'], async () => {
    const s = await stored(db, athleteId);
    if (!s) return true;
    const { me } = await person(db, athleteId);
    if (!me?.garmin_auth) throw new TryRefused('no_watch');
    if (!ofAccount(s, me.garmin_auth)) { await keep(db, athleteId, { ...s, ids: [] }); return true; }
    const garmin = new GarminClient(me.garmin_auth as never);
    const left = await takeOff(garmin, s.ids);
    await persistRefreshedGarminTokens(db, athleteId, garmin);
    await keep(db, athleteId, { ...s, ids: left });
    return !left.length;
  });
  if (turn.busy) throw new TryRefused('busy');
  return turn.value;
}
