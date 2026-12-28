import { recordOnbEvent } from '@/lib/onboarding/events';
import type { ConnectFailureCode } from '@/lib/data-sources/connect-failure';
import { garminBrakeRemaining } from './auth-guard';

/**
 * One row of `onboarding_events` per try to connect Garmin, so a day can be counted (supabase/ops/garmin-connect-tries.sql).
 * A failure keeps the reason code, the door, and whether Garmin was asked at all: never an address, a ticket or what Garmin
 * answered. The staff's screens leave these rows out (lib/onboarding/shown-steps). Never throws: the connect goes on.
 */
export type TryDoor = 'app' | 'website';
/** The consumer key's file, which is not on Garmin's host, was not read; `_limited` = its host answered 429. Garmin was not asked. */
export type KeyFileCode = 'key_file' | 'key_file_limited';
export const keyFileCode = (status: number | undefined): KeyFileCode => (status === 429 ? 'key_file_limited' : 'key_file');
/** Why a try failed. `askedGarmin: false` = it never reached Garmin: our own brake, or the key's file. */
export interface TryFailure { code: ConnectFailureCode | KeyFileCode; askedGarmin: boolean }
/** A try that ended on a limit, whoever set it: a 429 to the member. */
export const isLimit = (why: TryFailure | undefined): boolean => why?.code === 'rate_limited' || why?.code === 'key_file_limited';

export async function noteGarminTryFailed(athleteId: string, via: TryDoor, { code, askedGarmin }: TryFailure): Promise<void> {
  try {
    await recordOnbEvent({ step: 'garmin_connect_failed', athleteId, meta: { code, via, askedGarmin } });
  } catch { /* counting must never break a connect */ }
}

/** The website's connects write theirs in lib/garmin/store-auth. */
export async function noteGarminConnectedInApp(athleteId: string): Promise<void> {
  try {
    await recordOnbEvent({ step: 'garmin_connected', athleteId, meta: { via: 'app' } });
  } catch { /* as above */ }
}

/** Seconds left on our brake as an answer says them: 1 to 60. */
export const brakeSeconds = (ms: number): number => Math.min(60, Math.max(1, Math.ceil(ms / 1000)));

/** What a refused try adds to a password route's answer. Only for a limit: Garmin's own, or our brake with the seconds left. */
export function tryAnswer(why: TryFailure | undefined): { code?: 'garmin_busy'; askedGarmin?: boolean; retryAfterSec?: number } {
  if (!why || !isLimit(why)) return {};
  return { code: 'garmin_busy', askedGarmin: why.askedGarmin, ...(why.askedGarmin ? {} : { retryAfterSec: brakeSeconds(garminBrakeRemaining()) }) };
}
