import { NextResponse, after } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
// Off = the very answer of a path that does not exist.
import { GET as noRoute } from '@/app/api/[[...unknown]]/route';
import { tellEmailAdded } from '@/lib/account/email-added';
import { mailSetCode, makeCode, saveWithCode, setEmailStanding, type Standing } from '@/lib/account/set-email';
import { bearerOf } from '@/lib/auth/phone-step';
import { deviceOf, freshWithStrava, switchedOn } from '@/lib/auth/sign-in-record';
import { authError, requireAthlete } from '@/lib/auth-session';
import { plainAddress } from '@/lib/join-flow/person';
import { normaliseEmail } from '@/lib/signup';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const answer = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const refuse = (code: string, status: number) => answer({ error: code, code }, status);

type Member = Extract<Awaited<ReturnType<typeof requireAthlete>>, { ok: true }>['user'];

async function run(request: Request, work: (db: SupabaseClient, user: Member) => Promise<Response>): Promise<Response> {
  try {
    const db = createServerClient() as unknown as SupabaseClient;
    let auth: Awaited<ReturnType<typeof requireAthlete>> | null = null;
    // Nobody has it on: one read, and nothing about the caller. Not read = off.
    const { on } = await switchedOn('member_set_email', db, async () => {
      auth = await requireAthlete(request);
      return auth.ok ? auth.user.athleteId : null;
    });
    if (!on) return noRoute();
    const who = auth as Awaited<ReturnType<typeof requireAthlete>> | null;
    if (!who) return noRoute();
    if (!who.ok) return authError(who);
    if (who.user.viewingAsBy) return refuse('view_as_read_only', 403);
    return await work(db, who.user);
  } catch (err) {
    // The code only: a database error can quote the row.
    console.error('[me/email] failed', (err as { code?: string } | null)?.code ?? (err as Error | null)?.name ?? 'failed');
    return refuse('unavailable', 503);
  }
}

const REFUSED: Record<Exclude<Standing['state'], 'can_set'>, [string, number]> = {
  has_address: ['has_address', 409], staff: ['staff_not_here', 403], needs_strava: ['needs_strava', 409], not_available: ['not_available', 403],
};

/**
 * GET /api/me/email: may the signed-in member give a real mail address here?
 *   { state: 'can_set' | 'has_address' | 'staff' | 'needs_strava' | 'not_available', email, freshSignIn }
 * `email` = their own, only with has_address. `freshSignIn` = POST will take it now; false: sign in with Strava first.
 */
export async function GET(request: Request) {
  return run(request, async (db, user) => {
    const { state, email } = await setEmailStanding(db, user);
    if (state !== 'can_set') return answer({ state, email, freshSignIn: false });
    const signedIn = await freshWithStrava(db, bearerOf(request), user.athleteId);
    return answer({ state: signedIn === 'unknown' ? 'not_available' : state, email, freshSignIn: signedIn === 'fresh' });
  });
}

/**
 * POST /api/me/email (lib/account/set-email). Codes to read: `code`.
 *   { action: 'send', email }          -> { ok: true }, whoever the address belongs to
 *   { action: 'verify', email, code }  -> { ok: true, email }
 * 400 invalid_email | wrong_code (also an expired one) | bad_request; 403 staff_not_here | not_available |
 * needs_fresh_signin (both actions: this session began with a Strava sign-in in the last ten minutes, or it is this); 409 has_address | needs_strava |
 * address_in_use (only with the right code) | conflict; 429 too_many (this member's own sends, or tries); 503 unavailable.
 * Off: 404, as a path that does not exist.
 */
export async function POST(request: Request) {
  return run(request, async (db, user) => {
    const body = (await request.json().catch(() => null)) as { action?: unknown; email?: unknown; code?: unknown } | null;
    if (body?.action !== 'send' && body?.action !== 'verify') return refuse('bad_request', 400);
    const email = normaliseEmail(typeof body.email === 'string' ? body.email : '');
    if (!plainAddress(email)) return refuse('invalid_email', 400);
    const at = await setEmailStanding(db, user);
    if (at.state !== 'can_set') return refuse(...REFUSED[at.state]);
    const signedIn = await freshWithStrava(db, bearerOf(request), user.athleteId);
    if (signedIn === 'unknown') return refuse(...REFUSED.not_available);
    if (signedIn === 'stale') return refuse('needs_fresh_signin', 403);

    if (body.action === 'send') {
      const made = await makeCode(db, user.athleteId, email);
      if (made === 'too-many') return refuse('too_many', 429);
      after(() => mailSetCode(db, email, made.code));
      return answer({ ok: true });
    }
    switch (await saveWithCode(db, user.athleteId, at, email, body.code, deviceOf(request.headers.get('user-agent')))) {
      case 'saved':
        await tellEmailAdded(user.athleteId, email);
        return answer({ ok: true, email });
      case 'in-use': return refuse('address_in_use', 409);
      case 'changed': return refuse('conflict', 409);
      case 'used-up': return refuse('too_many', 429);
      default: return refuse('wrong_code', 400);
    }
  });
}
