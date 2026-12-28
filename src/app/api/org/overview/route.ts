import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireAcademyManager } from '@/lib/academy/pairing-server';
import { isFeatureEnabled } from '@/lib/features/server';
import { buildOrgOverview, ORG_OVERVIEW_FEATURE } from '@/lib/access/org-overview';

export const dynamic = 'force-dynamic';

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

/**
 * GET /api/org/overview: who coaches whom in the academy, and who leads each pack (lib/access/org-overview). Admins, the super
 * user and academy managers. Flag `native_mgmt_org_overview` (off → 404, asked after the role). Read only. A part that was not
 * read is null.
 */
export async function GET(request: Request) {
  const { denied, caller } = await requireAcademyManager(request);
  if (denied) return denied;
  try {
    const db = createServerClient();
    if (!(await isFeatureEnabled(ORG_OVERVIEW_FEATURE, caller.athleteId, db as never))) return answer({ error: 'off', code: 'not_found' }, 404);
    return answer(await buildOrgOverview(db, caller));
  } catch (err) {
    console.error('[org/overview] failed:', (err as { code?: string } | null)?.code ?? (err as Error)?.name);
    return answer({ error: 'Failed to load the overview', code: 'internal' }, 500);
  }
}
