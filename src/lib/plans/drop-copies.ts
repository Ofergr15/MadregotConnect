import { revalidateWeeklyPlans } from '@/lib/plans/cache';
import { errorCode } from '@/lib/errors/swallowed';

/**
 * `revalidateWeeklyPlans` after a write that already stands and has more to do (a send, a move, an easy week). When it fails, what is read may be
 * up to 300 s old, and the write is still a success. One tag for all the plans (cache.ts): there is none for one person or one week.
 */
export function dropPlanCopies(): void {
  try { revalidateWeeklyPlans(); } catch (e) { console.warn('[plans] the saved copies were not dropped:', errorCode(e)); }
}
