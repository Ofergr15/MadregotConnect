'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { loadFeatures } from '@/lib/features/use-feature';
import { WIDE, appBuilds, hasTable, oldPlannerClosed, tableFor } from '@/lib/web-admin/planner-door';
import { PlannerClosed } from './PlannerClosed';

/**
 * Around the old planner. With `web_plan_table` and `web_admin` on for this person, a wide screen goes on to the week table.
 * Off, not read, or a narrow screen: the old page, as before, and it is drawn without waiting for the answer.
 * With `web_old_planner_closed` too, `?old=1` goes on to the table as well, and a narrow screen gets a short page instead.
 */
export function PlannerDoor({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [shut, setShut] = useState<'app' | 'computer' | null>(null);
  useEffect(() => {
    let alive = true;
    void loadFeatures().then((f) => {
      if (!alive || !hasTable(f)) return;
      const closed = oldPlannerClosed(f);
      if (!window.matchMedia(WIDE).matches) { if (closed) setShut(appBuilds(f) ? 'app' : 'computer'); return; }
      const to = tableFor(window.location.search, new Date(), closed);
      if (to) router.replace(to);
    });
    return () => { alive = false; };
  }, [router]);
  return shut ? <PlannerClosed inApp={shut === 'app'} /> : children;
}
