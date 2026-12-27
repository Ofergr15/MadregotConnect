import { NextResponse } from 'next/server';
import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { REMOVED_STATUS } from '@/lib/admin/entry-queue';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { leaveScope, mayHandleLeave } from '@/lib/lifecycle/access';
import { lifecycleOn } from '@/lib/lifecycle/events';
import { namesById } from '@/lib/lifecycle/leavers';
import { Refused, readMember, readNote } from '@/lib/lifecycle/member';
import { isAcquisitionSource, loadAcquisitions, saveStaffSource, type Kept } from '@/lib/lifecycle/sources';
import { logCode } from '@/lib/log-code';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

type Db = ReturnType<typeof createServerClient>;
type Ctx = { params: Promise<{ id: string }> };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const refuse = (status: number, code: string) => reply({ error: code, code }, status);

async function answer(db: Db, all: Map<string, Kept> | null, id: string, mayEdit: boolean) {
  const kept = all?.get(id) ?? null;
  const a = kept?.acquisition ?? null;
  const names = await namesById(db, [a?.friendId, a?.byId]);
  return reply({
    available: all !== null,
    // With no join request there is nowhere to keep it.
    canEdit: mayEdit && !!kept,
    acquisition: a && {
      source: a.source, via: a.via, note: a.note,
      referredBy: a.friendId ? { id: a.friendId, name: names.get(a.friendId) ?? null } : null,
      setBy: (a.byId && names.get(a.byId)) || null, setAt: a.at,
    },
  });
}

/**
 * GET /api/admin/members/[id]/acquisition: where one member came from, read off their own join request. Switch member_lifecycle, off = 404.
 * An admin, and the academy manager about an academy member. `acquisition` null = nobody said.
 */
export async function GET(request: Request, { params }: Ctx) {
  const { id } = await params;
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  if (!(await lifecycleOn(db, caller.athleteId))) return refuse(404, 'feature_off');
  if (!leaveScope(caller)) return refuse(403, 'admin_required');
  try {
    const m = await readMember(db, id);
    if (!m) return refuse(404, 'not_found');
    if (!mayHandleLeave(caller, m)) return refuse(403, 'academy_only');
    if (isUnder21(m)) return reply({ available: false, canEdit: false, acquisition: null });
    return await answer(db, await loadAcquisitions(db, id), id, isAdminCaller(caller) && !caller.viewingAsBy);
  } catch (error) {
    console.error('[lifecycle] source not read:', logCode(error));
    return reply(internalErrorBody('Failed to load the source'), 500);
  }
}

/** PATCH { source, note?, referredById? (only with `friend`) }: an admin says where they came from. Replaces what an admin said before; the member's own answer stays. */
export async function PATCH(request: Request, { params }: Ctx) {
  const { id } = await params;
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  if (!(await lifecycleOn(db, caller.athleteId))) return refuse(404, 'feature_off');
  if (caller.viewingAsBy) return refuse(403, 'view_as');
  if (!isAdminCaller(caller)) return refuse(403, 'admin_required');
  const raw = await request.json().catch(() => null);
  const body = (raw && typeof raw === 'object' ? raw : {}) as { source?: unknown; note?: unknown; referredById?: unknown };
  try {
    if (!isAcquisitionSource(body.source)) return refuse(400, 'bad_source');
    const note = readNote(body.note);
    const friendId = body.referredById ?? null;
    if (friendId !== null && (typeof friendId !== 'string' || body.source !== 'friend' || friendId === id)) return refuse(400, 'bad_referrer');
    const m = await readMember(db, id);
    if (!m) return refuse(404, 'not_found');
    if (hasDeletedAddress(m)) return refuse(409, 'deleted_account');
    if (isUnder21(m)) return refuse(403, 'not_here');
    if (friendId !== null) {
      const friend = await readMember(db, friendId).catch((err) => { if ((err as { code?: string })?.code === '22P02') return null; throw err; });
      if (!friend || friend.approved === false || friend.status === REMOVED_STATUS || isUnder21(friend)) return refuse(400, 'bad_referrer');
    }
    const all = await loadAcquisitions(db, id);
    if (!all) return refuse(503, 'migration_pending');
    const kept = all.get(id);
    if (!kept) return refuse(409, 'no_request');
    const saved = await saveStaffSource(db, kept.requestId, { source: body.source, note, friendId, byId: caller.athleteId, at: new Date().toISOString() });
    if (!saved) return refuse(409, 'no_request');
    return await answer(db, await loadAcquisitions(db, id), id, true);
  } catch (error) {
    if (error instanceof Refused) return refuse(error.status, error.code);
    console.error('[lifecycle] source not saved:', logCode(error));
    return reply(internalErrorBody('Failed to save the source'), 500);
  }
}
