'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { loadFeatures } from '@/lib/features/use-feature';
import { WIDE, tableFor } from '@/lib/web-admin/planner-door';

/**
 * Around the old planner. With `web_plan_table` and `web_admin` on for this person, a wide screen goes on to the week table.
 * Off, not read, or a narrow screen: the old page, as before, and it is drawn without waiting for the answer.
 */
export function PlannerDoor({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  useEffect(() => {
    let alive = true;
    void loadFeatures().then((f) => {
      if (!alive || f.web_plan_table !== true || f.web_admin !== true || !window.matchMedia(WIDE).matches) return;
      const to = tableFor(window.location.search);
      if (to) router.replace(to);
    });
    return () => { alive = false; };
  }, [router]);
  return children;
}
