import { after } from 'next/server';
import { sendNextWeekAfterReconnect, sendWaitingAfterReconnect, withinMs } from './reconnect';

/**
 * What every door that connects Garmin does with the workouts that waited: this week's within 25 s, counted in the
 * answer (0 on timeout or failure, null when what waits could not be read), then next week's once the answer went out,
 * so the screen that just connected waits for one week and not for two. Never throws.
 */
export async function resendAfterConnect(athleteId: string, today?: string): Promise<number | null> {
  const connectedAt = new Date();
  const thisWeek = sendWaitingAfterReconnect(athleteId, today);
  // One after the other: both go to the same Garmin account.
  const nextWeek = async () => {
    try {
      await thisWeek.catch(() => null);
      await sendNextWeekAfterReconnect(athleteId, today, connectedAt);
    } catch (e) {
      console.error('[watch/after-connect] next week did not go:', (e as { code?: string })?.code ?? (e as Error)?.name);
    }
  };
  const sent = await withinMs(thisWeek, 25000, 0);
  try { after(nextWeek); } catch { void nextWeek(); } // outside a request there is no "after the response"
  return sent;
}
