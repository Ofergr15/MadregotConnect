import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import {
  ACADEMY_SCOPE_ID, CLUB_SCOPE_ID, allowedScopeTypes, isAdminCaller, isFeatureKey, isPersonalFeature, isScopeType, mayToggle, type ScopeType,
} from '@/lib/features/flags';
import { ENABLEMENTS_TABLE, ENABLEMENT_AUDIT_TABLE } from '@/lib/features/server';
import { athleteToggleFacts, managedAthletes, toggleCaller } from '@/lib/features/manage-server';
import { internalErrorBody } from '@/lib/api-error';
import { EASY_MARK } from '@/lib/watch/easy-hold';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/features/[feature]/enablements → the caller's management screen:
//   { athletes: [{id,name,squad,isAcademy,enabled,source,coachedByCaller}], enablements, groups,
//     allowedScopes, audit: [...last 50 toggles in scope] }
//   Coach: the runners they coach. Academy manager: academy trainees (+ own coachees).
//   Admin: everyone.
// PUT /api/features/[feature]/enablements {scopeType, scopeId, enabled: true|false|null}
//   null clears the row (back to inherit). Permission from lib/features/flags mayToggle,
//   with every fact read from the DB. Every write appends to feature_enablement_audit.
export async function GET(request: Request, { params }: { params: Promise<{ feature: string }> }) {
  const { feature } = await params;
  if (!isFeatureKey(feature)) return NextResponse.json({ error: 'unknown feature' }, { status: 404 });
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  try {
    const db = createServerClient();
    const m = await managedAthletes(db, caller, feature);
    const allowedScopes = allowedScopeTypes(toggleCaller(caller)).filter((t) => t === 'athlete' || !isPersonalFeature(feature));
    // Admins see every row; since 12.12 they may no longer WRITE the club row (owner only).
    const fullView = isAdminCaller(toggleCaller(caller));
    const visible = new Set(m.athletes.map((a) => a.id));
    const { data: audit, error: auditErr } = await db.from(ENABLEMENT_AUDIT_TABLE)
      .select('id, scope_type, scope_id, enabled, previous, set_by, set_by_name, set_at')
      .eq('feature', feature).order('set_at', { ascending: false }).limit(200);
    const auditRows = ((audit || []) as Array<{ scope_type: ScopeType; scope_id: string }>)
      .filter((r) => r.scope_type !== 'athlete' || visible.has(r.scope_id))
      .filter((r) => r.scope_type === 'athlete' || allowedScopes.includes(r.scope_type) || fullView)
      .slice(0, 50);
    return NextResponse.json({
      feature, ...m,
      // Non-admins see only the rows they could have written.
      enablements: fullView ? m.enablements : m.enablements.filter((e) =>
        (e.scope_type === 'athlete' && visible.has(e.scope_id)) || (e.scope_type === 'academy' && allowedScopes.includes('academy'))),
      allowedScopes, audit: auditRows,
      migrationPending: auditErr ? isMissingTable(auditErr) : false,
    });
  } catch (error: any) {
    console.error('[features] GET failed', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ feature: string }> }) {
  const { feature } = await params;
  if (!isFeatureKey(feature)) return NextResponse.json({ error: 'unknown feature' }, { status: 404 });
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as' }, { status: 403 });
  // Written only with the weeks and the watch (api/staff/easy-week): the row alone would send the pack's workouts, or stop them with nothing in their place.
  if (feature === EASY_MARK) return NextResponse.json({ error: 'set on the runner\'s page only', code: 'not_here' }, { status: 409 });
  try {
    const body = await request.json().catch(() => ({}));
    const scopeType = body?.scopeType;
    let scopeId: string = typeof body?.scopeId === 'string' ? body.scopeId : '';
    const enabled: boolean | null = body?.enabled === true ? true : body?.enabled === false ? false : body?.enabled === null ? null : (undefined as never);
    if (!isScopeType(scopeType)) return NextResponse.json({ error: 'invalid scopeType' }, { status: 400 });
    if (enabled === undefined) return NextResponse.json({ error: 'enabled must be true, false or null' }, { status: 400 });
    if (scopeType !== 'athlete' && isPersonalFeature(feature)) {
      return NextResponse.json({ error: 'this key takes a personal row only', code: 'personal_only' }, { status: 400 });
    }
    if (scopeType === 'club') scopeId = CLUB_SCOPE_ID;
    if (scopeType === 'academy') scopeId = ACADEMY_SCOPE_ID;
    if (!scopeId) return NextResponse.json({ error: 'scopeId required' }, { status: 400 });

    const db = createServerClient();
    const athlete = scopeType === 'athlete' ? await athleteToggleFacts(db, caller, scopeId) : null;
    if (scopeType === 'athlete' && !athlete) return NextResponse.json({ error: 'athlete not found' }, { status: 404 });
    if (!mayToggle(toggleCaller(caller), { scopeType, scopeId, athlete, feature })) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const { data: prev, error: prevError } = await db.from(ENABLEMENTS_TABLE).select('enabled, set_by, set_at')
      .eq('feature', feature).eq('scope_type', scopeType).eq('scope_id', scopeId).maybeSingle();
    // What was there is what gets put back below: unread, the list is not touched.
    if (prevError && isPersonalFeature(feature) && !isMissingTable(prevError)) {
      return NextResponse.json({ error: 'Failed to save' }, { status: 503 });
    }
    const setBy = caller.athleteId ?? caller.email;
    const now = new Date().toISOString();
    // The mail after a "no" goes only for a "no" given since this date (lib/onboarding/declined-mail): pressing
    // "on" while it is on must not move it, or a "no" that waits for its mail is lost.
    // The same for a workout in pieces (lib/plan-execution/pieces): graded together since this date.
    // And for results that wait for an admin (lib/result-approval/tables): what was there on this date is approved.
    const setAt = ['signup_rejection_mail', 'athlete_workout_pieces', 'club_result_approval'].includes(feature) && enabled === true && prev?.enabled === true && prev.set_at ? prev.set_at as string : now;
    const write = enabled === null
      ? await db.from(ENABLEMENTS_TABLE).delete().eq('feature', feature).eq('scope_type', scopeType).eq('scope_id', scopeId)
      : await db.from(ENABLEMENTS_TABLE).upsert(
        { feature, scope_type: scopeType, scope_id: scopeId, enabled, set_by: setBy, set_at: setAt },
        { onConflict: 'feature,scope_type,scope_id' },
      );
    if (write.error) {
      if (isMissingTable(write.error)) return NextResponse.json({ error: 'migration_pending', details: 'migration 191 not applied' }, { status: 503 });
      return NextResponse.json({ error: 'Failed to save', details: write.error.message }, { status: 500 });
    }
    const { data: me } = caller.athleteId ? await db.from('athletes').select('name').eq('id', caller.athleteId).maybeSingle() : { data: null };
    const logged = await db.from(ENABLEMENT_AUDIT_TABLE).insert({
      feature, scope_type: scopeType, scope_id: scopeId, enabled, previous: prev?.enabled ?? null,
      set_by: setBy, set_by_name: me?.name ?? null, set_at: now,
    });
    // A list of people does not change with no line about who changed it: the row goes back to what it was.
    if (logged.error && isPersonalFeature(feature)) {
      const back = prev
        ? await db.from(ENABLEMENTS_TABLE).upsert({ feature, scope_type: scopeType, scope_id: scopeId, ...prev }, { onConflict: 'feature,scope_type,scope_id' })
        : await db.from(ENABLEMENTS_TABLE).delete().eq('feature', feature).eq('scope_type', scopeType).eq('scope_id', scopeId);
      console.error('[features] list change not logged', logged.error.message, back.error ? 'and NOT put back' : 'put back');
      return NextResponse.json({ error: 'Failed to save', code: 'not_logged' }, { status: 500 });
    }
    return NextResponse.json({ ok: true, scopeType, scopeId, enabled, setBy, setAt });
  } catch (error: any) {
    console.error('[features] PUT failed', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}
