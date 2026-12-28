import { errorCode } from '@/lib/errors/swallowed';
import { randomUUID } from 'crypto';
import type { createServerClient } from '@/lib/supabase/server';
import { ledgerId } from '@/lib/feedback/pain-alert-ledger';

/**
 * "This scheduled message went out" — the cron tick's ledger, one `#ledger:<tag>` row of scheduled_notifications per message.
 *
 * The row is written BEFORE the send, and its id is made from the tag, so the primary key lets one run have it even when
 * two ticks work side by side. A row that was not written is no send: the next tick asks again.
 *
 * Twice or never: a run that is cut while it sends leaves the row, and nobody is sent the message again. Whoever it did not
 * reach yet does not get this one. The other way, the whole club would be sent it again every five minutes of the hour.
 * Such a row keeps its `body_en` (whose claim it was), and `reportUnfinished` says so once; a finished one has none.
 *
 * Rows from before this file have random ids, so `already` is asked first; it finds both.
 */

type Db = ReturnType<typeof createServerClient>;

export interface TickLedger {
  /** Did it go out? null = the ledger could not be read: do not send now, the next tick asks again. Send only on `=== false`. */
  already: (tag: string) => Promise<boolean | null>;
  /** Take it for this run. false = do not send: another run has it, or the row could not be written. */
  claimFired: (tag: string) => Promise<boolean>;
  /** The same, and why not: `taken` = another run has it; `failed` = the row could not be written, so the next run may try. */
  claim: (tag: string) => Promise<'mine' | 'taken' | 'failed'>;
  /** Give back what this run took and did not start to send. */
  releaseFired: (tag: string) => Promise<void>;
  /** Done, with this count: after a claim of this run, or for a message that is not needed today. */
  markFired: (tag: string, count: number) => Promise<void>;
  /**
   * Claim, send, mark. null = not sent by this run. A send that throws gives the claim back, so the next tick tries again —
   * unless it called `started` (right before the first message leaves): then some may have it, and it stays taken.
   */
  sendOnce: (tag: string, send: (started: () => void) => Promise<number>) => Promise<number | null>;
  /** The second half of `sendOnce`, for a caller that took the tag with `claim`: send, then mark with `count` of the answer. */
  sendClaimed: <T>(tag: string, send: (started: () => void) => Promise<T>, count: (answer: T) => number) => Promise<T>;
}

const TABLE = 'scheduled_notifications';

/** How a ledger's rows look. The tick's own is the default; the others keep the kind they always had. */
export interface LedgerRows {
  kind: string; title_he: string; audience_type: 'all' | 'athlete';
  /** Whom the row is about, for a ledger of one person. */
  audience_id?: string;
  /** The row's id, when other code writes the same row by another rule. Default: made of `tick:` and the tag. */
  idOf?: (tag: string) => string;
}
const TICK_ROWS: LedgerRows = { kind: 'training_before', title_he: 'reminder', audience_type: 'all' };
export const SYNC_CHECK_ROWS: LedgerRows = { kind: 'sync_stalled', title_he: 'sync check', audience_type: 'all' };
export const WORKOUT_WATCH_ROWS: LedgerRows = { kind: 'workout_detected', title_he: 'workout detected', audience_type: 'athlete' };
/** The kinds of the senders to one person that keep a ledger of their own: morning-reminder-server, feedback-notify, post-workout. */
const PERSONAL_KINDS = ['academy_morning_ledger', 'review_resolved', 'post_workout_prompt_ledger'];

/** Is this tag in the ledger; null = could not be read. */
export async function readTickLedger(db: Db, tag: string, kind = TICK_ROWS.kind): Promise<boolean | null> {
  try {
    const { count, error } = await db.from(TABLE)
      .select('id', { count: 'exact', head: true })
      .eq('kind', kind).eq('status', 'sent').eq('url', `#ledger:${tag}`);
    return error ? null : (count || 0) > 0;
  } catch { return null; }
}

export function tickLedger(db: Db, fail: (step: string, err: unknown) => void, rows: LedgerRows = TICK_ROWS): TickLedger {
  /** What this run holds: the mark that tells its own row from another run's. */
  const mine = new Map<string, string>();
  const idOf = rows.idOf ?? ((tag: string) => ledgerId(`tick:${tag}`));

  const insert = async (tag: string, count: number, body_en: string | null): Promise<{ code?: string; message?: string } | null> => {
    try {
      const { error } = await db.from(TABLE).insert({
        id: idOf(tag), kind: rows.kind,
        title_he: rows.title_he, body_he: tag, body_en,
        audience_type: rows.audience_type, ...(rows.audience_id ? { audience_id: rows.audience_id } : {}), schedule_type: 'now',
        status: 'sent', last_sent_at: new Date().toISOString(), sent_count: count,
        url: `#ledger:${tag}`,
      });
      return error;
    } catch (err) { return { message: String((err as Error)?.message ?? err) }; }
  };
  /** Only the row with this run's own mark. Tried twice: a row that stays would stop the message for good. */
  const remove = async (tag: string, token: string): Promise<boolean> => {
    for (let i = 0; i < 2; i++) {
      try {
        const { error } = await db.from(TABLE).delete().eq('id', idOf(tag)).eq('body_en', token);
        if (!error) return true;
      } catch { /* once more */ }
    }
    return false;
  };

  const ledger: TickLedger = {
    async already(tag) {
      const sent = await readTickLedger(db, tag, rows.kind);
      if (sent === null) fail(`ledger not read: ${tag}`, new Error('waits for the next run'));
      return sent;
    },
    claimFired: async (tag) => (await ledger.claim(tag)) === 'mine',
    async claim(tag) {
      const token = randomUUID();
      const error = await insert(tag, 0, token);
      if (!error) { mine.set(tag, token); return 'mine'; }
      if (error.code === '23505') return 'taken'; // another run has it
      fail(`ledger not written, nothing sent: ${tag}`, error);
      // A write that timed out may still have been saved. Left there, it would stop the message for good.
      if (!(await remove(tag, token))) fail(`ledger not cleaned up: ${tag}`, new Error('if the row was saved after all, it was not sent and will not be'));
      return 'failed';
    },
    async releaseFired(tag) {
      const token = mine.get(tag);
      if (!token) return;
      mine.delete(tag);
      if (!(await remove(tag, token))) fail(`ledger not given back: ${tag}`, new Error('it was not sent, and will not be'));
    },
    async markFired(tag, count) {
      const token = mine.get(tag);
      if (!token) {
        const error = await insert(tag, count, null);
        if (error && error.code !== '23505') console.error('[cron] ledger not written:', tag, errorCode(error));
        return;
      }
      mine.delete(tag);
      for (let i = 0; i < 2; i++) { // the claim already stops a second send; this is the count, and that it finished
        try {
          const { error } = await db.from(TABLE).update({ sent_count: count, body_en: null }).eq('id', idOf(tag)).eq('body_en', token);
          if (!error) return;
        } catch { /* once more */ }
      }
    },
    async sendOnce(tag, send) {
      return (await ledger.claimFired(tag)) ? ledger.sendClaimed(tag, send, (count) => count) : null;
    },
    async sendClaimed(tag, send, count) {
      let started = false;
      return Promise.resolve().then(() => send(() => { started = true; })).then(
        (answer) => ledger.markFired(tag, count(answer)).then(() => answer),
        async (err) => { if (!started) await ledger.releaseFired(tag); throw err; },
      );
    },
  };
  return ledger;
}

/** Longer than a run may take (maxDuration 60 s): past it, whoever claimed the row is gone. */
export const UNFINISHED_AFTER_MS = 2 * 60_000;
const UNFINISHED_LOOK_BACK_MS = 7 * 86_400_000;

/**
 * Say which messages were claimed and never finished: the run was cut, and possibly nobody got them. Report only, never a
 * second send. Asked for all of them at once, not tag by tag: a run cut in the last minutes of a message's hour is
 * followed by none that asks about that message.
 *
 * Once per row: its mark is moved (body_en to title_en) on the condition that it is still there, and only the run whose
 * update found it speaks. A row with no mark, finished or from before the marks, is never here. A failed read or update
 * says nothing now; the next tick asks again.
 */
export async function reportUnfinished(db: Db, now: Date, fail: (step: string, err: unknown) => void): Promise<void> {
  try {
    const { data } = await db.from(TABLE).select('id, url, body_en')
      .in('kind', [TICK_ROWS.kind, SYNC_CHECK_ROWS.kind, WORKOUT_WATCH_ROWS.kind, ...PERSONAL_KINDS]).eq('status', 'sent')
      .like('url', '#ledger:%').not('body_en', 'is', null)
      .lt('last_sent_at', new Date(now.getTime() - UNFINISHED_AFTER_MS).toISOString())
      .gte('last_sent_at', new Date(now.getTime() - UNFINISHED_LOOK_BACK_MS).toISOString())
      .limit(50);
    for (const row of (data || []) as Array<{ id: string; url: string | null; body_en: string | null }>) {
      if (!row.body_en || !row.url?.startsWith('#ledger:')) continue;
      const { data: taken } = await db.from(TABLE).update({ body_en: null, title_en: `unfinished ${row.body_en}` })
        .eq('id', row.id).eq('body_en', row.body_en).select('id');
      if (taken?.length) fail(`claimed and never finished: ${row.url.slice('#ledger:'.length)}`, new Error('the run was cut: possibly nobody got it, and it is not sent again'));
    }
  } catch { /* the next tick asks again */ }
}
