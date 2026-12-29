import { errorCode } from '@/lib/errors/swallowed';
import type { EnablementRow, FeatureKey } from '@/lib/features/flags';
import { personalDates } from '@/lib/plans/personal-week';
import { isManualPlan } from '@/lib/plans/scope-server';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { withTimeout } from '@/lib/with-timeout';
import { monitorStop, type MonitorStop } from './monitor-only';
import { EASY_NOT_READ_MESSAGE, EASY_WEEK_MESSAGE } from './send-words';

/**
 * AN EASY WEEK OF A CLUB RUNNER (question 28): staff chose easy runs for one runner of a pack, and until staff return them the pack's
 * workouts do not go to that runner's watch. This is the one question every send asks, beside "monitoring only" (monitor-only.ts):
 * lib/garmin/push-week.ts, the Apple queue (providers/apple.ts, and what the phone collects: pending.ts), a one-day session and a trial.
 *
 * The state is one personal row of EASY_MARK: on = it holds from the day of `set_at`, which can be a coming one ("from next week"), and before
 * that day the pack's workouts are still theirs; off = it ended on the day of `set_at`, and they are theirs again from the NEXT day. The runs themselves are an ordinary week written by hand (lib/plans/easy-week.ts).
 *
 * The switch `easy_week_club` is not asked here: it opens the screens and the start. Somebody who is on an easy week when it is turned off
 * stays on it until staff return them, for a hard workout must not go out because a switch changed.
 *
 * NOT READ IS NOT "NO EASY WEEK": then nothing is sent, once this server has seen the switch or an easy week in use (`used`).
 */
export const EASY_SWITCH = 'easy_week_club' as const;
export const EASY_MARK = 'easy_week_club_person' as const;

type Db = ReturnType<typeof createServerClient>;
const READ_LIMIT_MS = 5000;
const SCREEN_LIMIT_MS = 2000;
const IDS_AT_ONCE = 200;
const READ_AT_MOST = 1000;

export class EasyNotRead extends Error {
  constructor(cause?: unknown) {
    super('easy-week-not-read', { cause });
    this.name = 'EasyNotRead';
  }
}

/** `heldFrom`: the first day that is not the pack's, null = not known, and then every day is. `clubFrom`: the first date the club's workouts may go to them; null while the easy week holds. `since`: when the row was written. */
export interface EasyMark { on: boolean; since: string | null; heldFrom: string | null; clubFrom: string | null }

type StateRow = Pick<EnablementRow, 'scope_id' | 'enabled'> & { set_at?: string | null };

function marksIn(rows: StateRow[]): Map<string, EasyMark> {
  const out = new Map<string, EasyMark>();
  for (const r of rows) {
    const at = r.set_at && !Number.isNaN(Date.parse(r.set_at)) ? r.set_at : null;
    // Ended, and the day is not known: today is the last one that is not the pack's.
    const ended = israelToday(at ? new Date(at) : new Date());
    out.set(r.scope_id, { on: r.enabled === true, since: at, heldFrom: r.enabled === true && at ? ended : null, clubFrom: r.enabled === true ? null : addDaysToDateStr(ended, 1) });
  }
  return out;
}

async function readOnce(db: Db, ids: string[], ms: number): Promise<Map<string, EasyMark>> {
  const out = new Map<string, EasyMark>();
  for (let i = 0; i < ids.length; i += IDS_AT_ONCE) {
    const some = ids.slice(i, i + IDS_AT_ONCE);
    const rows = db.from('feature_enablements').select('scope_id, enabled, set_at').in('feature', [EASY_MARK]).eq('scope_type', 'athlete');
    const { data, error } = await withTimeout(Promise.resolve(some.length === 1 ? rows.eq('scope_id', some[0]) : rows.in('scope_id', some)), ms, EASY_MARK);
    if (error && isMissingTable(error)) return out;
    if (error || !Array.isArray(data)) throw error ?? new Error('not a list');
    for (const [id, m] of marksIn(data as StateRow[])) out.set(id, m);
  }
  return out;
}

/**
 * Is this in use, as this server read it last: somebody has a row of the state or of the switch, on or off. Once it was seen in use, a failed read
 * stops the send. Until then a failed read is "nobody is on an easy week", with a line in the log: a short trouble of the database must not stop
 * everybody's workouts over something nobody uses. The price: a server that has not managed to read it even once since it started does not
 * know that it is in use, and sends. Three reads of two questions have to fail for that.
 */
let used = false;
/** When it was last read that nobody uses it: the screens do not ask again for a minute. */
let unusedAt = 0;
let askedAt = 0;
const TOLD_AGAIN_MS = 10 * 60_000;
const ASK_AGAIN_MS = 60_000;
/** What this server has seen so far, with no read: a failed read matters only then. */
export const easySeenInUse = (): boolean => used;
export const forgetEasyUse = (): void => { unusedAt = 0; askedAt = 0; used = false; unreadToldAt = 0; outage = { toldAt: 0, stopped: 0 }; };

/** At most once a minute a server. Never throws: not read leaves what was known. */
async function askUse(db: Db, ms: number): Promise<void> {
  const now = Date.now();
  if (askedAt && now >= askedAt && now - askedAt < ASK_AGAIN_MS) return;
  try {
    const { data, error } = await withTimeout(Promise.resolve(db.from('feature_enablements').select('feature').in('feature', [EASY_MARK, EASY_SWITCH]).limit(1)), ms, EASY_SWITCH);
    if (error && !isMissingTable(error)) return;
    askedAt = now;
    used = !error && !!data?.length;
    unusedAt = used ? 0 : now;
  } catch { /* what was known stays */ }
}

/** Is this in use, or was it, as far as this server knows? Never throws. Not known = no: a screen does not speak of something nobody has. */
export async function easyInUse(db: Db): Promise<boolean> {
  await askUse(db, SCREEN_LIMIT_MS);
  return used;
}

/**
 * Who of these has, or had, an easy week. Tried twice. Not read = throws EasyNotRead once this is in use, and nobody before that (`used`).
 * `sure`: not read always throws. For the staff's page, and for whatever starts, ends or takes off by the answer.
 */
export async function easyMarks(db: Db, athleteIds: string[], o: { sure?: boolean } = {}): Promise<Map<string, EasyMark>> {
  const ids = [...new Set(athleteIds)];
  if (!ids.length) return new Map();
  const read = readOnce(db, ids, READ_LIMIT_MS).catch(() => readOnce(db, ids, READ_LIMIT_MS));
  const use = askUse(db, READ_LIMIT_MS);
  try {
    const marks = await read;
    await use;
    if (marks.size) { unusedAt = 0; used = true; }
    return marks;
  } catch (err) {
    // The other question may have been answered, and it says whether this one matters.
    await use;
    if (used || o.sure) throw new EasyNotRead(err);
    tellUnread(err);
    return new Map();
  }
}

/** One line for ten minutes, as `tellOutage`. */
let unreadToldAt = 0;
function tellUnread(err: unknown): void {
  if (unreadToldAt && Date.now() - unreadToldAt < TOLD_AGAIN_MS) return;
  unreadToldAt = Date.now();
  console.error('[watch/easy-hold] who is on an easy week is not read, and this server has not seen it in use: workouts go as if nobody is.', errorCode(err));
}

/** Is that day the easy week's? */
const holds = (m: EasyMark, date: string): boolean => m.on && (!m.heldFrom || date >= m.heldFrom);

/** Who of these is on an easy week that has begun by `by` (not given: also one that is still to begin). Throws EasyNotRead. `sure`: as in easyMarks. */
export async function onEasyWeek(db: Db, athleteIds: string[], by?: string, o: { sure?: boolean } = {}): Promise<Set<string>> {
  return new Set([...await easyMarks(db, athleteIds, o)].filter(([, m]) => m.on && (!by || holds(m, by))).map(([id]) => id));
}

/** Who of these a club send of `date` does not go to: they are on an easy week, or were until that very day. Throws EasyNotRead. */
export async function noClubOn(db: Db, athleteIds: string[], date: string): Promise<Set<string>> {
  return new Set([...await easyMarks(db, athleteIds)].filter(([, m]) => holds(m, date) || (m.clubFrom !== null && date < m.clubFrom)).map(([id]) => id));
}

/** From which week on the club's week is not theirs to be judged by, also after the last week that was written. For screens: not read = nobody. */
export async function easyOutsideFrom(db: Db, athleteIds: string[], ms = SCREEN_LIMIT_MS): Promise<Map<string, string>> {
  return (await easyOutsideWith(db, athleteIds, null, ms)).easy;
}

/**
 * The same, and in the same read the rows of one more switch (`also`), so that a feed page asks once and not twice. `rows`: null = they were not
 * read here (nobody uses the easy week, so nothing was asked; the read failed; or the list was cut), and the caller asks by itself. Never throws,
 * unless `sure`: then it is always read, and not read throws.
 */
export async function easyOutsideWith(db: Db, athleteIds: string[], also: FeatureKey | null, ms = SCREEN_LIMIT_MS, o: { sure?: boolean } = {}): Promise<{ easy: Map<string, string>; rows: EnablementRow[] | null }> {
  try {
    if (!o.sure && unusedAt && Date.now() - unusedAt < ASK_AGAIN_MS) return { easy: new Map(), rows: null };
    // One read for all the questions, and none for a minute after it said that nobody uses this.
    const now = Date.now();
    const { data, error } = await withTimeout(Promise.resolve(db.from('feature_enablements').select('feature, scope_type, scope_id, enabled, set_at').in('feature', [EASY_MARK, EASY_SWITCH, ...(also ? [also] : [])]).limit(READ_AT_MOST)), ms, EASY_MARK);
    if (error && !isMissingTable(error)) throw error;
    const all = (error ? [] : data ?? []) as Array<EnablementRow & { set_at?: string | null }>;
    if (o.sure && all.length >= READ_AT_MOST) throw new Error('the list was cut');
    const rows = all.filter((r) => r.feature === EASY_MARK || r.feature === EASY_SWITCH);
    askedAt = now;
    used = rows.length > 0;
    unusedAt = used ? 0 : now;
    const asked = new Set(athleteIds);
    const marks = marksIn(rows.filter((r) => r.feature === EASY_MARK && asked.has(r.scope_id)));
    // A week it began in the middle of began as the pack's, and it has a week of its own, which wins.
    const firstWeek = (day: string) => (planWeekStartOf(day) === day ? day : addDaysToDateStr(planWeekStartOf(day), 7));
    const easy = new Map([...marks].filter(([, m]) => m.on).map(([id, m]) => [id, m.heldFrom ? firstWeek(m.heldFrom) : ''] as const));
    return { easy, rows: also && all.length < READ_AT_MOST ? all.filter((r) => r.feature === also) : null };
  } catch (err) {
    if (o.sure) throw new EasyNotRead(err);
    console.error('[watch/easy-hold] who is on an easy week was not read:', errorCode(err));
    return { easy: new Map(), rows: null };
  }
}

/** For the screens that show one runner "my week": the first week that is not the pack's for them, null = all of them are. Not read = null. */
export async function ownWeekOnlyFrom(db: Db, athleteId: string | null | undefined): Promise<string | null> {
  return athleteId ? (await easyOutsideFrom(db, [athleteId])).get(athleteId) ?? null : null;
}

type EasyStop = MonitorStop & { easyWeek?: true };
/** `none`: what is said when no date of the send may go; not given = nothing was left to send. */
type Hold = { stop: EasyStop } | { may: (date: string) => boolean; none?: EasyStop };
const HELD: EasyStop = { error: EASY_WEEK_MESSAGE, monitorOnly: true, easyWeek: true };

/**
 * The state was not read, and this send is the week an academy coach wrote for a trainee: an easy week of the club never holds it, so it goes. Only
 * when both are read: the week is this runner's own and not made by hand, and the runner is in the academy.
 */
async function academyWeek(db: Db, athleteId: string, planId: string | null): Promise<boolean> {
  if (!planId) return false;
  try {
    const [plan, who] = await Promise.all([
      withTimeout(Promise.resolve(db.from('weekly_plans').select('athlete_id, parsed_workouts').eq('id', planId).maybeSingle()), READ_LIMIT_MS, 'plan'),
      withTimeout(Promise.resolve(db.from('athletes').select('is_academy').eq('id', athleteId).maybeSingle()), READ_LIMIT_MS, 'academy'),
    ]);
    if (plan.error || who.error || !plan.data) return false;
    return plan.data.athlete_id === athleteId && !isManualPlan(plan.data) && who.data?.is_academy === true;
  } catch {
    return false;
  }
}

/** One line in the log for an outage, with how many sends it stopped so far, and not one for each send. Nobody is pushed: the staff home says it too (api/admin/needs-you). */
let outage = { toldAt: 0, stopped: 0 };
function tellOutage(err: unknown): void {
  outage.stopped += 1;
  if (outage.toldAt && Date.now() - outage.toldAt < TOLD_AGAIN_MS) return;
  outage.toldAt = Date.now();
  console.error('[watch/easy-hold] OUTAGE: who is on an easy week is not read, and workouts do not go to the watches. Sends stopped so far:', outage.stopped, errorCode(err));
}

/**
 * THE CHECK of a send to one person. null = nothing holds it. `stop`: nothing goes. `may`: only these dates go.
 * Of a week written by hand only the runner's own days pass: its other days are the club's. A week an academy coach wrote is not the pack's.
 */
export async function easyHold(db: Db, athleteId: string, planId: string | null): Promise<Hold | null> {
  try {
    const mark = (await easyMarks(db, [athleteId])).get(athleteId);
    // An old one says nothing any more; two days, for a runner whose own date is behind Israel's.
    if (!mark || (mark.clubFrom && mark.clubFrom < addDaysToDateStr(israelToday(), -1))) return null;
    let own: ReadonlySet<string> | null = null;
    if (planId) {
      const { data, error } = await db.from('weekly_plans').select('id, athlete_id, week_start_date, parsed_workouts').eq('id', planId).maybeSingle();
      if (error) throw error;
      const plan = data as { athlete_id?: string | null; week_start_date?: string | null; parsed_workouts?: unknown } | null;
      if (plan?.athlete_id === athleteId) {
        if (!isManualPlan(plan)) return null;
        own = new Set(personalDates(plan, String(plan.week_start_date ?? '').slice(0, 10)));
      }
    }
    if (holds(mark, israelToday()) && !own?.size) return { stop: HELD };
    if (mark.on) return { may: (date) => !!own?.has(date) || !holds(mark, date), ...(own?.size ? {} : { none: HELD }) };
    return { may: (date) => !!own?.has(date) || (!!mark.clubFrom && date >= mark.clubFrom) };
  } catch (err) {
    if (await academyWeek(db, athleteId, planId)) return null;
    tellOutage(err);
    return { stop: { error: EASY_NOT_READ_MESSAGE, notReadOnly: true } };
  }
}

/** Both checks of one send of the club's on one date: a one-day session, a staff member's trial. null = it goes. */
export async function clubSendStop(db: Db, athleteId: string, date: string): Promise<(MonitorStop & { easyWeek?: true }) | null> {
  const stop = await monitorStop(db, athleteId, null);
  if (stop) return stop;
  const hold = await easyHold(db, athleteId, null);
  if (!hold) return null;
  if ('stop' in hold) return hold.stop;
  return hold.may(date) ? null : HELD;
}
