import type { createServerClient } from '@/lib/supabase/server';

/** How many times an hour a person may change the address they are told on. The first one counts. */
export const EMAIL_CHANGES_PER_HOUR = 5;

/** Said when the limit is reached. The web screen has the same words in its messages (`pendingEmail.tooMany`). */
export const TOO_MANY_CHANGES_HE = 'הכתובת הוחלפה כמה פעמים בשעה האחרונה. אפשר לנסות שוב בעוד שעה.';

/**
 * The person's address changes in the last hour, from the step the route records for each
 * (`notify_email_left` with `meta.changed`). Null when it could not be read: a caller that is
 * about to send mail treats that as "no", never as zero.
 */
export async function recentEmailChanges(db: ReturnType<typeof createServerClient>, athleteId: string): Promise<number | null> {
  try {
    const { count, error } = await db.from('onboarding_events')
      .select('id', { count: 'exact', head: true })
      .eq('athlete_id', athleteId).eq('step', 'notify_email_left').eq('meta->>changed', 'true')
      .gt('created_at', new Date(Date.now() - 3600_000).toISOString());
    return error || typeof count !== 'number' ? null : count;
  } catch {
    return null;
  }
}
