import { errorWord } from '@/lib/errors/swallowed';
import { NextRequest, NextResponse } from 'next/server';
import { createHash, timingSafeEqual } from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@/lib/supabase/server';
import { createSyntheticSession } from '@/lib/auth/synthetic-session';
import { isClosedRow } from '@/lib/auth/closed-row';
import { DEVICE_COOKIE, DEVICE_COOKIE_OPTIONS, signDeviceToken } from '@/lib/auth/device-token';
import { sharedPasswordClosed } from '@/lib/auth/shared-password';
import { clearAttempts, isThrottled, recordFailedAttempt } from '@/lib/auth/password-login-throttle';

// Throttle: lib/auth/password-login-throttle.ts (per email + global, ROLE-AUDIT S13).

const digest = (v: string) => createHash('sha256').update(v, 'utf8').digest();
/** Constant time on equal-length digests: the compare time says nothing about the password. */
function samePassword(given: unknown, expected: string): boolean {
  return timingSafeEqual(digest(String(given)), digest(expected));
}

/** One answer for a wrong password and for a right one that is closed: they cannot be told apart. */
const wrong = () => NextResponse.json({ error: 'Invalid credentials' }, { status: 401 });

export async function POST(req: NextRequest) {
  try {
    const { email, password } = await req.json();

    if (!email || !password) {
      return NextResponse.json({ error: 'Email and password required' }, { status: 400 });
    }

    const normalizedEmail = String(email).toLowerCase();
    if (isThrottled(normalizedEmail)) {
      return NextResponse.json({ error: 'Too many attempts. Try again later.' }, { status: 429 });
    }

    const adminPassword = process.env.ADMIN_PASSWORD;
    if (!adminPassword) {
      return NextResponse.json({ error: 'Admin login not configured' }, { status: 500 });
    }

    if (!samePassword(password, adminPassword)) {
      recordFailedAttempt(normalizedEmail);
      return wrong();
    }

    // Verify user exists and has admin/coach role
    const supabase = createServerClient();
    // The switch is read beside the member, so it adds no wait.
    const [{ data: athlete }, closed] = await Promise.all([
      supabase
        .from('athletes')
        .select('id, email, name, role, group_id, status')
        .eq('email', email.toLowerCase())
        .maybeSingle(),
      sharedPasswordClosed(supabase as never),
    ]);
    // Closed (`staff_shared_password_closed`): the right one is a wrong one, in the answer and in the count of tries.
    if (closed) {
      recordFailedAttempt(normalizedEmail);
      return wrong();
    }
    clearAttempts(normalizedEmail);

    if (!athlete) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    if ((athlete.role !== 'admin' && athlete.role !== 'coach') || isClosedRow(athlete)) {
      return NextResponse.json({ error: 'Not authorized as admin' }, { status: 403 });
    }

    // Mint a real Supabase session for this staff account.
    //
    // This login used to hand back nothing but a flag the client wrote to
    // localStorage as `admin_session`, which meant "staff" existed in the
    // browser but not on the server: every route gated by requireSession
    // (/api/plans, POST /api/program-weeks) rejected this login path while the
    // UI still rendered its buttons. Same machinery as the Strava callback.
    const authClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const authResult = await createSyntheticSession(authClient, athlete.email!.toLowerCase(), {
      athlete_id: athlete.id,
      name: athlete.name,
    }, { way: 'staff_password', headers: req.headers });
    if (authResult.error || !authResult.session) {
      console.error('admin login session mint failed:', errorWord(authResult.error));
      return NextResponse.json({ error: 'Could not establish session' }, { status: 500 });
    }

    // ROLE-AUDIT S13: who used the shared password, in the function log (no secret, no token).
    console.warn('[admin-login] password login', { athleteId: athlete.id, role: athlete.role });

    const response = NextResponse.json({
      success: true,
      email: athlete.email,
      name: athlete.name,
      role: athlete.role,
      athleteId: athlete.id,
      groupId: athlete.group_id,
      session: authResult.session,
    });

    const deviceToken = signDeviceToken(athlete.email!);
    if (deviceToken) response.cookies.set(DEVICE_COOKIE, deviceToken, DEVICE_COOKIE_OPTIONS);
    return response;
  } catch (error) {
    return NextResponse.json({ error: 'Login failed' }, { status: 500 });
  }
}
