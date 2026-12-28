import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@/lib/supabase/server';
import { mintMemberSession } from '@/lib/auth/member-session';
import {
  REVIEWER_FAIL_PREFIX,
  reviewerLoginConfig,
  reviewerSignIn,
  type PasswordCheck,
  type ReviewerDeps,
  type ReviewerRow,
} from '@/lib/auth/reviewer-login';
import { MAX_ATTEMPTS } from '@/lib/auth/email-code';
import { clientIp, createRateLimiter } from '@/lib/academy/intake';
import { readCappedJson } from '@/lib/public-sinks';

export const dynamic = 'force-dynamic';

// The App Review sign-in (owner decision 01.12). Rules live in lib/auth/reviewer-login.ts.
//
//   GET                         -> 200 { available: true }   the native app shows its password field
//                                  404                        off (no REVIEWER_LOGIN_EMAIL, or past REVIEWER_LOGIN_UNTIL)
//   POST { email, password }    -> 200 { ok, session, athleteId, … }  same body as the 6-digit code
//                                  401 { error: 'invalid-credentials' } wrong address OR wrong password
//                                  429 { error: 'locked' | 'too-many' } lockout / per-IP limiter
//                                  403 { error: 'not-allowed' }  right password, row isn't an approved test runner
//                                  404                            off
//
// No account is ever created. No mc_device cookie (it would outlive a password change).

const MAX_BODY_BYTES = 2_048;
/** Per instance: a person types a password a few times; 10 per 15 min stops a script hard. */
const allowFromIp = createRateLimiter(10, 15 * 60_000);

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export function GET() {
  if (!reviewerLoginConfig()) return json({ error: 'Not found' }, 404);
  return json({ available: true });
}

type Db = ReturnType<typeof createServerClient>;

function depsFor(supabase: Db, headers: Headers): ReviewerDeps {
  return {
    async countFailures(email, sinceIso, ip) {
      let q = supabase.from('login_codes').select('id', { count: 'exact', head: true }).eq('email', email).gte('created_at', sinceIso);
      q = ip ? q.eq('code_hash', `${REVIEWER_FAIL_PREFIX}${ip}`) : q.like('code_hash', `${REVIEWER_FAIL_PREFIX}%`);
      const { count, error } = await q;
      if (error) {
        console.error('[auth/reviewer] lockout read failed:', errorCode(error));
        return null;
      }
      return count ?? 0;
    },
    async recordFailure(email, ip) {
      // Unusable as a code: the hash is not an HMAC, it is already expired and its tries are spent.
      const { error } = await supabase.from('login_codes').insert({
        email, code_hash: `${REVIEWER_FAIL_PREFIX}${ip}`, expires_at: new Date().toISOString(), attempts: MAX_ATTEMPTS,
      });
      if (error) console.error('[auth/reviewer] lockout write failed:', errorCode(error));
    },
    async clearFailures(email) {
      await supabase.from('login_codes').delete().eq('email', email).like('code_hash', `${REVIEWER_FAIL_PREFIX}%`);
    },
    async checkPassword(email, password): Promise<PasswordCheck> {
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      if (!url || !anon) return 'unavailable';
      const client = createClient(url, anon, { auth: { autoRefreshToken: false, persistSession: false } });
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (data?.session) {
        // Only the yes/no was wanted: revoke this one session (service role, scope local); the
        // session the app gets comes from mintMemberSession.
        const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (service) {
          const admin = createClient(url, service, { auth: { autoRefreshToken: false, persistSession: false } });
          await admin.auth.admin.signOut(data.session.access_token, 'local').catch(() => undefined);
        }
        return 'ok';
      }
      if (error && (error.status === 400 || error.status === 401 || /invalid/i.test(error.message))) return 'wrong';
      if (error) console.error('[auth/reviewer] password check failed:', errorCode(error));
      return 'unavailable';
    },
    async loadRow(email) {
      const { data, error } = await supabase
        .from('athletes')
        .select('id, email, name, group_id, status, approved, role, extra_roles, is_super_user, is_test_account, is_academy')
        .eq('email', email)
        .limit(2);
      if (error) {
        console.error('[auth/reviewer] row read failed:', errorCode(error));
        return null;
      }
      // Two rows on one address is not a state this door should guess its way through.
      const rows = (data || []) as ReviewerRow[];
      return rows.length === 1 ? rows[0] : null;
    },
    async mint(row) {
      return mintMemberSession(supabase, row, { way: 'reviewer', headers });
    },
    audit(line) {
      console.info('[auth/reviewer]', JSON.stringify(line));
    },
  };
}

export async function POST(request: Request) {
  const config = reviewerLoginConfig();
  if (!config) return json({ error: 'Not found' }, 404);
  if (!allowFromIp(clientIp(request.headers))) return json({ error: 'too-many' }, 429);

  const read = await readCappedJson(request, MAX_BODY_BYTES);
  if (!read.ok) return json({ error: read.reason === 'too_large' ? 'too-large' : 'bad-body' }, read.reason === 'too_large' ? 413 : 400);
  const body = (read.body && typeof read.body === 'object' ? read.body : {}) as Record<string, unknown>;

  try {
    const result = await reviewerSignIn(
      config,
      { email: body.email, password: body.password, ip: clientIp(request.headers) },
      depsFor(createServerClient(), request.headers),
    );
    return json(result.body, result.status);
  } catch (err) {
    console.error('[auth/reviewer] failed:', errorCode(err));
    return json({ error: 'failed' }, 500);
  }
}
