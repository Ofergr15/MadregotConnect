import type { User } from '@supabase/auth-js';

export interface LocalIdentity {
  athleteId: string | null;
  name: string | null;
  email: string | null;
  accountType: 'staff' | 'athlete' | null;
}

export interface AnalyticsIdentity { distinctId: string; properties: Record<string, string> }

/**
 * Who the browser says it is to PostHog. null = nobody.
 *
 * `idOnly` is the switch `analytics_id_only`: true = no name and no email, in the properties or in the id. null = not known (still
 * loading, not read, or no session to ask with) and counts as true: then less is sent, never more. false = as before the switch.
 * `athlete_id` always stays: the admin tile "opened the app" counts by it (lib/analytics/posthog-server).
 */
export function analyticsIdentity(user: Pick<User, 'id' | 'email' | 'user_metadata'> | null, local: LocalIdentity, idOnly: boolean | null): AnalyticsIdentity | null {
  const named = idOnly === false;
  const distinctId = user?.id || local.athleteId
    || (named && local.email ? `staff:${local.email.toLowerCase()}` : null);
  if (!distinctId) return null;

  const name = named ? local.name || user?.user_metadata?.full_name : null;
  const email = named ? local.email || user?.email : null;
  return {
    distinctId,
    properties: {
      ...(name ? { name } : {}),
      ...(email ? { email } : {}),
      ...(local.athleteId ? { athlete_id: local.athleteId } : {}),
      ...(local.accountType ? { account_type: local.accountType } : {}),
    },
  };
}
