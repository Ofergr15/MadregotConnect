import type { WatchPushContext } from '@/lib/notifications/watch-push-copy';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { createServerClient } from '@/lib/supabase/server';
import type { WatchSender } from '@/lib/watch/plan-diff';
import type { PushResult, PushTargetAthlete, PushWeekInput } from '@/lib/garmin/push-week';

/**
 * Which watch a delivery goes to.
 *
 * `garmin` is the existing path: two writes to the athlete's Garmin Connect
 * account plus a read-back (lib/garmin/push-week.ts). `apple` has no cloud API at
 * all — Apple exposes WorkoutKit only on the device — so an Apple delivery is a
 * row the athlete's iPhone app pulls from `GET /api/device/pending-workouts` and
 * hands to `WorkoutScheduler`. See docs/apple-watch.md.
 */
export type WatchProvider = 'garmin' | 'apple';

export type Db = ReturnType<typeof createServerClient>;

/** The athlete row a delivery needs. A superset of the Garmin pusher's own shape. */
export interface WatchTargetAthlete extends PushTargetAthlete {
  max_hr_bpm?: number | null;
}

/** Everything a week delivery takes — identical to `pushWeekToAthlete`'s arguments. */
export interface DeliverWeekInput {
  supabase: Db;
  athlete: WatchTargetAthlete;
  plannedWorkouts: ParsedWorkout[];
  weekStartDate: string;
  planId: string | null;
  /** Whether alerts (pace/HR range) are allowed — the academy gate, unchanged. */
  paceTarget: boolean;
  /** The runner's own date, when their phone said its zone (./local-day). Not given = not known. */
  today?: string;
  notify?: boolean;
  /** Apple: a group send whose message is left unsaid (item 142). Kept on the rows, so "on your watch" is not said at the ack either. */
  unsaid?: boolean;
  /** The message is handed over and not sent (lib/garmin/push-week.ts). */
  hand?: PushWeekInput['hand'];
  cleanDayOnce?: boolean;
  /** What the "sent to your watch" push names (lib/notifications/watch-push-copy.ts). */
  pushCopy?: WatchPushContext;
  /** Rows left on the watch though their day is in this send (moved-sessions.ts). */
  leave?: ReadonlySet<string>;
  /** The caller asked who may be sent to, for these very days, before it took anything off (lib/garmin/push-week.ts): not asked again. */
  mayGo?: true;
  /** The caller already holds these days (send-lock.ts). */
  lockHeld?: boolean;
  /** A workout of no plan: what its rows are known by (lib/garmin/push-week.ts). For Apple, a pack send's (./pack-row). */
  deliveryKey?: string;
  /** Garmin: the earlier copy goes only once the new one is there (lib/garmin/push-week.ts). The iPhone's queue always works so. */
  keepUntilSent?: boolean;
  /** Who sends, for the line `watch_plan_diff_log` writes (lib/watch/plan-diff.ts). Changes nothing in the send. */
  from?: WatchSender;
}

/**
 * The Garmin result, plus one honest flag for a provider that cannot confirm at
 * push time. `queued: true` means "written for the phone to collect", never "on
 * the watch" — that only becomes true when the phone acks, which is what
 * flips the row to 'success' and what `/api/my-watch` reads.
 */
export interface DeliverWeekResult extends PushResult {
  provider: WatchProvider;
  queued?: boolean;
}

export interface WatchProviderAdapter {
  id: WatchProvider;
  /** A cheap, synchronous read off the athlete row (no I/O). */
  isConnected(athlete: WatchTargetAthlete, ctx?: { appleAthleteIds?: ReadonlySet<string> }): boolean;
  deliverWeek(input: DeliverWeekInput): Promise<DeliverWeekResult>;
}
