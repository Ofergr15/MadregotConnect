import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { enablementRows, isFeatureEnabled } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { internalErrorBody } from '@/lib/api-error';
import { LEADER_STATUS_FEATURE } from '@/lib/packs/leader-status';
import { assignLeader, err, listLeaders } from '@/lib/packs/leader-assign';

export const dynamic = 'force-dynamic';

type Db = ReturnType<typeof createServerClient>;
type StaffCaller = { athleteId: string | null };

async function flagOn(db: Db, caller: StaffCaller): Promise<boolean> {
  return caller.athleteId
    ? isFeatureEnabled(LEADER_STATUS_FEATURE, caller.athleteId, db)
    : resolveClubScope(LEADER_STATUS_FEATURE, (await enablementRows(LEADER_STATUS_FEATURE, db)) ?? []);
}

/**
 * GET /api/packs/:id/leaders → { pack, leaders: [{ athleteId, name, inPack }] }
 *
 * The same staff gate and flag as the POST below, and the same body it answers after a write, so the
 * staff screen can show who leads a pack before changing it. A read, so view-as may call it.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  try {
    const { id } = await params;
    const db = createServerClient();
    if (!(await flagOn(db, caller))) return err(404, 'feature_off', 'not found');
    return await listLeaders(db, id);
  } catch (error) {
    console.error('GET /api/packs/[id]/leaders error:', error);
    return NextResponse.json(internalErrorBody('Failed to read the pack leaders'), { status: 500 });
  }
}

/**
 * POST /api/packs/:id/leaders { athleteId, leader: true | false } → { pack, leaders: [{ athleteId, name, inPack }] }
 *
 * Staff only (`requireStaffCaller`): add or remove one pack leader in `pack_leaders` — the staff path of
 * native r-pack-leader-empty. A leader reads their pack's roster, attendance and leader-status, so
 * this is a staff decision; a leader cannot appoint another. Flag `pack_leader_status` (off → 404);
 * read-only in view-as. Contract: docs/native-contracts/packs-leader-assign.md.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (caller.viewingAsBy) return err(403, 'view_as', 'Read-only while viewing as someone else');
  try {
    const { id } = await params;
    const db = createServerClient();
    if (!(await flagOn(db, caller))) return err(404, 'feature_off', 'not found');
    return await assignLeader(db, caller, id, await request.json().catch(() => null));
  } catch (error) {
    console.error('POST /api/packs/[id]/leaders error:', error);
    return NextResponse.json(internalErrorBody('Failed to update the pack leaders'), { status: 500 });
  }
}
