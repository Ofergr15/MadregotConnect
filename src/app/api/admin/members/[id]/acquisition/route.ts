import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { internalErrorBody } from '@/lib/api-error';
import { errCode, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { leaveScope, mayHandleLeave } from '@/lib/lifecycle/access';
import { isAcquisitionSource, loadAcquisition } from '@/lib/lifecycle/acquisition';
import { namesById } from '@/lib/lifecycle/leavers';
import { NOTE_MAX } from '@/lib/lifecycle/reasons';
import { lifecycleOn } from '@/lib/lifecycle/server';

export const dynamic = 'force-dynamic';

// ═════════════════════════════════════════════════════════════════════════════
// /api/admin/members/[id]/acquisition: where one member came from (migration 461, flag member_lifecycle).
// Contract: docs/contracts/member-leave-sources.md.
//
// GET   → { available, acquisition: { source, via, note, referredBy, setBy, setAt } | null, canEdit }
//         Admin, and the academy manager for an academy member. acquisition null = not recorded.
// PATCH { source, note?(≤280), referredById? } → the same answer. ADMIN ONLY. Replaces what was recorded.
//         referredById only with source 'friend'. 409 deleted_account. 503 migration_pending before 461, nothing written.
// Never sent to the member; the note never goes to a log.
// ═════════════════════════════════════════════════════════════════════════════

type Db = ReturnType<typeof createServerClient>;
type Ctx = { params: Promise<{ id: string }> };
const err = (status: number, code: string, extra: Record<string, unknown> = {}) => NextResponse.json({ error: code, code, ...extra }, { status });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Member = { id: string; email: string | null; is_academy: boolean | null };
async function memberOf(db: Db, id: string): Promise<Member | null> {
  const { data, error } = await db.from('athletes').select('id, email, is_academy').eq('id', id).maybeSingle();
  if (error) throw error;
  return data as Member | null;
}

async function answer(db: Db, id: string, canEdit: boolean) {
  const all = await loadAcquisition(db, id);
  const a = all?.get(id) ?? null;
  const names = await namesById(db, [a?.referredById, a?.setById]);
  return NextResponse.json({
    available: all !== null,
    acquisition: a && {
      source: a.source, via: a.via, note: a.note,
      referredBy: a.referredById ? { id: a.referredById, name: names.get(a.referredById) ?? null } : null,
      setBy: a.setById ? names.get(a.setById) ?? null : null,
      setAt: a.setAt,
    },
    canEdit: canEdit && all !== null,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function GET(request: Request, { params }: Ctx) {
  const { id } = await params;
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!leaveScope(caller)) return err(403, 'admin_required');
  const db = createServerClient();
  if (!(await lifecycleOn(db, caller.athleteId))) return err(404, 'feature_off');
  try {
    const member = await memberOf(db, id);
    if (!member) return err(404, 'not_found');
    if (!mayHandleLeave(caller, member)) return err(403, 'academy_only');
    return await answer(db, id, isAdminCaller(caller) && !caller.viewingAsBy);
  } catch (error) {
    console.error('[acquisition] GET failed:', errCode(error));
    return NextResponse.json(internalErrorBody('Failed to load the source'), { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: Ctx) {
  const { id } = await params;
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (caller.viewingAsBy) return err(403, 'view_as');
  if (!isAdminCaller(caller)) return err(403, 'admin_required');
  const db = createServerClient();
  if (!(await lifecycleOn(db, caller.athleteId))) return err(404, 'feature_off');

  const body = ((await request.json().catch(() => null)) ?? {}) as { source?: unknown; note?: unknown; referredById?: unknown };
  if (!isAcquisitionSource(body.source)) return err(400, 'bad_source');
  if (body.note != null && (typeof body.note !== 'string' || body.note.length > NOTE_MAX)) return err(400, 'bad_note');
  const referredById = body.referredById ?? null;
  if (referredById !== null && (typeof referredById !== 'string' || !UUID.test(referredById) || body.source !== 'friend' || referredById === id)) return err(400, 'bad_referrer');
  const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null;

  try {
    const member = await memberOf(db, id);
    if (!member) return err(404, 'not_found');
    // Nothing new is written about a person whose account is gone.
    if (hasDeletedAddress(member)) return err(409, 'deleted_account');
    if (referredById && !(await memberOf(db, referredById))) return err(400, 'bad_referrer');
    const { error } = await db.from('member_acquisition').upsert({
      athlete_id: id, source: body.source, note, referred_by_id: referredById, set_by_id: caller.athleteId, set_at: new Date().toISOString(),
    }, { onConflict: 'athlete_id' });
    if (error) {
      if (isSchemaMissing(error)) return err(503, 'migration_pending', { details: 'migration 461 not applied' });
      throw error;
    }
    return await answer(db, id, true);
  } catch (error) {
    console.error('[acquisition] PATCH failed:', errCode(error));
    return NextResponse.json(internalErrorBody('Failed to save the source'), { status: 500 });
  }
}
