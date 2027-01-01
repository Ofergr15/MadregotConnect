import { createServerClient } from '@/lib/supabase/server';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { withTimeout } from '@/lib/with-timeout';

export interface SignupSwitches { on: boolean; u21: boolean }
/** Not read: the one form with its four tracks. A slow database must never bring the old form back; a closed U21 is refused by its own send. */
const UNREAD: SignupSwitches = { on: true, u21: true };

/** The page waits for this read, so it is short, and the last answer stands for half a minute and through a database that is slow. */
const FRESH_MS = 30_000;
const WAIT_MS = 1_500;
let last: { at: number; is: SignupSwitches } | null = null;
export const forgetSignupSwitches = () => { last = null; };

/** The club-wide switches of the website's sign-up. Never read = the one form. */
export async function signupFlowSwitches(now = Date.now()): Promise<SignupSwitches> {
  if (last && now - last.at < FRESH_MS) return last.is;
  try {
    const { rows, failed } = await withTimeout(readClubEnablementRows(['web_signup_v3', 'u21_contact_only'], createServerClient()), WAIT_MS, 'signup switches');
    if (failed) return last?.is ?? UNREAD;
    last = { at: now, is: rows ? { on: resolveClubScope('web_signup_v3', rows), u21: resolveClubScope('u21_contact_only', rows) } : UNREAD };
    return last.is;
  } catch { return last?.is ?? UNREAD; }
}
