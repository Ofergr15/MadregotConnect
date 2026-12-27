import { NextResponse } from 'next/server';
import { requireStaffCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';

/** The panel's feature key (lib/features/flags.ts), default off. */
export const WEB_ADMIN_FLAG = 'web_admin' as const;

/**
 * The desktop admin panel's door (מדרגות web, step 1): a JWT-verified staff caller
 * (`requireStaffCaller` — never `x-user-email`) AND the `web_admin` flag resolved for
 * that caller. Off answers 404, so the panel stays invisible until the owner turns it on.
 * Order matters: the staff check runs first, so a non-staff caller learns nothing about
 * the flag. This gate only opens the panel; every data call goes to its own existing
 * route, which keeps its own gate.
 */
export async function requireWebAdmin(request: Request): Promise<{ denied: Response | null; caller: VerifiedCaller }> {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { denied, caller };
  const on = await isFeatureEnabled(WEB_ADMIN_FLAG, caller.athleteId).catch(() => false);
  if (!on) return { denied: NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 }), caller };
  return { denied: null, caller };
}
