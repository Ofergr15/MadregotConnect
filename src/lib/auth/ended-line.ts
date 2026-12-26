import type { SupabaseClient } from '@supabase/supabase-js';
import { memberAt, switchedOn } from '@/lib/auth/sign-in-record';
import { withTimeout } from '@/lib/with-timeout';

/** One line for a removed person whose session ends (row 112). Nothing more is ever said here: no who, no when, no why. */
export const ENDED_LINE = {
  he: 'החברות שלך במועדון הסתיימה. אפשר לפנות למועדון.',
  en: 'Your membership has ended. Please contact the club.',
} as const;

const WAIT_MS = 1_000;

/**
 * `{ message }` to add to the answer that ends the session, or nothing (`removed_reason_line`, off by default, resolved for
 * that person). Only where the session itself was verified: never for an address somebody typed. Never throws, never slow.
 */
export async function endedLine(db: () => SupabaseClient, who: { athleteId: string } | { email: string | null | undefined }): Promise<{ message?: typeof ENDED_LINE }> {
  try {
    const client = db();
    const id = async () => ('athleteId' in who ? who.athleteId : who.email ? memberAt(client, who.email.toLowerCase().trim()) : null);
    const { on } = await withTimeout(switchedOn('removed_reason_line', client, id), WAIT_MS, 'ended line');
    return on ? { message: ENDED_LINE } : {};
  } catch { return {}; }
}
