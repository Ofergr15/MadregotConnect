import { errorCode } from '@/lib/errors/swallowed';
import { createHash, randomUUID } from 'node:crypto';
import type { createServerClient } from '@/lib/supabase/server';
import { sentNoWorkout, withoutSince } from '@/lib/plan-builder/push-status';
import { nothingNew } from '@/lib/watch/old-stays';
import { WATCH_RESULTS_KEY, lineWithDays, offAfter, offWithoutDays, withResults, withoutDays, type DayResult, type PushOutcome, type RunnerResult, type WatchResultsStore, type WeekWatchResults } from './watch-results';

/**
 * THE RECORD OF A WEEK'S SEND, KEPT WHILE IT RUNS (S96).
 *
 * It used to be written once, after the last runner: a send that was cut left nobody knowing who
 * had the week. Now every runner has a line before the first delivery (`waiting`), and each line is
 * answered when that runner's delivery ends. Whoever is still waiting is among those who don't have
 * it (watch-results `summarize`), so the next tap goes to them.
 *
 * All of it is best effort: a record that can't be written never stops the send it describes.
 */

type Db = ReturnType<typeof createServerClient>;

/** No new runner after this long. The route is stopped at 300 s, and the deliveries under way have to end first. */
export const SEND_FOR_MS = 240_000;
/** Shown as it is to the staff, as the reason (the app's ServerWords.delivery, WeekSetup.tsx). */
export const NOT_SENT_YET = 'עוד לא נשלח';
/** How long after a cut send the next one goes on from where it stopped. */
const GOES_ON_FOR_MS = 12 * 3_600_000;

/** What a runner is being sent, so that only the very same week counts as "already has it". */
export const contentOf = (sent: unknown) => createHash('sha256').update(JSON.stringify(sent)).digest('hex').slice(0, 16);

/** The row as it was before a send, and its stamp: written back unchanged, it keeps that stamp too. */
type RowWas = { value: unknown; updated_at: string | null };

/** One change to the record, written only while it is still the one that was read; else made again on the newer one. */
async function change(db: Db, make: (store: WatchResultsStore, row: RowWas | null) => WatchResultsStore, was?: RowWas | null): Promise<WatchResultsStore> {
  for (let i = 0; i < 8; i++) {
    const { data: row, error } = await db.from('app_settings').select('value, updated_at').eq('key', WATCH_RESULTS_KEY).maybeSingle();
    if (error) throw error;
    const next = make(parse(row?.value), row);
    const value = JSON.stringify(next);
    // Never the stamp that was read, even within one millisecond: it is what tells two writes apart.
    const updated_at = was && value === was.value ? was.updated_at : new Date(Math.max(Date.now(), (Date.parse(row?.updated_at ?? '') || 0) + 1)).toISOString();
    if (!row) {
      const { error: insertError } = await db.from('app_settings').insert({ key: WATCH_RESULTS_KEY, value, updated_at });
      if (!insertError) return next;
      if (insertError.code !== '23505') throw insertError;
      continue;
    }
    const write = db.from('app_settings').update({ value, updated_at }).eq('key', WATCH_RESULTS_KEY);
    const { data: won, error: writeError } = await (row.updated_at ? write.eq('updated_at', row.updated_at) : write.is('updated_at', null)).select('key');
    if (writeError) throw writeError;
    if (won?.length) return next;
  }
  throw new Error('week send record busy');
}

function parse(value: unknown): WatchResultsStore {
  if (!value) return {};
  try { return ((typeof value === 'string' ? JSON.parse(value) : value) as WatchResultsStore) || {}; } catch { return {}; }
}

export interface WeekSend {
  /** Got this very week from the send that was cut: not sent again. */
  kept: Set<string>;
  /** When the last of them got it. */
  keptAt?: string;
  /** Just before a delivery: `send`, or somebody's newer send has this runner now (`other`) or already gave it to them (`has`). */
  turn(athleteId: string): Promise<'send' | 'has' | 'other'>;
  done(o: PushOutcome): Promise<void>;
  /** The record as it stands after the last delivery; null when it can't be read or written. */
  close(outcomes: PushOutcome[]): Promise<WeekWatchResults | null>;
  /** Nothing was to be sent to this runner (a race keeps their day, or every day has passed or was run), so this send says nothing about them. */
  nothing?(athleteId: string): Promise<void>;
}

/** A line for everybody, before the first delivery. null: the record could not be kept. */
export async function openWeekSend(db: Db, p: {
  week: string; partial: boolean; by: string; today: string; runners: Array<{ id: string; name: string; content: string; off?: string[] }>;
}): Promise<WeekSend | null> {
  const run = randomUUID().slice(0, 8);
  const content = new Map(p.runners.map((r) => [r.id, r.content]));
  let kept = new Set<string>(), keptAt: string | undefined;
  /** What was known of the week before this send's lines took its place. */
  let earlier: Pick<WeekWatchResults, 'runners' | 'days' | 'off'> = { runners: {} };
  let before: WeekWatchResults | undefined;
  let rowWas: RowWas | null = null;
  let openedAt = '';
  const nowIso = () => new Date().toISOString();

  /** This send's answer about a runner. A newer send's line is left alone, unless the very same week is missing there (waiting, or refused while this one was on it) and this one delivered it. */
  const answer = (runners: Record<string, RunnerResult>, days: WeekWatchResults['days'], o: PushOutcome) => {
    const line = runners[o.athleteId];
    const ok = o.status === 'success';
    const of = content.get(o.athleteId);
    // Two sends to one runner in one request: a workout in either is a workout.
    const none = nothingNew(o) && !(line?.run === run && line.ok && !line.nothingNew);
    if (line && line.run !== run && !(ok && !line.ok && line.of === of)) return;
    // A day was sent to them alone since this send began, maybe a newer version of it, and this one wrote over it:
    // not known to be the day as it is now. (No `of` either: the next send may not skip them.)
    const since = days?.[o.athleteId];
    if (since && ok) for (const [d, x] of Object.entries(since)) since[d] = { ...x, ok: false, error: NOT_SENT_YET };
    runners[o.athleteId] = lineWithDays({
      name: o.athleteName || line?.name || '', ok, ...(ok || !o.error ? {} : { error: String(o.error).slice(0, 140) }), at: nowIso(), run, ...(of && !since ? { of } : {}), ...(none ? { nothingNew: true as const } : {}),
    }, since, NOT_SENT_YET);
  };
  const write = (outcomes: PushOutcome[]) => change(db, (store) => {
    const record = store[p.week] ?? { at: nowIso(), by: p.by, runners: {} };
    const runners = { ...record.runners };
    const days = structuredClone(record.days);
    for (const o of outcomes) answer(runners, days, o);
    return { ...store, [p.week]: { ...record, at: nowIso(), runners, ...(days ? { days } : {}) } };
  });
  const answered = new Set<PushOutcome>();
  // One write at a time from here: the deliveries that run together would only lose to each other.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(f: () => Promise<T>): Promise<T> => { const r = queue.then(f); queue = r.catch(() => undefined); return r; };

  try {
    await change(db, (store, row) => {
      const was = store[p.week];
      before = structuredClone(was);
      rowWas = row;
      earlier = structuredClone({ runners: was?.runners ?? {}, ...(was?.days ? { days: was.days } : {}), ...(was?.off ? { off: was.off } : {}) });
      const wasCut = !p.partial && !!was && Date.now() - Date.parse(was.at) < GOES_ON_FOR_MS && Object.values(was.runners).some((r) => r.waiting);
      kept = new Set(wasCut ? p.runners.filter((r) => was.runners[r.id]?.ok && was.runners[r.id].of === r.content).map((r) => r.id) : []);
      // Asked to send only to people who have it: that is a wish to send it again.
      if (kept.size === content.size) kept = new Set();
      keptAt = [...kept].map((id) => was!.runners[id].at).sort().at(-1);
      const next = withResults(store, p.week, [], { partial: p.partial, by: p.by, now: nowIso(), today: p.today });
      const { runners } = next[p.week];
      const days = withoutDays(next[p.week].days, p.runners.map((r) => r.id));
      if (days) next[p.week].days = days; else delete next[p.week].days;
      const off = offAfter(was, p.runners);
      if (off) next[p.week].off = off; else delete next[p.week].off;
      for (const r of p.runners) {
        runners[r.id] = kept.has(r.id) ? was.runners[r.id] : { name: r.name, ok: false, waiting: true, error: NOT_SENT_YET, at: nowIso(), run, of: r.content };
      }
      openedAt = next[p.week].at;
      return next;
    });
  } catch (e) {
    console.warn('[watch-send] no lines before the send', errorCode(e));
    return null;
  }

  return {
    kept, keptAt,
    async turn(id) {
      try {
        const { data, error } = await db.from('app_settings').select('value').eq('key', WATCH_RESULTS_KEY).maybeSingle();
        const line = error ? undefined : parse(data?.value)[p.week]?.runners[id];
        if (!line || line.run === run) return 'send';
        return line.ok && line.of === content.get(id) ? 'has' : 'other';
      } catch { return 'send'; }
    },
    async done(o) {
      await inTurn(() => write([o])).then(() => { answered.add(o); }, (e) => console.warn('[watch-send] a line was not kept', errorCode(e)));
    },
    async nothing(id) {
      await inTurn(() => change(db, (store) => {
        const record = store[p.week];
        // A newer send's line is left alone.
        if (!record || record.runners[id]?.run !== run) return store;
        const { [id]: _mine, ...runners } = record.runners;
        const line = earlier.runners[id];
        const day = earlier.days?.[id];
        const off = offAfter({ ...record, days: undefined }, [{ id, off: earlier.off?.[id] }]);
        const { off: _off, ...rest } = record;
        const back: WeekWatchResults = { ...rest, ...(off ? { off } : {}), runners: { ...runners, ...(line ? { [id]: line } : {}) }, ...(day ? { days: { ...record.days, [id]: day } } : {}) };
        // Nobody was sent anything: this was no send of the week, and its record is again of the send before it, with that one's time.
        if (record.at !== openedAt || Object.values(back.runners).some((r) => r.run === run)) return { ...store, [p.week]: back };
        const { [p.week]: _opened, ...others } = store;
        if (!before) return Object.keys(back.runners).length ? { ...store, [p.week]: back } : others;
        const { days: _wasDays, off: _wasOff, ...was } = before;
        const days = { ...before.days, ...back.days };
        // What was left out by the days sent alone is said there again, not here.
        const left = Object.fromEntries(Object.entries(off ?? {}).filter(([k]) => before?.off?.[k] || !before?.days?.[k]));
        return { ...store, [p.week]: { ...was, runners: { ...before.runners, ...back.runners }, ...(Object.keys(days).length ? { days } : {}), ...(Object.keys(left).length ? { off: left } : {}) } };
      }, rowWas)).catch((e) => console.warn('[watch-send] a line was not put back', errorCode(e)));
    },
    async close(outcomes) {
      // Only what is not in it yet: a later send may have answered about the others since.
      return inTurn(() => write(outcomes.filter((o) => !answered.has(o)))).then((s) => s[p.week], (e) => { console.warn('[watch-send] results not kept', errorCode(e)); return null; });
    },
  };
}

/** What a runner is sent of some days: per day, so that two sends of different days do not stop each other. */
export interface DaysFor { id: string; name: string; days: Record<string, string> }

const emptyRecord = (by: string): WeekWatchResults => ({ at: new Date().toISOString(), by, runners: {} });

/** The days' lines this send still owns answered (null: taken out), and each runner's own line after them. */
function answerDays(record: WeekWatchResults, outcomes: Array<{ athleteId: string; day: Omit<DayResult, 'run' | 'of' | 'at'> | null }>, run: string): WeekWatchResults {
  const runners = { ...record.runners };
  const days = structuredClone(record.days ?? {});
  for (const { athleteId, day } of outcomes) {
    const mine = days[athleteId];
    if (!mine) continue; // the whole week went to them since
    for (const [d, x] of Object.entries(mine)) {
      if (x.run !== run) continue;
      // Two sends of it to one runner in one request: a workout in either is a workout.
      const { nothingNew: none, ...said } = day ?? ({ ok: false } as Omit<DayResult, 'run' | 'of' | 'at'>);
      if (day) mine[d] = { ...said, ...(none && !(x.ok && !x.nothingNew) ? { nothingNew: none } : {}), at: new Date().toISOString(), run, ...(x.of ? { of: x.of } : {}) };
      else delete mine[d];
    }
    if (!Object.keys(mine).length) delete days[athleteId];
    if (runners[athleteId]) runners[athleteId] = lineWithDays(runners[athleteId], days[athleteId], NOT_SENT_YET);
  }
  const { days: _days, ...rest } = record;
  return { ...rest, runners, ...(Object.keys(days).length ? { days } : {}) };
}

const dayOf = (o: PushOutcome) => (o.status === 'success' ? { ok: true, ...(nothingNew(o) ? { nothingNew: true as const } : {}) } : { ok: false, ...(o.error ? { error: String(o.error).slice(0, 140) } : {}) });

/** The plan's status when the send began. */
export type PlanWas = 'pushed' | 'partial' | 'draft';

/** Every day of the send is on its way: whoever had the week waits for them. The lines of the whole week stay as they are. */
function openDays(was: WeekWatchResults, people: DaysFor[], run: string, plan: PlanWas): WeekWatchResults {
  const at = new Date().toISOString();
  const runners = { ...was.runners };
  const days = structuredClone(was.days ?? {});
  let off = was.off;
  const known = Object.keys(runners).length > 0;
  for (const r of people) {
    const given = Object.keys(r.days).filter((d) => /^[0-6]$/.test(d));
    off = offWithoutDays(off, r.id, given);
    for (const k of Object.keys(days[r.id] ?? {})) if (given.some((d) => k.startsWith(`day-${d}-`))) delete days[r.id][k];
    days[r.id] = { ...days[r.id], ...Object.fromEntries(Object.entries(r.days).map(([d, of]) => [d, { ok: false, error: NOT_SENT_YET, at, run, of }])) };
    const line = runners[r.id];
    if (!line) {
      // The others were sent the week and they were not. With nobody's line there was no such send, and nothing is said.
      if (known) runners[r.id] = { name: r.name, ok: false, error: NOT_SENT_YET, at };
      continue;
    }
    // Their watch no longer holds just what that send gave them: a later one may not skip them for having it.
    const { of, ...rest } = line;
    runners[r.id] = lineWithDays(line.ok || line.had ? rest : { ...rest, ...(of ? { of } : {}) }, days[r.id], NOT_SENT_YET);
  }
  // A week taken back since is not one that was pushed: some days of it do not make it so again.
  const { wasPushed, off: _off, ...rest } = was;
  return { ...rest, runners, days, ...(off ? { off } : {}), ...(plan === 'pushed' || (plan === 'partial' && wasPushed) ? { wasPushed: true as const } : {}) };
}

/**
 * Who has the week by the plan builder's own send (plan_push_status), which does not write here. Without it a
 * runner whose week failed there, or everybody who got it there, is unknown to this record. Empty when it can't be read.
 */
async function builderSends(db: Db, planId: string): Promise<Array<{ id: string; line: RunnerResult }>> {
  try {
    const { data: v, error } = await db.from('weekly_plan_versions').select('id').eq('plan_id', planId).eq('state', 'published')
      .is('athlete_id', null).order('published_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    if (!v) return [];
    const { data, error: rowsError } = await db.from('plan_push_status').select('athlete_id, state, error, updated_at').eq('version_id', v.id);
    if (rowsError) throw rowsError;
    const rows = ((data || []) as Array<{ athlete_id: string; state: string; error: string | null; updated_at: string }>).filter((r) => r.state !== 'skipped');
    if (!rows.length) return [];
    const { data: people } = await db.from('athletes').select('id, name').in('id', rows.map((r) => r.athlete_id));
    const names = new Map(((people || []) as Array<{ id: string; name: string }>).map((a) => [a.id, a.name]));
    return rows.map((r) => ({ id: r.athlete_id, line: {
      name: names.get(r.athlete_id) ?? '', ok: r.state === 'sent', ...(r.state === 'sent' ? {} : { error: (withoutSince(r.error) || NOT_SENT_YET).slice(0, 140) }), at: r.updated_at, ...(sentNoWorkout(r.state, r.error) ? { nothingNew: true as const } : {}),
    } }));
  } catch (e) {
    console.warn('[watch-send] the plan builder\'s send was not read', errorCode(e));
    return [];
  }
}

/** The later of the two sends of the whole week is the one that counts. A send of it under way keeps its lines. */
function withBuilder(was: WeekWatchResults, sends: Array<{ id: string; line: RunnerResult }>): WeekWatchResults {
  const runners = { ...was.runners };
  const newer = sends.filter(({ id, line }) => !runners[id] || (!runners[id].waiting && !(Date.parse(runners[id].at) >= Date.parse(line.at))));
  for (const { id, line } of newer) runners[id] = line;
  const days = withoutDays(was.days, newer.map((x) => x.id));
  // It leaves nothing out for anybody.
  const off = newer.length ? offAfter({ ...was, days: undefined }, newer.map((x) => ({ id: x.id }))) : was.off;
  const { days: _days, off: _off, ...rest } = was;
  return { ...rest, runners, ...(days ? { days } : {}), ...(off ? { off } : {}) };
}

/**
 * The same as `openWeekSend`, for a send of only some of the week's days. It says who got those days and
 * never that a runner has the week. Nobody is skipped for a send that was cut: the days go to whoever was asked for.
 */
export async function openDaysSend(db: Db, p: { week: string; planId: string; by: string; plan: PlanWas; runners: DaysFor[] }): Promise<WeekSend | null> {
  const run = randomUUID().slice(0, 8);
  const mine = new Map(p.runners.map((r) => [r.id, r.days]));
  const sends = await builderSends(db, p.planId);
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(f: () => Promise<T>): Promise<T> => { const r = queue.then(f); queue = r.catch(() => undefined); return r; };
  const write = (outcomes: Parameters<typeof answerDays>[1]) => inTurn(() => change(db, (store) => (
    { ...store, [p.week]: answerDays(store[p.week] ?? emptyRecord(p.by), outcomes, run) })));
  const answered = new Set<PushOutcome>();
  try {
    await change(db, (store) => ({ ...store, [p.week]: openDays(withBuilder(store[p.week] ?? emptyRecord(p.by), sends), p.runners, run, p.plan) }));
  } catch (e) {
    console.warn('[watch-send] no lines before the send', errorCode(e));
    return null;
  }
  return {
    kept: new Set(),
    async turn(id) {
      try {
        const { data, error } = await db.from('app_settings').select('value').eq('key', WATCH_RESULTS_KEY).maybeSingle();
        if (error) return 'send';
        const now = parse(data?.value)[p.week]?.days?.[id];
        const wanted = Object.entries(mine.get(id) ?? {});
        // Not there: the whole week was sent to them since. Another send's: somebody sent the same day again since.
        const theirs = wanted.filter(([d]) => now?.[d]?.run !== run);
        if (!theirs.length) return 'send';
        return theirs.length === wanted.length && theirs.every(([d, of]) => now?.[d]?.ok && now[d].of === of) ? 'has' : 'other';
      } catch { return 'send'; }
    },
    async done(o) {
      await write([{ athleteId: o.athleteId, day: dayOf(o) }]).then(() => { answered.add(o); }, (e) => console.warn('[watch-send] a line was not kept', errorCode(e)));
    },
    async nothing(id) {
      await write([{ athleteId: id, day: null }]).then(() => undefined, (e) => console.warn('[watch-send] a line was not kept', errorCode(e)));
    },
    async close(outcomes) {
      return write(outcomes.filter((o) => !answered.has(o)).map((o) => ({ athleteId: o.athleteId, day: dayOf(o) })))
        .then((s) => s[p.week], (e) => { console.warn('[watch-send] results not kept', errorCode(e)); return null; });
    },
  };
}

/** The same in one write after the send, when the lines could not be kept while it ran. */
export function daysAtTheEnd(store: WatchResultsStore, p: { week: string; by: string; plan: PlanWas; runners: DaysFor[] }, outcomes: PushOutcome[]): WatchResultsStore {
  const run = randomUUID().slice(0, 8);
  const open = openDays(store[p.week] ?? emptyRecord(p.by), p.runners, run, p.plan);
  return { ...store, [p.week]: answerDays(open, outcomes.map((o) => ({ athleteId: o.athleteId, day: dayOf(o) })), run) };
}
