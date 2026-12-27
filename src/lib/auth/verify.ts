/**
 * Server-side JWT verification for photo routes.
 *
 * These are the only routes in the app that do real server-side auth. Everything
 * else uses service-role and trusts caller-supplied identity. Photo routes need
 * real auth because "athletes see only their own photos" must hold against direct
 * curl calls, not just the UI.
 *
 * Pattern: read Authorization: Bearer <token>, validate it via supabase.auth.getUser()
 * (which verifies the JWT signature server-side), then resolve athletes.role + id
 * by email using the service-role client.
 */

import { createClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { rowsAtAddress } from '@/lib/db/exact-address';
import { requireSession } from '@/lib/auth-session';
import { VIEW_AS_HEADER } from '@/lib/auth/view-as';
import { isClosedRow } from '@/lib/auth/closed-row';

export interface VerifiedUser {
  email: string;
  athleteId: string;
  role: string;
}

const STAFF_ROLES = ['admin', 'coach', 'academy_coach'] as const;

export function isStaff(role: string): boolean {
  return (STAFF_ROLES as readonly string[]).includes(role);
}

/**
 * Verifies the Authorization: Bearer token in the request and returns the
 * resolved user, or null if authentication fails.
 */
export async function verifyRequest(req: NextRequest): Promise<VerifiedUser | null> {
  // An admin viewing as a member (lib/auth/view-as.ts): requireSession is the one
  // place that decides whether the header counts and refuses writes, so a photo
  // GET answers as the viewed member instead of as the admin.
  if (req.headers.get(VIEW_AS_HEADER)) return verifyThroughSession(req);
  // The new-phone step of staff is asked in requireSession only.
  if (process.env.STAFF_PHONE_STEP === 'on') return verifyThroughSession(req);
  try {
    const auth = req.headers.get('Authorization');
    if (!auth?.startsWith('Bearer ')) return null;
    const token = auth.slice(7);

    // Validate the JWT against the Supabase anon client — this is what actually
    // checks the signature. The anon client (not service-role) is required here.
    const anonClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } }
    );
    const { data: { user }, error } = await anonClient.auth.getUser(token);
    if (error || !user?.email) return null;

    const email = user.email.toLowerCase();

    // Resolve the athlete record to get our app-level id + role
    const supabase = createServerClient();
    // Exactly this address: `_` and `*` are wildcards AND legal characters in an
    // email, so `first_last@x.com` also matched `firstXlast@x.com` — a
    // cross-account resolution, silently.
    const { data: found, error: athleteErr } = await rowsAtAddress(
      supabase.from('athletes').select('id, email, role, status, approved, is_super_user'), 'email', email);

    // Two rows on one address: nobody can say which, so nobody.
    if (athleteErr || found.length !== 1) return null;
    const athlete = found[0];
    // Owner rule 2026-12-02: an unapproved runner is not in the app, here as in
    // requireSession (lib/auth/approval-gate.ts). Staff and super users never are.
    const row = athlete as { id: string; role: string; status?: string | null; approved?: boolean | null; is_super_user?: boolean | null };
    // Removed by staff: nobody here, whatever role the row still says.
    if (isClosedRow(row, email)) return null;
    if (row.approved === false && !isStaff(row.role) && row.is_super_user !== true) return null;

    return { email, athleteId: row.id, role: row.role };
  } catch {
    return null;
  }
}

async function verifyThroughSession(req: NextRequest): Promise<VerifiedUser | null> {
  const result = await requireSession(req);
  if (!result.ok) return null;
  const { athleteId, athleteEmail, email, role } = result.user;
  if (!athleteId) return null;
  return { email: (athleteEmail ?? email).toLowerCase(), athleteId, role };
}
