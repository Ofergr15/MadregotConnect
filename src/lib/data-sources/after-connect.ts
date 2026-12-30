import { after } from 'next/server';
import { runnerDay } from '@/lib/watch/local-day';
import { resendAfterConnect } from '@/lib/watch/after-connect';

/**
 * What a fresh Garmin connection does on the native routes, in parity with the web
 * exchange (lib/garmin/store-auth.ts → /api/athletes/connect's old inline step, and the
 * profile page's follow-up sync):
 *
 *  1. Re-send the workouts waiting for the watch — same helper, same 25 s ceiling, 0 on
 *     timeout or failure, null when what waits could not be read. Never fails the connect.
 *     Next week's go after the response (lib/watch/after-connect.ts).
 *  2. Start this athlete's activity sync, after the response (next/server `after`), so the
 *     connect answers at once. Best-effort: a throw is logged by kind and swallowed.
 *
 * Takes only the athlete id the caller resolved from the JWT, and the phone's own zone when it sent one
 * (lib/watch/local-day); never sees the credential.
 */
export async function afterGarminConnect(
  athleteId: string, timeZone?: unknown,
  /** The app made Garmin's calls itself (our address is limited): the resend goes after the response too, and may fail without the connect noticing. */
  { background = false }: { background?: boolean } = {},
): Promise<{ watchResent: number | null }> {
  let watchResent: number | null = null;
  if (background) {
    try {
      after(async () => {
        try { await resendAfterConnect(athleteId, runnerDay(timeZone)); } catch (e) { console.error('garmin native connect: resend failed', (e as { code?: string })?.code ?? (e as Error)?.name); }
      });
    } catch { /* outside a request: nothing to schedule */ }
  } else {
    watchResent = await resendAfterConnect(athleteId, runnerDay(timeZone));
  }
  try {
    after(async () => {
      try {
        const { runSyncRequest } = await import('@/app/api/garmin/sync-activities/route');
        await runSyncRequest(new Request('http://internal/garmin/sync', {
          method: 'POST',
          body: JSON.stringify({ athleteId }),
        }));
      } catch (e: any) {
        console.error('garmin native connect: sync failed', e?.code ?? e?.name);
      }
    });
  } catch (e: any) {
    console.error('garmin native connect: could not schedule sync', e?.name);
  }
  return { watchResent };
}

/**
 * Strava's counterpart: the native connect completes in the OAuth callback, so there is
 * no response body to carry a flag — the caller puts `syncStarted` on the redirect.
 * Fire-and-forget via `after`; only ever given the athlete id the signed link state named.
 */
export function afterStravaConnect(athleteId: string): { syncStarted: boolean } {
  try {
    after(async () => {
      try {
        const { runStravaSyncRequest } = await import('@/app/api/strava/sync-activities/route');
        await runStravaSyncRequest(new Request('http://internal/strava/sync', {
          method: 'POST',
          body: JSON.stringify({ athleteId }),
        }));
      } catch (e: any) {
        console.error('strava native connect: sync failed', e?.code ?? e?.name);
      }
    });
    return { syncStarted: true };
  } catch (e: any) {
    console.error('strava native connect: could not schedule sync', e?.name);
    return { syncStarted: false };
  }
}
