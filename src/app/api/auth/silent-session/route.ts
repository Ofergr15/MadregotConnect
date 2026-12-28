import { errorCode, errorWord } from '@/lib/errors/swallowed';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@/lib/supabase/server';
import { createSyntheticSession } from '@/lib/auth/synthetic-session';
import { openRememberedBrowser } from '@/lib/auth/sign-in-record';
import { isClosedRow } from '@/lib/auth/closed-row';
import { exactlyAt, rowsAtAddress } from '@/lib/db/exact-address';
import { escapeLike, quoteFilterValue } from '@/lib/db/like';
import {
  pickAthleteRow,
  stravaIdFromAuthEmail,
  type IdentityRow,
} from '@/lib/auth/athlete-identity';
import {
  DEVICE_COOKIE,
  DEVICE_COOKIE_OPTIONS,
  readDeviceToken,
  signDeviceToken,
} from '@/lib/auth/device-token';

function adminClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
}

// POST /api/auth/silent-session — mints a fresh Supabase session for a browser
// that already completed a real login but has since lost its session.
//
// The feed's Supabase-JWT requirement (see feed-client.ts's authHeaders) was
// designed around the assumption every account keeps a live session — but
// createSyntheticSession only ever runs once, at the Strava OAuth callback.
// Everything else in the app runs on the localStorage athlete_id/coach_email
// identity, which never expires — so an athlete who doesn't touch the social
// feed for a while quietly loses their ONLY Supabase session with no path
// back except reconnecting Strava. This route gives feed-client.ts a way to
// silently re-mint one, the same self-heal philosophy already used for the
// app-icon badge count (see dashboard/layout.tsx) applied to auth instead.
//
// The identity comes from the signed httpOnly device cookie, NEVER from the
// request body. This route used to take an email and return real access and
// refresh tokens for it after only checking the address existed in `athletes`,
// which made knowing any member's email sufficient to take over their account —
// and, since staff are athletes rows too, to clear every requireSession gate in
// the app. It also answered "unknown_email" for addresses it didn't recognise,
// confirming membership to anyone who asked.
export async function POST(request: NextRequest) {
  try {
    // The one cookie-authenticated route. SameSite=Lax already keeps the cookie off cross-site
    // POSTs; this refuses a browser request from another site outright (defence in depth).
    // Native and same-origin callers send no Origin or a matching one.
    const origin = request.headers.get('origin');
    if (origin) {
      let sameHost = false;
      try { sameHost = new URL(origin).host === request.nextUrl.host; } catch { /* malformed → refuse */ }
      if (!sameHost) return NextResponse.json({ error: 'forbidden_origin' }, { status: 403 });
    }
    const email = readDeviceToken(request.cookies.get(DEVICE_COOKIE)?.value);
    if (!email) {
      // No proof this browser ever logged in. The caller falls back to a real
      // login; deliberately says nothing about whether any address is a member.
      return NextResponse.json({ error: 'no_device_token' }, { status: 401 });
    }

    // The cookie is long-lived, so re-check the account still exists and is not
    // deactivated — a token issued a year ago must not outlive the membership.
    //
    // Resolved exactly the way a real login resolves (see athlete-identity), for
    // two reasons: a cookie holding a synthetic strava_<id>@… address has to reach
    // the member's real row rather than whichever row owns that address, and this
    // read used .maybeSingle(), which ERRORS when two rows share an email — so a
    // duplicated athlete was told their device had never logged in, and had their
    // device cookie deleted for good measure.
    const stravaId = stravaIdFromAuthEmail(email);
    const supabase = createServerClient();
    const remembered = openRememberedBrowser(supabase);   // read beside the member, asked below
    const query = supabase
      .from('athletes')
      .select('id, name, email, role, status, created_at, strava_athlete_id, strava_auth, garmin_auth');
    // Exactly this address: `_` and `*` are wildcards and legal email characters, so an
    // address containing one matched more rows than its owner's.
    const { data: rows, error: unread } = await (stravaId
      ? query.or(`email.ilike.${quoteFilterValue(escapeLike(email))},strava_athlete_id.eq.${stravaId}`)
      : rowsAtAddress<IdentityRow>(query, 'email', email));
    // Not read is not "never signed in": the cookie stays, and the next try can succeed.
    if (unread) {
      console.error('silent-session: member not read:', unread.code ?? '');
      return NextResponse.json({ error: 'silent_session_failed', code: 'auth_unavailable' }, { status: 503 });
    }
    const found = (rows || []) as unknown as IdentityRow[];
    const athlete = pickAthleteRow(stravaId
      ? found.filter((r) => Number(r.strava_athlete_id) === stravaId || exactlyAt([r], 'email', email).length > 0)
      : found, stravaId);
    // Removed by staff: same answer as a device that never signed in, and the cookie goes. The
    // browser falls back to the sign-in screen, which refuses them and says why.
    if (!athlete || isClosedRow(athlete, email)) {
      const gone = NextResponse.json({ error: 'no_device_token' }, { status: 401 });
      gone.cookies.delete(DEVICE_COOKIE);
      return gone;
    }

    // `staff_old_browser_refused` (off = 'open', always). The cookie stays: with the switch off again it works as before.
    const may = await remembered(athlete.id);
    if (may === 'unread') return NextResponse.json({ error: 'silent_session_failed', code: 'auth_unavailable' }, { status: 503 });
    if (may === 'refused') return NextResponse.json({ error: 'no_device_token' }, { status: 401 });

    // Refresh the session's metadata every time. createSyntheticSession merges it
    // onto the auth user, so a stale athlete_id written by an older login would
    // otherwise be carried forward for as long as the account exists.
    const result = await createSyntheticSession(adminClient(), email, {
      athlete_id: athlete.id,
      ...(athlete.strava_athlete_id ? { strava_athlete_id: athlete.strava_athlete_id } : {}),
      ...(athlete.name ? { name: athlete.name } : {}),
    }, { way: 'remembered_browser', headers: request.headers });
    if (result.error || !result.session) {
      console.error('silent-session failed:', errorWord(result.error));
      return NextResponse.json({ error: result.error || 'session_create_failed' }, { status: 500 });
    }

    const response = NextResponse.json({ session: result.session });
    // Slide the expiry so an actively-used browser never has to log in again.
    const refreshed = signDeviceToken(email);
    if (refreshed) response.cookies.set(DEVICE_COOKIE, refreshed, DEVICE_COOKIE_OPTIONS);
    return response;
  } catch (err) {
    console.error('silent-session failed:', errorCode(err));
    return NextResponse.json({ error: 'silent_session_failed' }, { status: 500 });
  }
}
