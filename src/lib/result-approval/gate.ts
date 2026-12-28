import { apiError } from '@/lib/api-error';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { createServerClient } from '@/lib/supabase/server';
import { approvalMode } from './store';
import { errorCode } from '@/lib/errors/swallowed';

/** Role admin or the super user, off the verified session; then the switch: off = 404, not readable = 503. */
export async function approvalGate(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { out: denied };
  if (!isAdminCaller(caller)) return { out: apiError(403, 'Admin access required') };
  const db = createServerClient();
  const mode = await approvalMode(db);
  if (mode === 'off') return { out: apiError(404, 'Not found') };
  if (mode === 'unknown') return { out: apiError(503, 'Not available now') };
  return { out: null, db, me: caller.athleteId };
}

export const noStore = { headers: { 'Cache-Control': 'private, no-store' } };
/** The rows could not be read or written: 503, never an empty list. */
export function unavailable(what: string, err: unknown) {
  console.error(`${what} failed:`, errorCode(err));
  return apiError(503, 'Not available now');
}
