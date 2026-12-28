import { NextResponse } from 'next/server';
import { requireTraineeAccess } from '@/lib/academy/pairing-server';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';
import { ENABLEMENTS_TABLE, ENABLEMENT_AUDIT_TABLE } from '@/lib/features/server';
import { createServerClient } from '@/lib/supabase/server';
import { MONITOR_MARK, marksOf, monitorSwitchOn } from '@/lib/watch/monitor-only';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store' };
const say = (status: number, body: object): Response => NextResponse.json(body, { status, headers: NO_STORE });

/**
 * The mark "their plan is written outside the system: monitoring only, nothing to the watch" on one trainee
 * (lib/watch/monitor-only.ts). For the trainee's own academy coach, the academy's managers and admins.
 *
 * GET ?athleteId= -> { available, on }. `available: false` = the club's switch is off, and the page shows nothing.
 */
export async function GET(request: Request) {
  const athleteId = new URL(request.url).searchParams.get('athleteId') || '';
  if (!athleteId) return say(400, { error: 'athleteId required' });
  const { denied } = await requireTraineeAccess(request, athleteId);
  if (denied) return denied;
  try {
    const db = createServerClient();
    if (!(await monitorSwitchOn(db))) return say(200, { available: false, on: false });
    return say(200, { available: true, on: (await marksOf(db, [athleteId])).has(athleteId) });
  } catch (err) {
    console.error('[academy/monitor-only] GET failed:', errorCode(err));
    return say(503, { error: 'Failed to read', code: 'not_read' });
  }
}

/** PUT { athleteId, on } -> { available, on }. It writes the mark and who set it, and nothing else: no send, and nothing taken off a watch. */
export async function PUT(request: Request) {
  const body = (await request.json().catch(() => null)) as { athleteId?: unknown; on?: unknown } | null;
  const athleteId = typeof body?.athleteId === 'string' ? body.athleteId : '';
  if (!athleteId || typeof body?.on !== 'boolean') return say(400, { error: 'athleteId and on are required' });
  const on = body.on;
  const { denied, caller, pair } = await requireTraineeAccess(request, athleteId);
  if (denied) return denied;
  if (caller.viewingAsBy) return say(403, { error: 'read-only while viewing as', code: 'view_as_read_only' });
  try {
    const db = createServerClient();
    if (!(await monitorSwitchOn(db))) return say(404, { error: 'Not available', code: 'not_available' });
    // Only on an academy trainee: leaving the academy clears it. Off is for everybody, so a mark that stayed can be taken off.
    if (on && !pair?.isAcademy) return say(409, { error: 'Not in the academy', code: 'not_academy' });
    const row = { feature: MONITOR_MARK, scope_type: 'athlete', scope_id: athleteId };
    const { data: was, error: unread } = await db.from(ENABLEMENTS_TABLE).select('enabled, set_by, set_at')
      .eq('feature', MONITOR_MARK).eq('scope_type', 'athlete').eq('scope_id', athleteId).maybeSingle();
    if (unread) throw unread;
    const setBy = caller.athleteId ?? caller.email;
    const now = new Date().toISOString();
    // Pressed again while it is on: when it began stays.
    const setAt = on && was?.enabled === true && was.set_at ? was.set_at as string : now;
    const { error } = await db.from(ENABLEMENTS_TABLE).upsert({ ...row, enabled: on, set_by: setBy, set_at: setAt }, { onConflict: 'feature,scope_type,scope_id' });
    if (error) throw error;
    const { data: me } = caller.athleteId ? await db.from('athletes').select('name').eq('id', caller.athleteId).maybeSingle() : { data: null };
    const logged = await db.from(ENABLEMENT_AUDIT_TABLE).insert({
      ...row, enabled: on, previous: was?.enabled ?? null, set_by: setBy, set_by_name: (me as { name?: string } | null)?.name ?? null, set_at: now,
    });
    // Who set it is part of the mark: without that line it goes back to what it was, and the page says it was not saved.
    if (logged.error) {
      const back = await db.from(ENABLEMENTS_TABLE).upsert({ ...row, enabled: was?.enabled ?? false, set_by: was?.set_by ?? setBy, set_at: was?.set_at ?? now }, { onConflict: 'feature,scope_type,scope_id' });
      console.error('[academy/monitor-only] not logged', errorCode(logged.error), back.error ? 'and NOT put back' : 'put back');
      return say(500, { error: 'Failed to save', code: 'not_logged' });
    }
    return say(200, { available: true, on });
  } catch (err) {
    console.error('[academy/monitor-only] PUT failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to save'), { status: 500, headers: NO_STORE });
  }
}
