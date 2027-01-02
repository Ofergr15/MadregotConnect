'use client';

import { useSyncExternalStore } from 'react';
import { useFeatures } from '@/lib/features/use-feature';
import { WIDE, appBuilds, oldPlannerClosed } from '@/lib/web-admin/planner-door';

const listen = (go: () => void) => { const m = window.matchMedia(WIDE); m.addEventListener?.('change', go); return () => m.removeEventListener?.('change', go); };

/** Is the week table this person's only planner, is there room for it here, and do they build the week in the app. */
export function useOnePlanner(): { on: boolean; wide: boolean; inApp: boolean } {
  const f = useFeatures();
  const wide = useSyncExternalStore(listen, () => window.matchMedia(WIDE).matches, () => false);
  return { on: oldPlannerClosed(f), wide, inApp: appBuilds(f) };
}
