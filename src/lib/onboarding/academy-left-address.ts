import { certainlyNotSent } from '@/lib/email/not-sent';
import type { createServerClient } from '@/lib/supabase/server';

const ACCEPTANCE = ['academy_approved', 'academy_accepted'];

/** `to` is null for one of: told before, left no address, or it could not be read. */
export type LeftAddress = { to: string; why: null } | { to: null; why: 'told' | 'none' | 'unread' };

/**
 * Where to tell an academy applicant whose own address is a Strava stand-in that they are in:
 * the address they left on the waiting screen, on a request that carries their account id. No address
 * when they left none, when an acceptance mail already went or may have, or when either can't be read; `why` says which.
 */
export async function academyLeftAddress(db: ReturnType<typeof createServerClient>, athleteId: string): Promise<LeftAddress> {
  const [left, log] = await Promise.all([
    db.from('signup_requests').select('notify_email').eq('athlete_id', athleteId).not('notify_email', 'is', null)
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('email_log').select('status, error_code').eq('athlete_id', athleteId).in('template', ACCEPTANCE),
  ]);
  if (!log.error && (log.data as Array<{ status: string; error_code: string | null }> | null)?.some((m) => !certainlyNotSent(m))) return { to: null, why: 'told' };
  if (left.error || log.error || !log.data) return { to: null, why: 'unread' };
  const to = (left.data as { notify_email?: string | null } | null)?.notify_email;
  return to ? { to, why: null } : { to: null, why: 'none' };
}
