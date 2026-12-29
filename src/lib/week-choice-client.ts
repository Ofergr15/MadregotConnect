'use client';

import { useEffect, useState } from 'react';
import { loadFeatures } from '@/lib/features/use-feature';

/** The answer once it is in, so the next screen asks for its km once and not twice. */
let known: boolean | null = null;

/** The switches have no time limit of their own, and a screen with no answer shows nothing. After this it takes the Monday week. */
export const WEEK_ANSWER_MS = 5_000;

/** Test hook: forget the answer. */
export function resetWeekPlan(): void { known = null; }

/**
 * Does the website count km Sunday to Saturday? The app's own switch (`native_week_sun_sat`), so both say one number.
 * null = not known yet: wait, and never draw a Monday number that changes a moment later. A failed read is false,
 * and so is one that takes longer than WEEK_ANSWER_MS: this screen then keeps the Monday week, also when the answer comes later.
 */
export function useWeekPlan(): boolean | null {
  const [plan, setPlan] = useState<boolean | null>(known);
  useEffect(() => {
    let open = true;
    const late = known === null ? setTimeout(() => { open = false; setPlan(false); }, WEEK_ANSWER_MS) : undefined;
    void loadFeatures().then((f) => {
      const on = f.native_week_sun_sat === true;
      // {} is a read that failed: false for this screen, and the next one asks again.
      if (Object.keys(f).length) known = on;
      clearTimeout(late);
      if (open) setPlan(on);
    });
    return () => { open = false; clearTimeout(late); };
  }, []);
  return plan;
}

/** The address of a km route for that week (lib/week-choice.ts). null = nothing to ask yet. */
export function weekPlanUrl(url: string | null, plan: boolean | null): string | null {
  if (url === null || plan === null) return null;
  return plan ? `${url}${url.includes('?') ? '&' : '?'}week=plan` : url;
}
