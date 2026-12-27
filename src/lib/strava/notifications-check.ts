import type { StravaNotifications } from '@/lib/status/collect';

/** What GET /api/admin/strava/webhook-subscribe found wrong with the subscription, if anything. */
export type StravaSubscriptionProblem = 'none' | 'no_subscription' | 'other_address' | 'setting_missing' | 'setting_mismatch';

/** The keys of serverErrors.stravaCheck.cases. */
export type StravaCheckCase = 'noSubscription' | 'otherAddress' | 'settingMissing' | 'settingMismatch' | 'silent' | 'ok' | 'nobody' | 'unknown' | 'failed';

const BROKEN: Record<Exclude<StravaSubscriptionProblem, 'none'>, StravaCheckCase> = {
  no_subscription: 'noSubscription', other_address: 'otherAddress', setting_missing: 'settingMissing', setting_mismatch: 'settingMismatch',
};

/** One case out of the two answers. An answer that isn't there is never read as "fine". */
export function stravaCheckCase(problem: StravaSubscriptionProblem | undefined, last: Pick<StravaNotifications, 'state' | 'events24h'> | undefined): StravaCheckCase {
  if (problem !== 'none') return (problem && BROKEN[problem]) || 'failed';
  // 'ok' with nothing arrived = no member is connected, so nothing was expected.
  if (last?.state === 'ok' && !last.events24h) return 'nobody';
  return last?.state ?? 'unknown';
}
