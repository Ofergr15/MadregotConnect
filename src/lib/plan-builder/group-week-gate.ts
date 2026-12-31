import { refuse } from '@/lib/academy/programme/route-gate';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { clubWeekDenied } from '@/lib/plans/write-gate';
import { createServerClient } from '@/lib/supabase/server';
import type { To } from './group-week';
import { staff } from './route-helpers';

export type Gate = { denied: Response } | { denied: null; db: ReturnType<typeof createServerClient>; me: string; caller: VerifiedCaller };

/** What api/plan-builder/group-week asks first. The switch comes first, as in one programme. A pack's week is the club's, so its write gate is the club's too. */
export async function gate(req: Request, to?: To | null): Promise<Gate> {
  const { denied, me, caller } = await staff(req);
  if (denied) return { denied };
  const db = createServerClient();
  if (!(await isFeatureEnabled('group_weeks', me, db).catch(() => false))) return { denied: refuse(404, 'feature_off') };
  const refused = to?.kind === 'pack' ? await clubWeekDenied(caller, null, db) : null;
  return refused ? { denied: refused } : { denied: null, db, me, caller };
}
