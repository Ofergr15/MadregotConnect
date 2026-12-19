import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { INVITE_TTL_DAYS } from '@/lib/academy/intake';
import {
  coachInviteUrl, expiresAtFrom, hashToken, inviteState, mintToken, normalizeEmail, toPublicInvite, type CoachInviteRow,
} from '@/lib/academy/coach-invite';
import { academyCoachInviteEmail } from '@/lib/email/academy-coach-invite';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

const TABLE = 'academy_coach_invites';
const COLS = 'id, coach_id, email, name, note, token_hash, created_at, expires_at, accepted_at, accepted_athlete_id, revoked_at';
const NEEDS_375 = () => NextResponse.json({ error: 'Coach invites need migration 375', code: 'needs-375' }, { status: 503 });
const NO_STORE = { 'Cache-Control': 'private, no-store' };

/** An academy coach or the manager, with an athlete row to own the invite. */
async function inviter(request: Request): Promise<{ denied: Response | null; caller: VerifiedCaller }> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied, caller };
  const allowed = isAcademyManager(caller) || (caller.isStaff && hasRole(caller, 'academy_coach'));
  if (!allowed || !caller.athleteId) {
    return { denied: NextResponse.json({ error: 'Academy coach access required' }, { status: 403 }), caller };
  }
  return { denied: null, caller };
}

/**
 * GET /api/academy/coach-invites[?scope=coach] — the caller's own invites (the manager:
 * everyone's, or their own with ?scope=coach). Never the token or its hash.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await inviter(request);
    if (denied) return denied;
    const own = !isAcademyManager(caller) || new URL(request.url).searchParams.get('scope') === 'coach';
    let q = createServerClient().from(TABLE).select(COLS).order('created_at', { ascending: false }).limit(200);
    if (own) q = q.eq('coach_id', caller.athleteId!);
    const { data, error } = await q;
    if (error) return isMissingTable(error) ? NEEDS_375() : Promise.reject(error);
    return NextResponse.json({ invites: ((data || []) as CoachInviteRow[]).map((r) => toPublicInvite(r)) }, { headers: NO_STORE });
  } catch (err: unknown) {
    console.error('GET /api/academy/coach-invites error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/**
 * POST /api/academy/coach-invites { email, name?, note? }
 *
 * Creates (or, for a still-pending invite from the same coach to the same address,
 * re-mints) the invite and builds its mail. DRY RUN ONLY: the mail is returned
 * (`mail`, `dryRun: true, sent: false`) and never sent — no sender is imported here.
 */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await inviter(request);
    if (denied) return denied;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const email = normalizeEmail(body?.email);
    if (!email) return NextResponse.json({ error: 'A valid email is required' }, { status: 400 });
    const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 120) || null : null;
    const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 500) || null : null;

    const supabase = createServerClient();
    const now = new Date();
    const token = mintToken();
    const fields = { token_hash: hashToken(token), expires_at: expiresAtFrom(now), name, note };

    const existing = await supabase.from(TABLE).select(COLS)
      .eq('coach_id', caller.athleteId!).eq('email', email)
      .is('accepted_at', null).is('revoked_at', null)
      .order('created_at', { ascending: false }).limit(1);
    if (existing.error) return isMissingTable(existing.error) ? NEEDS_375() : Promise.reject(existing.error);
    const live = ((existing.data || []) as CoachInviteRow[]).find((r) => inviteState(r, now) === 'pending');

    // Re-inviting refreshes the one live row: the old link stops working, nobody gets two.
    const write = live
      ? supabase.from(TABLE).update(fields).eq('id', live.id).select(COLS).single()
      : supabase.from(TABLE).insert({ coach_id: caller.athleteId, email, ...fields }).select(COLS).single();
    const { data: row, error } = await write;
    if (error) return isMissingTable(error) ? NEEDS_375() : Promise.reject(error);

    const { data: me } = await supabase.from('athletes').select('name').eq('id', caller.athleteId!).maybeSingle();
    const url = coachInviteUrl(token);
    const mail = academyCoachInviteEmail({ name, coachName: (me?.name as string) || null, url, note, ttlDays: INVITE_TTL_DAYS });

    return NextResponse.json(
      { dryRun: true, sent: false, refreshed: !!live, invite: toPublicInvite(row as CoachInviteRow, now), url, mail: { to: email, ...mail } },
      { status: live ? 200 : 201, headers: NO_STORE },
    );
  } catch (err: unknown) {
    console.error('POST /api/academy/coach-invites error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/** DELETE /api/academy/coach-invites?id=… — revoke a pending invite: your own, or any for the manager. */
export async function DELETE(request: Request) {
  try {
    const { denied, caller } = await inviter(request);
    if (denied) return denied;
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
    const supabase = createServerClient();
    const { data, error } = await supabase.from(TABLE).select(COLS).eq('id', id).maybeSingle();
    if (error) return isMissingTable(error) ? NEEDS_375() : Promise.reject(error);
    const row = data as CoachInviteRow | null;
    // A stranger's invite reads as missing, not forbidden: its existence is not theirs.
    if (!row || (row.coach_id !== caller.athleteId && !isAcademyManager(caller))) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    if (inviteState(row) !== 'pending') return NextResponse.json({ error: 'Invite is not pending', state: inviteState(row) }, { status: 409 });
    const upd = await supabase.from(TABLE).update({ revoked_at: new Date().toISOString() }).eq('id', id).is('accepted_at', null);
    if (upd.error) throw upd.error;
    return NextResponse.json({ revoked: true }, { headers: NO_STORE });
  } catch (err: unknown) {
    console.error('DELETE /api/academy/coach-invites error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
