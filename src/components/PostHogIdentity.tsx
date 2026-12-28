'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
// auth-js rather than supabase-js: type-only either way, but the browser client
// is auth-only now (see src/lib/supabase/client.ts) and this is the package the
// session it hands us actually comes from.
import type { User } from '@supabase/auth-js';
import { withPostHog, withLoadedPostHog } from '@/lib/analytics/posthog';
import { analyticsIdentity, type LocalIdentity } from '@/lib/analytics/identity';
import { loadFeatures } from '@/lib/features/use-feature';
import { getSupabase } from '@/lib/supabase/client';

function localIdentity(): LocalIdentity {
  const athleteId = localStorage.getItem('athlete_id');
  const athleteName = localStorage.getItem('athlete_name');
  const athleteEmail = localStorage.getItem('athlete_email');
  const coachEmail = localStorage.getItem('coach_email');

  return {
    athleteId,
    name: athleteName,
    email: athleteEmail || coachEmail,
    accountType: coachEmail ? 'staff' : athleteId ? 'athlete' : null,
  };
}

/** The sign-in screen and the hop after it: the switches are asked for on the page that comes next. */
const passingThrough = (path: string | null) => path === '/' || !!path?.startsWith('/auth/');

/** Attach replays to the signed-in person instead of an anonymous browser. */
export function PostHogIdentity() {
  const pathname = usePathname();
  const identifiedId = useRef<string | null>(null);
  /** `analytics_id_only`. null until the answer carried it: then no name and no email are sent (lib/analytics/identity). */
  const idOnly = useRef<boolean | null>(null);

  useEffect(() => {
    if (!process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN) return;

    let active = true;
    const supabase = getSupabase();

    const identify = (user: User | null) => {
      if (!active) return;

      // Asked only with a session: a signed-out browser has no switches.
      if (user && !passingThrough(pathname) && idOnly.current === null) {
        void loadFeatures().then(f => {
          if (typeof f.analytics_id_only !== 'boolean') return;
          idOnly.current = f.analytics_id_only;
          if (!idOnly.current && identifiedId.current === user.id) identify(user);
        });
      }

      const who = analyticsIdentity(user, localIdentity(), idOnly.current);
      if (!who) {
        if (identifiedId.current) {
          withLoadedPostHog(posthog => posthog.reset());
          identifiedId.current = null;
        }
        return;
      }

      withPostHog(posthog => posthog.identify(who.distinctId, who.properties));
      identifiedId.current = who.distinctId;
    };

    supabase.auth.getSession().then(({ data }) => identify(data.session?.user ?? null));

    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        withLoadedPostHog(posthog => posthog.reset());
        identifiedId.current = null;
        return;
      }
      identify(session?.user ?? null);
    });

    return () => {
      active = false;
      authListener.subscription.unsubscribe();
    };
  }, [pathname]);

  return null;
}
