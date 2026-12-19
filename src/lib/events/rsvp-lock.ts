import type { SupabaseClient } from '@supabase/supabase-js';
import { withCronLock, type LockDb } from '@/lib/cron/lock';

/**
 * One RSVP decision per event at a time (Q-178, race sweep).
 *
 * POST /register counts who is coming and then writes — two members tapping "I'm coming"
 * for the LAST spot in the same instant both counted "one free", both wrote `registered`,
 * and the event went over capacity. A cancel's waitlist rebalance racing a register did
 * the same. There is no unique constraint that can say "at most `capacity` rows", so the
 * count-then-write runs under the existing lease lock (migration 355, `cron_lock_acquire`
 * — a generic named lease despite the name), keyed per event.
 *
 * A second caller waits its turn (polling the lease) instead of being turned away; only a
 * lease still held after `waitMs` answers busy. FAILS OPEN like every user of that lock:
 * if the rpc is missing (355 not applied) or errors, the job runs unlocked — exactly the
 * behaviour before this existed.
 */
export const RSVP_LOCK_TTL_SECONDS = 15;

export type RsvpLockOutcome<T> = { ok: true; value: T } | { ok: false; reason: 'busy' };

export async function withEventRsvpLock<T>(
  db: SupabaseClient | LockDb,
  eventId: string,
  job: () => Promise<T>,
  opts: { waitMs?: number; stepMs?: number } = {},
): Promise<RsvpLockOutcome<T>> {
  const waitMs = opts.waitMs ?? 5000;
  const stepMs = opts.stepMs ?? 100;
  const deadline = Date.now() + waitMs;
  for (;;) {
    const out = await withCronLock(`event-rsvp:${eventId}`, RSVP_LOCK_TTL_SECONDS, job, { db: db as unknown as LockDb });
    if (out.ran) return { ok: true, value: out.value };
    if (Date.now() >= deadline) return { ok: false, reason: 'busy' };
    await new Promise((r) => setTimeout(r, stepMs));
  }
}
