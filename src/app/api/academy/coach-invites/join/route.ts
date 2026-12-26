import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { clientIp, createRateLimiter } from '@/lib/academy/intake';
import { hashToken, inviteState, looksLikeToken, maskEmail, type CoachInviteRow } from '@/lib/academy/coach-invite';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

const TABLE = 'academy_coach_invites';
const COLS = 'id, coach_id, email, name, note, token_hash, created_at, expires_at, accepted_at, accepted_athlete_id, revoked_at';
const NEEDS_375 = () => NextResponse.json({ error: 'Coach invites need migration 375', code: 'needs-375' }, { status: 503 });
const NO_STORE = { 'Cache-Control': 'private, no-store' };
// A token is 128 random bits; this only keeps a script from hammering the lookup.
const allow = createRateLimiter(30, 60_000);

async function byToken(token: string): Promise<{ row: CoachInviteRow | null; missing: boolean }> {
  const { data, error } = await createServerClient().from(TABLE).select(COLS).eq('token_hash', hashToken(token)).maybeSingle();
  if (error) {
    if (isMissingTable(error)) return { row: null, missing: true };
    throw error;
  }
  return { row: (data as CoachInviteRow) ?? null, missing: false };
}

/**
 * GET /api/academy/coach-invites/join?token=… — PUBLIC, token-scoped: what the landing
 * page needs about THIS invite and nothing else — its state, the invitee's first name,
 * the masked address and the coach's name. Unknown token → 404.
 */
export async function GET(request: Request) {
  try {
    if (!allow(clientIp(request.headers))) return NextResponse.json({ error: 'Too many attempts' }, { status: 429 });
    const token = new URL(request.url).searchParams.get('token');
    if (!looksLikeToken(token)) return NextResponse.json({ error: 'Invalid token' }, { status: 400 });
    const { row, missing } = await byToken(token);
    if (missing) return NEEDS_375();
    if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const { data: coach } = await createServerClient().from('athletes').select('name').eq('id', row.coach_id).maybeSingle();
    return NextResponse.json({
      state: inviteState(row),
      firstName: (row.name || '').trim().split(/\s+/)[0] || null,
      email: maskEmail(row.email),
      coachName: (coach?.name as string) || null,
      expiresAt: row.expires_at,
    }, { headers: NO_STORE });
  } catch (err: unknown) {
    console.error('GET /api/academy/coach-invites/join error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/**
 * POST /api/academy/coach-invites/join { token } — signed in. Accepts the invite for
 * the caller, only when the caller's email IS the invited one (a forwarded link joins
 * nobody else). Never pairs: the inviting coach rides along as the suggestion and the
 * manager pairs. Accepting again as the same athlete is a no-op 200.
 */
export async function POST(request: Request) {
  try {
    if (!allow(clientIp(request.headers))) return NextResponse.json({ error: 'Too many attempts' }, { status: 429 });
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.athleteId) return NextResponse.json({ error: 'An athlete account is required' }, { status: 403 });
    const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
    const token = body?.token;
    if (!looksLikeToken(token)) return NextResponse.json({ error: 'Invalid token' }, { status: 400 });

    const { row, missing } = await byToken(token);
    if (missing) return NEEDS_375();
    if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (row.email.toLowerCase() !== (caller.email || '').trim().toLowerCase()) {
      return NextResponse.json({ error: 'This invite is for another email address', code: 'email_mismatch' }, { status: 403 });
    }
    const state = inviteState(row);
    if (state === 'accepted') {
      return row.accepted_athlete_id === caller.athleteId
        ? NextResponse.json({ accepted: true, coachId: row.coach_id, pairing: 'pending_manager' }, { headers: NO_STORE })
        : NextResponse.json({ error: 'Invite already used', code: 'used' }, { status: 409 });
    }
    if (state !== 'pending') return NextResponse.json({ error: `Invite ${state}`, code: state }, { status: 410 });

    // Conditional on still being open, so two taps (or two devices) accept once.
    const { data: won, error } = await createServerClient().from(TABLE)
      .update({ accepted_at: new Date().toISOString(), accepted_athlete_id: caller.athleteId })
      .eq('id', row.id).is('accepted_at', null).is('revoked_at', null)
      .select('id');
    if (error) throw error;
    if (!won || !(won as unknown[]).length) return NextResponse.json({ error: 'Invite already used', code: 'used' }, { status: 409 });
    return NextResponse.json({ accepted: true, coachId: row.coach_id, pairing: 'pending_manager' }, { headers: NO_STORE });
  } catch (err: unknown) {
    console.error('POST /api/academy/coach-invites/join error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
