import { after } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
// Off = the very answer of a path that does not exist.
import { GET as noRoute } from '@/app/api/[[...unknown]]/route';
import { tellSignInChanged } from '@/lib/account/sign-in-changed';
import { makePasswordCode, passwordStanding, savePassword, type PasswordStanding } from '@/lib/auth/member-password';
import { answer, passwordFailed, refuse } from '@/lib/auth/password-answers';
import { passwordProblem } from '@/lib/auth/password-hash';
import { switchedOn } from '@/lib/auth/sign-in-record';
import { authError, requireAthlete } from '@/lib/auth-session';
import { notifyLoginCode } from '@/lib/email';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

async function run(request: Request, work: (db: SupabaseClient, athleteId: string, at: PasswordStanding) => Promise<Response>): Promise<Response> {
  try {
    const db = createServerClient() as unknown as SupabaseClient;
    let auth: Awaited<ReturnType<typeof requireAthlete>> | null = null;
    // Nobody has it on: one read, and nothing about the caller. Not read = off.
    const { on } = await switchedOn('signin_password', db, async () => {
      auth = await requireAthlete(request);
      return auth.ok ? auth.user.athleteId : null;
    });
    const who = auth as Awaited<ReturnType<typeof requireAthlete>> | null;
    if (!on || !who) return noRoute();
    if (!who.ok) return authError(who);
    if (who.user.viewingAsBy) return refuse('view_as_read_only', 403);
    return await work(db, who.user.athleteId, await passwordStanding(db, who.user.athleteId));
  } catch (err) {
    return passwordFailed('me/password', err);
  }
}

/** GET /api/me/password: has the signed-in member chosen a password? { state: 'can_set' | 'no_address' | 'not_available', isSet } */
export async function GET(request: Request) {
  return run(request, async (_db, _id, at) => answer({ state: at.state, isSet: at.isSet }));
}

/**
 * POST /api/me/password (lib/auth/member-password). Codes to read: `code`.
 *   { action: 'send' }                   -> { ok: true }: a code to the member's own address, for this only
 *   { action: 'save', password, code }   -> { ok: true }
 * 400 too_short | too_long | known_password | wrong_code (also an expired one) | bad_request; 403 not_available; 409 no_address; 429 too_many;
 * 503 busy (try again) | unavailable. Off: 404, as a path that does not exist. Ends no session.
 */
export async function POST(request: Request) {
  return run(request, async (db, athleteId, at) => {
    const body = (await request.json().catch(() => null)) as { action?: unknown; password?: unknown; code?: unknown } | null;
    if (body?.action !== 'send' && body?.action !== 'save') return refuse('bad_request', 400);
    if (at.state !== 'can_set') return at.state === 'no_address' ? refuse('no_address', 409) : refuse('not_available', 403);
    if (body.action === 'send') {
      const code = await makePasswordCode(db, athleteId, at.email);
      if (code === 'too-many') return refuse('too_many', 429);
      after(async () => {
        const mail = await notifyLoginCode({ email: at.email, code, name: at.name, athleteId, toConfirm: 'password' });
        if (!mail.ok && mail.status !== 'skipped') console.error('[me/password] mail not accepted', mail.code);
      });
      return answer({ ok: true });
    }
    const problem = passwordProblem(body.password);
    if (problem) return refuse(problem, 400);
    const done = await savePassword(db, athleteId, at.email, body.password as string, body.code);
    if (done === 'saved') after(() => tellSignInChanged({ athleteId, email: at.email, name: at.name }, 'password'));
    return done === 'saved' ? answer({ ok: true }) : done === 'used-up' ? refuse('too_many', 429) : refuse('wrong_code', 400);
  });
}
