import { after } from 'next/server';
import { resolveClubScope } from '@/lib/features/flags';
import { enablementRows } from '@/lib/features/server';
import { withTimeout } from '@/lib/with-timeout';

/**
 * Sign-in with a typed address (`signin_neutral_answer`, off by default): one answer for an address the club has and for one it does
 * not have, with the same status, the same fields and about the same time. Only the club-wide row counts: a switch that was asked
 * for the member found would itself be a difference. Not read, or no answer in time: off, so a sign-in never waits for it.
 */
const SWITCH_WAIT_MS = 300;
export async function neutralAnswerOn(db: Parameters<typeof enablementRows>[1]): Promise<boolean> {
  try {
    const rows = await withTimeout(enablementRows('signin_neutral_answer', db), SWITCH_WAIT_MS, 'neutral answer');
    return rows ? resolveClubScope('signin_neutral_answer', rows) : false;
  } catch { return false; }
}

/** A code that was not right is answered no sooner than this: with an address the club has there is more to read. */
export const NO_SOONER_MS = 600;
export const noSoonerThan = (startedAt: number, ms = NO_SOONER_MS): Promise<void> =>
  new Promise((done) => { setTimeout(done, Math.max(0, startedAt + ms - Date.now())); });

/** After the answer has gone out. Outside a request (a test, a script) it runs at once. Never throws. */
export async function afterAnswer(work: () => Promise<unknown>): Promise<void> {
  const quietly = async () => {
    try { await work(); } catch (err) { console.error('[email-code] after the answer:', (err as { code?: string } | null)?.code ?? 'failed'); }
  };
  try { after(quietly); } catch { await quietly(); }
}
