import type { createServerClient } from '@/lib/supabase/server';

const ACCEPTANCE = ['academy_approved', 'academy_accepted'];
/** Statuses of a mail that certainly didn't go. Anything else may have. */
const NOT_SENT = ['skipped', 'refused'];

/**
 * Where to tell an academy applicant whose own address is a Strava stand-in that they are in:
 * the address they left on the waiting screen, on a request that carries their account id. Null
 * when they left none, when an acceptance mail already went, or when either can't be read.
 */
export async function academyLeftAddress(db: ReturnType<typeof createServerClient>, athleteId: string): Promise<string | null> {
  const [left, log] = await Promise.all([
    db.from('signup_requests').select('notify_email').eq('athlete_id', athleteId).not('notify_email', 'is', null)
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('email_log').select('status').eq('athlete_id', athleteId).in('template', ACCEPTANCE),
  ]);
  if (left.error || log.error || !log.data) return null;
  if ((log.data as Array<{ status: string }>).some((m) => !NOT_SENT.includes(m.status))) return null;
  return (left.data as { notify_email?: string | null } | null)?.notify_email ?? null;
}
