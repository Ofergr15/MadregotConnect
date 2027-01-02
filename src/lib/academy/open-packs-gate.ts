import { NextResponse } from 'next/server';
import { requireStaffCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { errorCode } from '@/lib/errors/swallowed';
import { createServerClient } from '@/lib/supabase/server';
import { mayOpenPack, noPackTable, openPacksOn, type PackFailure } from './open-packs';

type Db = ReturnType<typeof createServerClient>;
export const packNo = (status: number, code: string, error: string, more: object = {}) => NextResponse.json({ error, code, ...more }, { status });
export const packSaid = (f: PackFailure) => packNo(f.status, f.code, f.error, f.more);

/** The one door of the routes under /api/academy/packs: the staff, the switch, and then who may open a pack. */
export async function packGate(request: Request, run: (db: Db, caller: VerifiedCaller) => Promise<Response>): Promise<Response> {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  if (!(await openPacksOn(db, caller.athleteId))) return packNo(404, 'not_found', 'Not found');
  if (caller.viewingAsBy) return packNo(403, 'view_as_read_only', 'read-only while viewing as');
  if (!mayOpenPack(caller)) return packNo(403, 'academy_staff_required', 'A coach or whoever runs the academy');
  try {
    return await run(db, caller);
  } catch (err) {
    console.error('[academy/packs]', errorCode(err));
    return noPackTable(err) ? packNo(409, 'no_table', 'Academy packs are not available yet') : packNo(500, 'internal', 'Failed');
  }
}
