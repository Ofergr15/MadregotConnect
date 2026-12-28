import { NextResponse } from 'next/server';
import { authError, requireSession } from '@/lib/auth-session';

/**
 * Who may see and answer the waiting group sends (item 142): the owner's own account, signed in as itself. Not another admin, not an
 * approver, and not the owner while viewing as somebody else (auth-session turns `isSuperUser` off then).
 */
export async function ownerOnly(request: Request): Promise<{ denied: Response } | { denied: null; by: string; byId: string | null }> {
  const auth = await requireSession(request);
  if (!auth.ok) return { denied: authError(auth) };
  if (!auth.user.isSuperUser) return { denied: NextResponse.json({ error: 'Forbidden', code: 'forbidden' }, { status: 403 }) };
  return { denied: null, by: auth.user.name || auth.user.email, byId: auth.user.athleteId };
}
