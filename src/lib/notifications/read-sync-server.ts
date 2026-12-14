import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { isFeatureEnabled } from '@/lib/features/server';
import { NOTIF_READ_SYNC_FEATURE } from '@/lib/notifications/read-sync';

/**
 * The gate for GET /api/notifications/read-state and POST /api/notifications/mark-all-read (F3, notif_read_sync).
 * The caller's OWN state only: identity from the verified session, never a body or query id. No session 401;
 * no athlete row 403 `no_athlete`; a write while viewing-as 403 `view_as` (their read state is not ours to
 * move — same rule as /seen); flag off for the caller 404 `feature_off`.
 */
type Db = ReturnType<typeof createServerClient>;

export const readSyncErr = (status: number, code: string) => NextResponse.json({ error: code, code }, { status });

export async function readSyncGate(request: Request, write: boolean): Promise<{ denied: Response } | { denied: null; athleteId: string; db: Db }> {
  const auth = await requireSession(request);
  if (!auth.ok) return { denied: authError(auth) };
  const athleteId = auth.user.athleteId;
  if (!athleteId) return { denied: readSyncErr(403, 'no_athlete') };
  if (write && auth.user.viewingAsBy) return { denied: readSyncErr(403, 'view_as') };
  const db = createServerClient();
  if (!(await isFeatureEnabled(NOTIF_READ_SYNC_FEATURE, athleteId, db))) return { denied: readSyncErr(404, 'feature_off') };
  return { denied: null, athleteId, db };
}
