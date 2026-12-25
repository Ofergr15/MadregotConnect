import { createHash, randomUUID } from 'node:crypto';
import type { createServerClient } from '@/lib/supabase/server';
import { WATCH_RESULTS_KEY, withResults, type PushOutcome, type RunnerResult, type WatchResultsStore, type WeekWatchResults } from './watch-results';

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

/** One change to the record, written only while it is still the one that was read; else made again on the newer one. */
async function change(db: Db, make: (store: WatchResultsStore) => WatchResultsStore): Promise<WatchResultsStore> {
  for (let i = 0; i < 8; i++) {
    const { data: row, error } = await db.from('app_settings').select('value, updated_at').eq('key', WATCH_RESULTS_KEY).maybeSingle();
    if (error) throw error;
    const next = make(parse(row?.value));
    const value = JSON.stringify(next);
    // Never the stamp that was read, even within one millisecond: it is what tells two writes apart.
    const updated_at = new Date(Math.max(Date.now(), (Date.parse(row?.updated_at ?? '') || 0) + 1)).toISOString();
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
  /** Just before a delivery: `send`, or somebody's newer send has this runner now (`other`) or already gave it to them (`has`). */
  turn(athleteId: string): Promise<'send' | 'has' | 'other'>;
  done(o: PushOutcome): Promise<void>;
  /** The record as it stands after the last delivery; null when it can't be read or written. */
  close(outcomes: PushOutcome[]): Promise<WeekWatchResults | null>;
}

/** A line for everybody, before the first delivery. null: the record could not be kept. */
export async function openWeekSend(db: Db, p: {
  week: string; partial: boolean; by: string; today: string; stay?: string[]; runners: Array<{ id: string; name: string; content: string }>;
}): Promise<WeekSend | null> {
  const run = randomUUID().slice(0, 8);
  const content = new Map(p.runners.map((r) => [r.id, r.content]));
  let kept = new Set<string>();
  const nowIso = () => new Date().toISOString();

  /** This send's answer about a runner. A newer send's line is left alone, unless the very same week is missing there (waiting, or refused while this one was on it) and this one delivered it. */
  const answer = (runners: Record<string, RunnerResult>, o: PushOutcome) => {
    const line = runners[o.athleteId];
    const ok = o.status === 'success';
    const of = content.get(o.athleteId);
    if (line && line.run !== run && !(ok && !line.ok && line.of === of)) return;
    runners[o.athleteId] = {
      name: o.athleteName || line?.name || '', ok, ...(ok || !o.error ? {} : { error: String(o.error).slice(0, 140) }), at: nowIso(), run, ...(of ? { of } : {}),
    };
  };
  const write = (outcomes: PushOutcome[]) => change(db, (store) => {
    const record = store[p.week] ?? { at: nowIso(), by: p.by, runners: {} };
    const runners = { ...record.runners };
    for (const o of outcomes) answer(runners, o);
    return { ...store, [p.week]: { ...record, at: nowIso(), runners } };
  });
  const answered = new Set<PushOutcome>();
  // One write at a time from here: the deliveries that run together would only lose to each other.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(f: () => Promise<T>): Promise<T> => { const r = queue.then(f); queue = r.catch(() => undefined); return r; };

  try {
    await change(db, (store) => {
      const was = store[p.week];
      const wasCut = !p.partial && !!was && Date.now() - Date.parse(was.at) < GOES_ON_FOR_MS && Object.values(was.runners).some((r) => r.waiting);
      kept = new Set(wasCut ? p.runners.filter((r) => was.runners[r.id]?.ok && was.runners[r.id].of === r.content).map((r) => r.id) : []);
      // Asked to send only to people who have it: that is a wish to send it again.
      if (kept.size === content.size) kept = new Set();
      const next = withResults(store, p.week, [], { partial: p.partial, by: p.by, now: nowIso(), today: p.today, stay: p.stay });
      const { runners } = next[p.week];
      for (const r of p.runners) {
        runners[r.id] = kept.has(r.id) ? was.runners[r.id] : { name: r.name, ok: false, waiting: true, error: NOT_SENT_YET, at: nowIso(), run, of: r.content };
      }
      return next;
    });
  } catch (e) {
    console.warn('[watch-send] no lines before the send', e);
    return null;
  }

  return {
    kept,
    async turn(id) {
      try {
        const { data, error } = await db.from('app_settings').select('value').eq('key', WATCH_RESULTS_KEY).maybeSingle();
        const line = error ? undefined : parse(data?.value)[p.week]?.runners[id];
        if (!line || line.run === run) return 'send';
        return line.ok && line.of === content.get(id) ? 'has' : 'other';
      } catch { return 'send'; }
    },
    async done(o) {
      await inTurn(() => write([o])).then(() => { answered.add(o); }, (e) => console.warn('[watch-send] a line was not kept', e));
    },
    async close(outcomes) {
      // Only what is not in it yet: a later send may have answered about the others since.
      return inTurn(() => write(outcomes.filter((o) => !answered.has(o)))).then((s) => s[p.week], (e) => { console.warn('[watch-send] results not kept', e); return null; });
    },
  };
}
