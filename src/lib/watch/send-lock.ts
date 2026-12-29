import { randomUUID } from 'node:crypto';
import type { LockDb } from '@/lib/cron/lock';

/**
 * One send at a time per runner and day, over every door that writes to a watch: the coach's
 * send, "send again", a trainee's day plan, a pack move, a day session, the runner's own button.
 *
 * Two sends of the same day at once each delete "the earlier copy" they read before the other
 * wrote its own, and the watch ends with the session twice, or with the older version. The
 * second is refused (`send-running`) and nothing of it is written: the sender tries again.
 *
 * Held in the lease table the crons use (migration 355, lib/cron/lock.ts), so it holds between
 * server instances and needs no migration of its own. A send that died frees itself when the
 * lease ends. Where that table does not answer, the send goes ahead as before, guarded only
 * inside this process: a week that does not go out is worse than one that goes out twice.
 */

/** Not a day: one change of a runner's easy week, or of a week written for them by hand, at a time. */
export const EASY_TURN = 'easy-week';

/** Longer than any route that sends (maxDuration 300), so a live send never loses its lock. */
export const SEND_LOCK_TTL_SEC = 6 * 60;

export { SEND_RUNNING, SEND_RUNNING_ERROR, SEND_RUNNING_MESSAGE } from './send-words';

/** name → when it stops counting. This process only. */
const here = new Map<string, number>();
/** For tests: a run that "died" in one test is still in this process in the next. */
export const forgetHeldHere = () => here.clear();
const nameOf = (athleteId: string, date: string) => `watch-send:${athleteId}:${date}`;

export type SendLockOutcome<T> = { busy: false; value: T } | { busy: true };

/** Runs `job` holding every one of these days, or, when any of them is being sent now, not at all. `waitMs`: ask again for that long first.
 *  `must`: for work that deletes: where the lease table does not answer it is not run at all, and counts as busy. */
export async function withSendLock<T>(
  db: unknown, athleteId: string, dates: string[], job: () => Promise<T>, opts: { waitMs?: number; stepMs?: number; must?: boolean } = {},
): Promise<SendLockOutcome<T>> {
  const deadline = Date.now() + (opts.waitMs ?? 0);
  for (;;) {
    const out = await once(db, athleteId, dates, job, opts.must);
    if (!out.busy || Date.now() >= deadline) return out;
    await new Promise((r) => setTimeout(r, opts.stepMs ?? 2000));
  }
}

async function once<T>(db: unknown, athleteId: string, dates: string[], job: () => Promise<T>, must = false): Promise<SendLockOutcome<T>> {
  const names = [...new Set(dates)].sort().map((d) => nameOf(athleteId, d));
  const now = Date.now();
  if (names.some((n) => (here.get(n) ?? 0) > now)) return { busy: true };
  const until = now + SEND_LOCK_TTL_SEC * 1000;
  for (const n of names) here.set(n, until);

  const holder = randomUUID();
  const held: string[] = [];
  const free = async () => {
    // Only what is still ours: after the lease another send may have taken the name.
    for (const n of names) if (here.get(n) === until) here.delete(n);
    await Promise.all(held.map(async (n) => {
      try {
        const { error } = await (db as LockDb).rpc('cron_lock_release', { p_name: n, p_holder: holder });
        if (error) console.error('[watch/send-lock] release failed, the lease will end by itself:', error.code ?? '');
      } catch (err) {
        console.error('[watch/send-lock] release failed, the lease will end by itself:', (err as Error)?.name);
      }
    }));
  };
  try {
    // One by one and in date order: two sends over the same days meet on the first of them,
    // so one always wins, rather than each holding half and both giving up.
    for (const n of names) {
      let answer: { data: unknown; error: { code?: string } | null };
      try {
        answer = await (db as LockDb).rpc('cron_lock_acquire', { p_name: n, p_holder: holder, p_ttl_seconds: SEND_LOCK_TTL_SEC });
      } catch (err) {
        answer = { data: null, error: { code: (err as Error)?.name } };
      }
      if (answer?.data === false) return { busy: true };
      if (answer?.data !== true) {
        if (must) return { busy: true };
        console.error('[watch/send-lock] no lease, sending without one:', answer?.error?.code ?? '');
        break;
      }
      held.push(n);
    }
    return { busy: false, value: await job() };
  } finally {
    await free();
  }
}
