import { failedSteps } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { isProtectedEmail } from '@/lib/constants';
import { athleteDeleteBlock, deleteTargetRefusal } from '@/lib/admin/delete-guard';
import { purgeAthlete, softRemove } from '@/lib/admin/purge-athlete';
import { endLeaveOnRecord } from '@/lib/lifecycle/events';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/admin/people/delete { athleteId, mode: 'soft' | 'full', confirmName? }
 *   soft — out of the club, nothing pulled any more, history kept (reversible).
 *   full — every row about them, the athlete row and the login. Irreversible, so the
 *          caller must send the person's name exactly as the confirmation.
 * Admin / super user only. Never an admin, a protected account, or yourself.
 */
export async function POST(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!caller.isSuperUser && !hasRole(caller, 'admin')) return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
  const b = (await request.json().catch(() => ({}))) as { athleteId?: string; mode?: string; confirmName?: string };
  if (!b.athleteId || (b.mode !== 'soft' && b.mode !== 'full')) return NextResponse.json({ error: 'athleteId and mode required' }, { status: 400 });
  const db = createServerClient();
  const { data: a, error: notRead } = await db.from('athletes').select('id, name, email, role, extra_roles, is_super_user, strava_athlete_id').eq('id', b.athleteId).maybeSingle();
  if (notRead) return NextResponse.json({ error: 'not read, try again', code: 'internal' }, { status: 500 });
  const row = a as { id: string; name: string | null; email: string | null; role: string | null; extra_roles?: unknown; is_super_user: boolean | null; strava_athlete_id: number | null } | null;
  if (!row) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (row.role === 'admin' || row.is_super_user || isProtectedEmail(row.email)) return NextResponse.json({ error: 'protected' }, { status: 400 });
  // …nor admin by an extra role, nor yourself (the same rule as the other two delete routes).
  const refusal = deleteTargetRefusal(caller, row.id, row);
  if (refusal) return NextResponse.json({ error: refusal.code }, { status: 400 });

  const by = caller.athleteId ?? 'staff without a row'; // for the log: never a name or an address
  if (b.mode === 'soft') {
    try { await endLeaveOnRecord(db, row.id, caller.athleteId); } catch { return NextResponse.json({ error: 'not removed, try again' }, { status: 500 }); }
    const r = await softRemove(db, row.id, caller.athleteId);
    if (r.ok) console.log(`[people/delete] ${by} soft-removed ${row.id}`);
    return r.ok ? NextResponse.json({ ok: true, mode: 'soft' }) : NextResponse.json({ error: r.error, code: r.code }, { status: 500 });
  }
  if ((b.confirmName || '').trim() !== (row.name || '').trim()) return NextResponse.json({ error: 'confirm name' }, { status: 400 });
  // The purge empties forty tables before it reaches the athletes row: ask first whether that row can go.
  const block = await athleteDeleteBlock(db, row.id);
  if (block.error) return NextResponse.json({ error: 'references not read' }, { status: 500 });
  if (block.blocked) return NextResponse.json({ error: block.blocked, code: 'blocked' }, { status: 409 });
  const r = await purgeAthlete(db, row, caller.athleteId);
  if (r.code) return NextResponse.json({ error: r.error, code: r.code }, { status: r.code === 'blocked' ? 409 : 500 });
  const what = JSON.stringify({ removed: r.removed, failed: r.failed.length ? failedSteps(r.failed) : null, auth: r.authUsers });
  if (r.ok) console.log(`[people/delete] ${by} PURGED ${row.id}:`, what);
  else console.error(`[people/delete] ${by} full delete of ${row.id} stopped, the account is still there:`, what);
  return r.ok
    ? NextResponse.json({ ok: true, mode: 'full', removed: r.removed, failed: r.failed, authUsers: r.authUsers })
    : NextResponse.json({ error: r.error, removed: r.removed, failed: r.failed }, { status: 500 });
}
