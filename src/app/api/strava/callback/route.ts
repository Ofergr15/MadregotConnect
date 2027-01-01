import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { callbackQueryShape } from '@/lib/auth/login-error';
import { NATIVE_STRAVA_RETURN } from '@/lib/data-sources/native';
import { afterStravaConnect } from '@/lib/data-sources/after-connect';
import { clearConnectFailure, connectFailureCode, noteStravaConnectFailure, type ConnectFailureCode } from '@/lib/data-sources/connect-failure';
import { randomUUID } from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@/lib/supabase/server';
import { encrypt } from '@/lib/encryption';
import { isFeatureEnabled } from '@/lib/features/server';
import { COACH_ID } from '@/lib/constants';
import { resolveAppOrigin, stravaAuthEmail } from '@/lib/strava/client';
import { stravaOAuthFetch } from '@/lib/outbound/strava-gateway';
import { keepOrTakeStravaPhoto, pickStravaPhoto } from '@/lib/strava/avatar-refresh';
import { createSyntheticSession } from '@/lib/auth/synthetic-session';
import { clearLinkReturn, consumeLinkState, linkAskedBy, readLinkReturn, reserveLinkState, verifyLinkState } from '@/lib/strava/link-state';
import {
  duplicatesToFold,
  isSyntheticAuthEmail,
  matchAthleteByName,
  matchAthleteByNameKey,
  matchRealRowByName,
  pickAthleteRow,
  stravaDisplayNameOf,
  type IdentityRow,
} from '@/lib/auth/athlete-identity';
import {
  isPlaceholderRosterName,
  normalizeDisplayName,
  rosterNameFromProvider,
} from '@/lib/names/latin';
import { ownLinkToKeep } from '@/lib/strava/whose';
import { mergeAthleteRows } from '@/lib/auth/merge-athletes';
import { rightsNow, rowGivesMore } from '@/lib/auth/row-powers';
import { inviteTokenSpent } from '@/lib/auth/invite-token';
import { HANDOFF_TTL_MS, parseLoginState } from '@/lib/auth/login-handoff';
import { releaseStravaFromDeleted } from '@/lib/account/release-strava';
import { askStravaStays, whileSame, type StravaAsked } from '@/lib/account/email-added';
import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { NOT_REMOVED, wroteNothing } from '@/lib/auth/account-inactive';
import { keepsPause } from '@/lib/auth/pause';
import { isClosedRow } from '@/lib/auth/closed-row';
import { queuePendingStravaSignup } from '@/lib/signup-queue';
import { signupFlowSwitches } from '@/lib/join/signup-flow-server';
import { deviceFromUa, recordOnbEvent } from '@/lib/onboarding/events';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Everything pickAthleteRow ranks on. garmin_auth and strava_auth are read as
// presence only — they are OAuth credentials and must not leave this route.
const ATHLETE_MATCH_COLUMNS =
  'id, name, email, role, status, approved, created_at, strava_athlete_id, strava_auth, garmin_auth';

type TokenPayload = {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  athlete?: {
    id: number;
    firstname?: string;
    lastname?: string;
    profile?: string;
    profile_medium?: string;
  };
};

function adminClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
}

async function exchangeCode(code: string): Promise<TokenPayload> {
  const clientId = process.env.STRAVA_CLIENT_ID!;
  const clientSecret = process.env.STRAVA_CLIENT_SECRET!;
  const tokenRes = await stravaOAuthFetch('oauth_exchange', 'token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
    }),
  });
  if (!tokenRes.ok) {
    throw Object.assign(new Error(`token_failed:${await tokenRes.text()}`), { status: tokenRes.status });
  }
  return tokenRes.json();
}

/** Why a code exchange failed, as a code. Strava names the spent or invented code `AuthorizationCode … invalid`. */
function exchangeFailureCode(err: unknown): ConnectFailureCode {
  const e = err as { status?: number; message?: string } | null;
  return connectFailureCode(e?.status, /AuthorizationCode/.test(e?.message ?? '') && /"invalid"/.test(e?.message ?? ''));
}

/** A failed LINK leaves its time and code on the member the signed state names. Logins name nobody. Never throws. */
async function noteLinkFailure(athleteId: string | null, code: ConnectFailureCode): Promise<void> {
  if (!athleteId) return;
  try { await noteStravaConnectFailure(createServerClient(), athleteId, code); } catch { /* the connect answers as before */ }
}

/**
 * Strava OAuth callback.
 * - state=login → upsert athlete, create Supabase session, → /auth/resolve
 * - state=<athleteId> → link tokens onto existing athlete (coach tooling)
 *
 * Activity import deliberately does not run here. It can take tens of seconds,
 * so the dashboard starts it after the browser session is established.
 */
export async function GET(request: Request) {
  const debugId = randomUUID().slice(0, 8);
  const { searchParams } = new URL(request.url);
  const code = searchParams.get('code');
  const state = searchParams.get('state');
  // 'login' | 'login:<challenge>' | 'join:<inviteToken>' | '<athleteId>'. The
  // challenge means the login began in a standalone PWA, which cannot see a
  // session established here — park it in login_handoffs and let the app collect
  // it instead.
  const { isLogin, challenge, joinToken } = parseLoginState(state);
  // A connect started from the native app (/api/me/data-sources/strava, self-only) is an
  // ordinary SIGNED link state whose reservation says return 'app': same verification and
  // link write as below, then back to the app's scheme instead of a web page. Read before
  // anything else (a valid signature costs one DB read) so even a cancel returns to the app.
  let fromApp = false;
  /** The connection is written: whatever throws afterwards, the app is told that it is connected. */
  let saved = false;
  if (!isLogin && !joinToken && verifyLinkState(state)) {
    try { fromApp = (await readLinkReturn(createServerClient(), state)) === 'app'; } catch { /* web page then */ }
  }
  // Localhost stays local even if .env still points at production.
  // Behind a Cloudflare tunnel (non-localhost host), prefer NEXT_PUBLIC_APP_URL.
  const origin = resolveAppOrigin(request);
  const supabaseHost = process.env.NEXT_PUBLIC_SUPABASE_URL
    ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).host
    : 'missing';

  // `state` is logged by its kind only: it can carry an invite token.
  const query = callbackQueryShape(searchParams);
  console.info(`[auth-debug:${debugId}] callback:start`, {
    stateKind: joinToken ? 'join' : challenge ? 'login:pwa' : isLogin ? 'login' : state ? 'link' : null,
    hasCode: !!code,
    queryKeys: query.keys,
    stravaError: query.error,
    userAgent: (request.headers.get('user-agent') || '').slice(0, 160),
    origin,
    supabaseHost,
  });

  // Strava sends the member back with ?error=access_denied when they press
  // Cancel on its authorize page. That is a choice, not a failure (#83).
  if (query.error) {
    console.info(`[auth-debug:${debugId}] callback:strava_error`, { error: query.error });
    const reason = query.error === 'access_denied' ? 'denied' : 'missing_params';
    if (!isLogin && !joinToken) await noteLinkFailure(verifyLinkState(state), reason === 'denied' ? 'cancelled' : 'refused');
    if (fromApp) return NextResponse.redirect(`${NATIVE_STRAVA_RETURN}?result=${reason}`);
    return NextResponse.redirect(new URL(`/?strava=error&reason=${reason}&debug=${debugId}`, origin));
  }
  if (!code || !state) {
    console.error(`[auth-debug:${debugId}] callback:missing_params`);
    return NextResponse.redirect(new URL(`/?strava=error&reason=missing_params&debug=${debugId}`, origin));
  }
  if (!process.env.STRAVA_CLIENT_ID || !process.env.STRAVA_CLIENT_SECRET) {
    console.error(`[auth-debug:${debugId}] callback:not_configured`);
    return NextResponse.redirect(new URL('/?strava=error&reason=not_configured', origin));
  }

  // Link mode (neither login nor join): only a state this server signed for one
  // athlete in the last 10 minutes (lib/strava/link-state.ts). Checked BEFORE the
  // code is exchanged, so a forged or bare-id state never reaches Strava's token
  // endpoint or any write.
  // Signature and expiry first (no DB), then the one-use reservation (one DELETE).
  // Where a link-mode answer lands. The profile unless a coach started it (recorded with
  // the reservation): a replayed, expired, forged or missing state has no trusted origin,
  // and the profile is the one screen every role has that also says how it went.
  let linkBack = '/dashboard/profile?tab=datasource';
  let linkAthleteId: string | null = null;
  if (!isLogin && !joinToken) {
    const signedLinkId = verifyLinkState(state);
    // Where to send them back: their profile when they started it, else the athletes page.
    // Only for a state whose signature checks out — a forged one costs no DB read.
    if (signedLinkId) {
      try {
        if ((await readLinkReturn(createServerClient(), state)) === 'athletes') linkBack = '/dashboard/athletes';
      } catch { /* the profile, then; the reservation below still decides */ }
    }
    let consumed: 'ok' | 'not_found' | 'error' = 'not_found';
    if (signedLinkId) {
      try {
        consumed = await consumeLinkState(createServerClient(), state, signedLinkId);
      } catch {
        consumed = 'error';
      }
    }
    // The hint goes once the state is settled — used ('ok') or dead ('not_found'). On a store
    // error the reservation may still stand, so the hint stays for the retry.
    if (signedLinkId && consumed !== 'error') {
      try { await clearLinkReturn(createServerClient(), state); } catch { /* expires */ }
    }
    if (consumed !== 'ok') {
      // Fail closed either way; the reason tells a store outage from a bad state.
      const reason = consumed === 'error' ? 'link_unavailable' : 'bad_state';
      console.warn(`[auth-debug:${debugId}] callback:link_state_rejected`, { reason, signed: !!signedLinkId });
      if (fromApp) return NextResponse.redirect(`${NATIVE_STRAVA_RETURN}?result=error`);
      return NextResponse.redirect(new URL(`${linkBack}${linkBack.includes('?') ? '&' : '?'}strava=error&reason=${reason}`, origin));
    }
    linkAthleteId = signedLinkId;
  }

  // Set once the reason is on the row, so the catch-all below does not write over it.
  let noted = false;
  /** Where it was, for the catch-all's line. */
  let step = 'exchange';
  try {
    let tokenData: TokenPayload;
    try {
      tokenData = await exchangeCode(code);
    } catch (exchangeErr: any) {
      // A spent code means this callback fired twice and the FIRST one already
      // minted the session — so hand the browser to /auth/resolve with no
      // fragment and let it pick that session up. If there wasn't one, resolve
      // bounces to /?strava=error&reason=session_failed, which the landing page
      // explains.
      //
      // What this replaces tried to identify the user by "the strava athlete
      // updated in the last minute" — a query against athletes.updated_at, a
      // column that does not exist in production, so it errored (the error was
      // discarded) and the recovery never once ran. Which is just as well: it was
      // not scoped to this user, so two members logging in within the same minute
      // could have been handed each other's session.
      const isInvalidCode =
        typeof exchangeErr?.message === 'string' && exchangeErr.message.includes('"invalid"');
      if (isInvalidCode && isLogin) {
        console.info(`[auth-debug:${debugId}] callback:duplicate_code`);
        return NextResponse.redirect(`${origin}/auth/resolve`);
      }
      // Link mode: nothing was written yet, so put the reservation back and let the
      // member retry this same callback (a transient Strava failure). An invalid code
      // cannot succeed on a retry, so it is not restored.
      if (linkAthleteId && !isInvalidCode) {
        // With the screen it was started from (its hint was cleared when the state was used).
        const back = fromApp ? 'app' : linkBack === '/dashboard/athletes' ? 'athletes' : 'profile';
        try { await reserveLinkState(createServerClient(), state, linkAthleteId, back); } catch { /* retry from the app */ }
      }
      await noteLinkFailure(linkAthleteId, exchangeFailureCode(exchangeErr));
      noted = true;
      throw exchangeErr;
    }
    step = 'identity';
    const stravaId = tokenData.athlete?.id;
    console.info(`[auth-debug:${debugId}] callback:code_exchanged`, {
      hasAccessToken: !!tokenData.access_token,
      hasRefreshToken: !!tokenData.refresh_token,
      hasAthlete: !!stravaId,
    });
    if (!stravaId) {
      console.error(`[auth-debug:${debugId}] callback:no_athlete`);
      await noteLinkFailure(linkAthleteId, 'refused');
      if (fromApp) return NextResponse.redirect(`${NATIVE_STRAVA_RETURN}?result=error`);
      return NextResponse.redirect(new URL('/?strava=error&reason=no_athlete', origin));
    }

    const stravaAuth = {
      access_token: tokenData.access_token,
      refresh_token: tokenData.refresh_token,
      expires_at: tokenData.expires_at,
      athlete_id: stravaId,
    };
    const encrypted = encrypt(stravaAuth);
    // What Strava itself calls this person, or null when it says nothing usable —
    // see stravaDisplayNameOf for why null and not a placeholder.
    const stravaDisplayName = stravaDisplayNameOf(tokenData.athlete);
    // Normalised here so the one path that cannot ask — a brand-new signup, who is
    // not in the app yet — at least stores a tidy name. A Hebrew Strava profile
    // still lands as Hebrew on that row: there is nobody to ask yet, and a real
    // name beats "Strava 12345". The coach sees it in the approval queue.
    const name = normalizeDisplayName(stravaDisplayName) || `Strava ${stravaId}`;
    const email = stravaAuthEmail(stravaId);

    // ── Invite mode: the Strava step of /join/{token} ─────────────────────────
    //
    // Separate from login mode on purpose. Login mode has to GUESS who came back,
    // and for a just-approved member it guesses wrong in the worst way: it matches
    // on strava_athlete_id (still NULL), then the synthetic Strava address (not
    // their real one), then an exact name match against the ACTIVE roster — while
    // their row is `invited` and still carries the placeholder name derived from
    // their email address. All three miss, so login mode INSERTS A SECOND ROW,
    // auto-approved, and the row holding their group assignment is orphaned. That
    // is where every production duplicate came from (see the login branch below).
    //
    // Here there is nothing to guess: the invite token names exactly one row.
    if (joinToken) {
      step = 'invite';
      const admin = adminClient();
      const { data: invited, error: inviteErr } = await admin
        .from('athletes')
        .select('id, email, name, approved, status, garmin_auth')
        .eq('invite_token', joinToken)
        .maybeSingle();

      if (inviteErr) {
        console.error(`[auth-debug:${debugId}] callback:invite_lookup_failed`, errorCode(inviteErr));
        return NextResponse.redirect(new URL('/?strava=error&reason=lookup_failed', origin));
      }
      if (!invited) {
        // A token that no longer resolves — revoked, or already superseded. Send
        // them back to the join page, which explains an invalid link properly.
        console.error(`[auth-debug:${debugId}] callback:invite_not_found`);
        return NextResponse.redirect(new URL(`/join/${joinToken}?strava=invalid`, origin));
      }
      // Removed by staff: their old link is a dead link. Nothing merged, stored or signed in.
      if (invited.status === 'removed') {
        console.info(`[auth-debug:${debugId}] callback:invite_removed`, { athleteId: invited.id });
        return NextResponse.redirect(new URL(`/join/${joinToken}?strava=invalid`, origin));
      }

      // This branch writes a Strava account onto the row AND opens a session for it, so an old
      // link plus anybody's Strava was the member's whole account. Once they have signed in the
      // link is spent: nothing is merged, written or minted, and /join sends them on to the
      // code sign-in. Throws (-> the generic error) when it cannot be checked.
      if (await inviteTokenSpent(admin, invited.id)) {
        console.warn(`[auth-debug:${debugId}] callback:invite_spent`, { athleteId: invited.id });
        return NextResponse.redirect(new URL(`/join/${joinToken}?strava=code`, origin));
      }

      // This row gives staff rights (by its address, a mark or a role), and staff who added the person hold the
      // link too: no session, and no Strava on the row either (the next Strava sign-in would open it). They come
      // in with a code to the address on the row. Throws like the check above.
      if (await rowGivesMore(admin, invited.id, null)) {
        console.warn(`[auth-debug:${debugId}] callback:invite_row_has_powers`, { athleteId: invited.id });
        // The same word as a spent link: the page says to use a code, not why.
        return NextResponse.redirect(new URL(`/join/${joinToken}?strava=code`, origin));
      }

      // strava_athlete_id is UNIQUE (migration 053), so if this Strava account
      // already sits on a DIFFERENT row the update below fails on the constraint
      // and no amount of retrying will change that. It has one likely cause and
      // it is expected during a rollout: they signed in with Strava from the
      // landing page before opening the emailed link, and login mode — which has
      // to guess who came back — could not recognise an `invited` row carrying a
      // placeholder name, so it created a duplicate. Both rows are real, one has
      // their group and one has their Strava; merging them is migration 080's job,
      // not a redirect handler's. Say so plainly instead of failing blankly.
      const { data: clash } = await admin
        .from('athletes')
        .select('id, email')
        .eq('strava_athlete_id', stravaId)
        .neq('id', invited.id)
        .maybeSingle();
      // Held by the row of an account that was deleted: free it, and there is no clash.
      const freed = clash && hasDeletedAddress(clash) ? await releaseStravaFromDeleted(admin, stravaId) : 'none';
      if (clash && freed !== 'released') {
        // The likely cause is known and now repairable on the spot: they pressed
        // "sign in with Strava" on the landing page before opening this link, and
        // login mode created a shell for them. The invite token names the real row
        // with certainty, so fold the shell into it and carry on — this used to
        // dead-end at "?strava=duplicate", which asked the member to wait for
        // somebody to hand-run a migration.
        const folded = await mergeAthleteRows(admin, {
          duplicateId: clash.id,
          realId: invited.id,
          reason: 'strava-invite-reconcile',
        });
        console.info(`[auth-debug:${debugId}] callback:invite_strava_taken`, {
          athleteId: invited.id,
          heldBy: clash.id,
          merged: folded.merged,
          error: folded.error ? folded.stop ?? 'not_merged' : null,
        });
        // Not merged means the clashing row holds a real email address — two
        // genuine accounts, which only a human may join. strava_athlete_id is
        // UNIQUE, so the update below would fail; say so instead.
        if (!folded.merged) {
          return NextResponse.redirect(new URL(`/join/${joinToken}?strava=duplicate`, origin));
        }
      }

      const invitedRosterName = rosterNameFromProvider(
        stravaDisplayName,
        invited.name,
        isPlaceholderRosterName(invited.name, invited.email),
      );
      const { data: linked, error: linkErr } = await admin
        .from('athletes')
        .update({
          // Same rule as login mode: Strava owns the name, unless taking it would
          // replace a Latin name with a non-Latin one (rosterNameFromProvider).
          // It matters more here than anywhere, because the row this token names is
          // still carrying placeholderNameFromEmail() — "grosfeldofer" out of an
          // address — until the member types something. This is the first moment
          // the app knows what they are actually called.
          ...(invitedRosterName ? { name: invitedRosterName } : {}),
          strava_auth: encrypted,
          strava_athlete_id: stravaId,
          strava_enabled: true,
          // Same rule as login mode: data_source decides which sync cron owns
          // this athlete, so it is only claimed when Strava is the sole source.
          // Someone who already had Garmin on file keeps being synced by Garmin —
          // and keeps receiving pushed workouts, which Strava cannot deliver.
          ...(invited.garmin_auth ? {} : { data_source: 'strava' }),
          // The approver already said yes; this is the athlete finishing up. The
          // `approved !== false` guard mirrors /api/athletes/connect exactly: an
          // explicitly unapproved row must not let itself in through this door.
          ...(invited.approved !== false && !(await keepsPause(admin, invited.status)) ? { status: 'active' } : {}),
          onboarding_status: 'strava_authed',
        })
        .eq('id', invited.id)
        .or(NOT_REMOVED)
        .select('id, status');
      if (!linkErr && wroteNothing(linked)) {
        return NextResponse.redirect(new URL(`/join/${joinToken}?strava=invalid`, origin));
      }
      if (linkErr) {
        console.error(`[auth-debug:${debugId}] callback:invite_link_failed`, errorCode(linkErr));
        return NextResponse.redirect(new URL(`/join/${joinToken}?strava=error`, origin));
      }

      await keepOrTakeStravaPhoto(admin, invited.id, tokenData.athlete ?? null);

      // Their REAL address, not the synthetic Strava one: resolve-role matches the
      // athlete row by email, and the whole point of this branch is that we know
      // which row it is. Minting on the synthetic address would create a second
      // identity pointing at nothing.
      const joinAuth = await createSyntheticSession(admin, invited.email, {
        strava_athlete_id: stravaId,
        athlete_id: invited.id,
        // Strava's spelling first, for the same reason the row above just took it.
        name: invitedRosterName || invited.name || name,
      }, { way: 'strava_join', headers: request.headers });
      if (joinAuth.error || !joinAuth.session) {
        console.error(`[auth-debug:${debugId}] callback:invite_session_failed`, joinAuth.error?.split(':')[0] ?? 'no_session');
        // The Strava link itself succeeded, so don't imply the whole thing failed.
        // They can sign in from the landing page and will now be matched on
        // strava_athlete_id, which this request just wrote.
        return NextResponse.redirect(new URL('/?strava=linked&reason=session_failed', origin));
      }

      const joinFragment = new URLSearchParams({
        access_token: joinAuth.session.access_token,
        refresh_token: joinAuth.session.refresh_token,
        expires_in: String(joinAuth.session.expires_in),
        token_type: joinAuth.session.token_type,
        type: 'strava',
        debug_id: debugId,
      });
      console.info(`[auth-debug:${debugId}] callback:invite_complete`, { athleteId: invited.id });
      // Straight to /auth/resolve, same as a login. It reads the role, stores the
      // athlete keys and lands them on /feed — where FirstRunTour picks them up,
      // since it fires for anyone with no `onboarding_tour_seen_at`. So finishing
      // the join hands them directly to the in-app guide with no extra wiring.
      await clearConnectFailure(admin, 'strava', invited.id);
      await recordOnbEvent({ step: 'strava_connected', athleteId: invited.id, device: deviceFromUa(request.headers.get('user-agent')), meta: { via: 'join' } });
      return NextResponse.redirect(`${origin}/auth/resolve#${joinFragment.toString()}`);
    }

    // ── Coach link mode ──────────────────────────────────────────────────────
    if (!isLogin) {
      step = 'link';
      // linkAthleteId was verified before the code exchange, above.
      if (!linkAthleteId) throw new Error('unreachable: link state not verified');
      const supabase = createServerClient();
      // Started for somebody else: checked again now, right before the write. The row may have been given rights
      // since, or the one who asked may have lost theirs. Not readable = not connected.
      const askedBy = linkAskedBy(state);
      if (askedBy !== linkAthleteId) {
        const more = await (async () => rowGivesMore(supabase, linkAthleteId, askedBy ? await rightsNow(supabase, askedBy) : null))().catch(() => null);
        if (more !== false) {
          console.warn(`[auth-debug:${debugId}] callback:link_not_allowed`, { athleteId: linkAthleteId, read: more !== null });
          if (fromApp) return NextResponse.redirect(`${NATIVE_STRAVA_RETURN}?result=error`);
          return NextResponse.redirect(new URL(`${linkBack}${linkBack.includes('?') ? '&' : '?'}strava=error&reason=${more ? 'not_allowed' : 'link_unavailable'}`, origin));
        }
      }
      // Whether Garmin is already connected decides one field below, so it is read
      // before the write rather than after.
      const { data: linkTarget } = await supabase
        .from('athletes')
        .select('garmin_auth, strava_athlete_id')
        .eq('id', linkAthleteId)
        .maybeSingle();
      // Another Strava account in place of the one on the row (lib/account/email-added). The same one again is no change.
      const onRow = linkTarget ? linkTarget.strava_athlete_id : 'not read';
      let asked: StravaAsked = { no: null };
      const refused = async (no: NonNullable<StravaAsked['no']>) => {
        await noteLinkFailure(linkAthleteId, 'save_failed');
        if (fromApp) return NextResponse.redirect(`${NATIVE_STRAVA_RETURN}?result=error${no.status === 409 ? `&reason=${no.body.code}` : ''}`);
        return NextResponse.redirect(new URL(`${linkBack}${linkBack.includes('?') ? '&' : '?'}strava=error&reason=${no.status === 409 ? no.body.code : 'link_unavailable'}`, origin));
      };
      if (onRow !== null && Number(onRow) !== Number(stravaId)) {
        asked = await askStravaStays(supabase as never, linkAthleteId);
        if (asked.no) return await refused(asked.no);
      }
      const link = () => whileSame(supabase
        .from('athletes')
        .update({
          // Kept inside the credential, so it goes when the connection goes (lib/strava/whose).
          strava_auth: askedBy === linkAthleteId ? encrypt({ ...stravaAuth, own_link_of: linkAthleteId }) : encrypted,
          strava_athlete_id: stravaId,
          strava_enabled: true,
          // Same rule the login path has always applied (see the adopt branch
          // below): data_source decides which sync cron owns this athlete, so
          // claiming it for Strava on a Garmin athlete points them at the weaker
          // copy of their own runs. Unconditional here, it mislabelled every
          // Garmin member who ever pressed "connect Strava" — Yosi Sabag was
          // data_source 'strava' with 1,247 Garmin runs and zero Strava ones.
          ...(linkTarget?.garmin_auth ? {} : { data_source: 'strava' }),
        })
        .eq('id', linkAthleteId)
        .or(NOT_REMOVED), asked)
        .select('id, status');
      let { data: linked, error } = await link();
      // The unique Strava id is on another row. Only when that is a deleted member's row is it freed, once.
      let onAnotherRow = false;   // a member's own row has it, and stays as it is
      if (error?.code === '23505') {
        const freed = await releaseStravaFromDeleted(supabase, stravaId);
        if (freed === 'released') ({ data: linked, error } = await link());
        onAnotherRow = freed !== 'error' && error?.code === '23505';
      }
      // The address changed since it was read: asked once more.
      if (!error && asked.email !== undefined && wroteNothing(linked)) {
        const { no } = await askStravaStays(supabase as never, linkAthleteId);
        if (no) return await refused(no);
      }
      // No row written: they were removed, and a removed member's row keeps no credential.
      if (error || wroteNothing(linked)) {
        console.error('Failed to save Strava auth:', errorCode(error));
        await noteLinkFailure(linkAthleteId, 'save_failed');
        // Says that it is taken, never by whom. Only to whoever just signed in to that Strava account.
        const taken = fromApp && onAnotherRow && (await isFeatureEnabled('native_strava_in_use', linkAthleteId).catch(() => false));
        if (fromApp) return NextResponse.redirect(`${NATIVE_STRAVA_RETURN}?result=error${taken ? '&reason=strava_in_use' : ''}`);
        return NextResponse.redirect(
          new URL(`${linkBack}${linkBack.includes('?') ? '&' : '?'}strava=error&reason=save_failed`, origin),
        );
      }
      noted = saved = true;   // saved: whatever throws after this is not a failed connect
      await clearConnectFailure(supabase, 'strava', linkAthleteId);
      await keepOrTakeStravaPhoto(supabase, linkAthleteId, tokenData.athlete ?? null);
      if (fromApp) {
        // Migration 192, best effort and separate: pre-migration this write fails
        // on the missing column and must not take the connect down with it.
        await supabase.from('athletes').update({ strava_connected_at: new Date().toISOString() }).eq('id', linkAthleteId);
        const { syncStarted } = afterStravaConnect(linkAthleteId);
        return NextResponse.redirect(`${NATIVE_STRAVA_RETURN}?result=connected&syncStarted=${syncStarted ? 1 : 0}`);
      }
      return NextResponse.redirect(new URL(`${linkBack}${linkBack.includes('?') ? '&' : '?'}strava=connected`, origin));
    }

    // ── Login mode ───────────────────────────────────────────────────────────
    step = 'login';
    const admin = adminClient();

    // Who in the club is this? Three ways in, in descending order of certainty:
    // the Strava athlete id, the synthetic address derived from it, and — only if
    // neither exists yet — an exact unique name match against the active roster.
    // The id-only lookup this replaces could not recognise a member on their
    // FIRST Strava login, because strava_athlete_id is written by a Strava login:
    // it was always NULL, so the callback inserted a second row for someone
    // already in the club. That is where all four production duplicates came from.
    // One read of the whole roster — 27 rows, and every match below needs it. The
    // comparisons run in JS because none of them are expressible in PostgREST:
    // case, whitespace, Unicode composition, and the consonant-skeleton match that
    // bridges a Hebrew roster name to a Latin Strava one.
    const { data: rosterRows, error: existingError } = await admin
      .from('athletes')
      .select(ATHLETE_MATCH_COLUMNS);
    if (existingError) {
      console.error('Strava login athlete lookup failed:', errorCode(existingError));
      return NextResponse.redirect(new URL('/?strava=error&reason=lookup_failed', origin));
    }
    let roster = (rosterRows || []) as unknown as IdentityRow[];

    // They deleted their account and came back: the old row still holds this Strava id. Free it and forget
    // the row, so this is an ordinary sign-in by somebody the club does not know: a new row, waiting for
    // approval. Somebody staff removed has their own address, and goes on exactly as before.
    const dead = roster.find((r) => Number(r.strava_athlete_id) === Number(stravaId) && hasDeletedAddress(r));
    if (dead) {
      const freed = await releaseStravaFromDeleted(admin, stravaId);
      if (freed === 'error') {
        // Going on would sign them into the dead row.
        console.error(`[auth-debug:${debugId}] callback:deleted_row_not_freed`);
        return NextResponse.redirect(new URL('/?strava=error&reason=lookup_failed', origin));
      }
      if (freed === 'released') roster = roster.filter((r) => r.id !== dead.id);
    }

    // Rows that claim THIS Strava identity: the id itself, or the synthetic
    // address derived from it. Both are certain; a duplicate is normally in here
    // too, because the duplicate is the row a previous login wrote the id onto.
    const claiming = roster.filter(
      r =>
        (r.strava_athlete_id != null && Number(r.strava_athlete_id) === Number(stravaId)) ||
        (r.email || '').trim().toLowerCase() === email.toLowerCase(),
    );

    let existing = pickAthleteRow(claiming, stravaId);
    let matchedBy = existing ? 'strava_identity' : 'none';

    if (!existing) {
      // First Strava login for a member who is already on the roster.
      existing = matchAthleteByName(roster, name);
      if (existing) matchedBy = 'name';
    }
    if (!existing) {
      // Same, across scripts: the roster says "אסף אלקסלסי", Strava says "Asaf
      // Elkeslassy". Without this the exact match above CANNOT fire for six of the
      // club's members, so a duplicate was not bad luck for them — it was certain.
      existing = matchAthleteByNameKey(roster, name);
      if (existing) matchedBy = 'name_key';
    }
    // The names typed on sign-up, for the two checks below: a /register applicant's
    // roster name starts as a placeholder made from their address.
    const typedNames = new Map<string, string[]>();
    {
      const { data: typed } = await admin.from('signup_requests').select('athlete_id, full_name')
        .not('athlete_id', 'is', null).not('full_name', 'is', null);
      for (const t of (typed || []) as Array<{ athlete_id: string; full_name: string }>) {
        typedNames.set(t.athlete_id, [...(typedNames.get(t.athlete_id) || []), t.full_name]);
      }
    }
    if (!existing) {
      // An approved member who has not come in yet (`invited`), or whose roster name is
      // still the placeholder: exact name, any status, real rows only (matchRealRowByName).
      existing = matchRealRowByName(roster, name, typedNames);
      if (existing) matchedBy = 'name_real';
    }

    // ── A name is not an identity ────────────────────────────────────────────
    //
    // Everything above that matched by NAME (exact, cross-script skeleton, or the
    // name typed at sign-up) only says that somebody with a Strava account calls
    // themselves what a member is called. Taking that as the member wrote the
    // caller's Strava id onto the member's row and signed them in as the member —
    // an admin included. So a name match signs nobody in and writes nothing: the
    // member proves the registered email once (the email-code sign-in) and connects
    // Strava from inside the app, where the link is signed for their own row, or a
    // coach links them. Already-linked members (strava_identity) are unchanged, and
    // somebody the roster does not know still gets a pending membership below.
    if (existing && matchedBy !== 'strava_identity') {
      console.info(`[auth-debug:${debugId}] callback:name_match_needs_email`, { matchedBy });
      return NextResponse.redirect(new URL('/?strava=error&reason=verify_email', origin));
    }

    // ── No reconcile by name ──────────────────────────────────────────────────
    //
    // This used to "repair" a duplicate on every login: a pending shell recognised by
    // its Strava id was swapped for the member whose NAME it shared, and merged into
    // them. That is the same name-as-identity step as above, one login later, so it is
    // gone: such a shell stays a pending shell until a coach merges it or the member
    // links Strava from inside the app.

    // Fold away every shell that claimed this same Strava identity. Restricted to
    // `claiming` on purpose: those rows matched on the id or the address being
    // presented right now, which is the strongest evidence the app has. And
    // restricted to synthetic addresses by the SQL function itself, so this can
    // never delete a row keyed on a member's own email.
    // Removed by staff: no session, and the landing page says their access is not active. Nothing is
    // written, merged or parked. The owner's own row still signs in (lib/auth/closed-row), untouched.
    const removed = existing?.status === 'removed';
    if (existing && isClosedRow(existing)) {
      console.info(`[auth-debug:${debugId}] callback:login_removed`, { athleteId: existing.id });
      return NextResponse.redirect(new URL('/?strava=error&reason=account_inactive', origin));
    }
    // The unique Strava id can still sit on a removed duplicate. The living row then signs in
    // without taking it (the write would fail on the constraint); the session finds it by address.
    const idHeldByRemoved = claiming.some((r) => r.id !== existing?.id && r.status === 'removed' && Number(r.strava_athlete_id) === Number(stravaId));
    if (existing && !removed && !isSyntheticAuthEmail(existing.email)) {
      for (const shell of duplicatesToFold(claiming, existing)) {
        const result = await mergeAthleteRows(admin, {
          duplicateId: shell.id,
          realId: existing.id,
          reason: 'strava-login-reconcile',
        });
        console.info(`[auth-debug:${debugId}] callback:folded_duplicate`, {
          shell: shell.id,
          into: existing.id,
          merged: result.merged,
          error: result.error ? result.stop ?? 'not_merged' : null,
        });
      }
    }

    console.info(`[auth-debug:${debugId}] callback:athlete_lookup`, {
      found: !!existing,
      athleteId: existing?.id || null,
      matchedBy,
      candidates: claiming.length,
    });

    let athleteId = existing?.id as string | undefined;

    if (athleteId && removed) {
      console.info(`[auth-debug:${debugId}] callback:login_owner_row_removed`, { athleteId });
    } else if (athleteId) {
      // Adopt the existing row. Two fields are deliberately NOT written:
      //
      //   email — overwriting a member's own address with the synthetic one broke
      //     this outright. athletes.email is UNIQUE in production, the duplicate
      //     row already held the synthetic address, so the UPDATE failed on the
      //     constraint; its error was discarded, the row silently kept its real
      //     address, and resolve-role then matched the synthetic address to the
      //     duplicate. Logging in should never rename an account anyway.
      //   data_source — it decides which sync cron owns this athlete, so flipping
      //     it on every login cut a Garmin athlete off from Garmin sync. Only
      //     claim it when Strava really is the only source connected.
      const rosterName = rosterNameFromProvider(
        stravaDisplayName,
        existing?.name,
        isPlaceholderRosterName(existing?.name, existing?.email),
      );
      const ownLink = await ownLinkToKeep(admin, athleteId, stravaId);
      const { error: updateErr } = await admin
        .from('athletes')
        .update({
          // Approved but not in yet (`invited`): this sign-in IS them coming in, the
          // same step the email code and /join take. Left invited, membershipFor read
          // them 'inactive' and the shell turned them away at the door.
          ...(existing?.status === 'invited' && existing.approved === true ? { status: 'active' } : {}),
          // The roster takes the name STRAVA holds, on every login. The roster
          // name is whatever a human typed at registration months ago —
          // sometimes misspelled, sometimes a first name alone — and it is the
          // only thing this app has to recognise a member by when Strava hands it
          // a Latin display name and no email. Letting Strava own the field means
          // the two sides stop drifting apart, and the club sees one spelling of a
          // person instead of two. Never written from `name`: that variable falls
          // back to a "Strava <id>" placeholder, which would be a downgrade.
          //
          // Bounded by rosterNameFromProvider: a Strava profile written in Hebrew
          // does NOT overwrite a Latin roster name. Six names were corrected on
          // the roster by hand on 2026-09-11; unbounded, this line would have
          // reverted each of them at its owner's next login.
          ...(rosterName ? { name: rosterName } : {}),
          strava_auth: ownLink.own_link_of ? encrypt({ ...stravaAuth, ...ownLink }) : encrypted,
          ...(idHeldByRemoved ? {} : { strava_athlete_id: stravaId }),
          strava_enabled: true,
          ...(existing?.garmin_auth ? {} : { data_source: 'strava' }),
        })
        .eq('id', athleteId)
        .or(NOT_REMOVED);
      if (updateErr) {
        // Never silent again: this is the failure that let a broken login look
        // like a successful one all the way through to the feed.
        console.error(`[auth-debug:${debugId}] callback:adopt_failed`, errorCode(updateErr));
        return NextResponse.redirect(new URL('/?strava=error&reason=save_failed', origin));
      }
      await clearConnectFailure(admin, 'strava', athleteId);
      await keepOrTakeStravaPhoto(admin, athleteId, tokenData.athlete ?? null);
    } else if ((await signupFlowSwitches()).on) {
      // Nobody the club knows. They fill the one sign-up form like everybody else, so staff get a request with a name and an
      // address, and not an empty one under a made-up address. Nothing is written here and no session is opened: the club's
      // approval is the only way in, and Strava is connected from inside the app.
      console.info(`[auth-debug:${debugId}] callback:no_account_to_signup`);
      return NextResponse.redirect(new URL('/register?from=login', origin));
    } else {
      // Ensure club coach row exists (athletes.coach_id FK) — create placeholder if missing.
      await admin.from('coaches').upsert(
        { id: COACH_ID, email: 'coach@madregot.local', name: 'Madregot Coach' },
        { onConflict: 'id' },
      );

      // ⚠️ A STRANGER, NOT A MEMBER.
      //
      // Nobody matched, by Strava id, by address or by name — so this is somebody
      // the club has never heard of, arriving at the only door the app has. This
      // insert used to read `status: 'active', approved: true` with the comment
      // "tighten later if needed", and what that meant in practice is that anyone
      // on earth with a Strava account could press "sign in with Strava" and become
      // a full member: the whole club's runs, their GPS traces, their home streets.
      // There is no invite to check and no email to verify, so the row itself has
      // to be the gate.
      //
      // They still get a session and land on the waiting screen (see
      // /api/auth/me's `membership` → 'pending' and AccessBlocked). Their Strava
      // credential is kept, because it is what makes them recognisable on their
      // next login — and because approval then activates them outright, with no
      // link to click and no mail to deliver.
      const newPhoto = pickStravaPhoto(tokenData.athlete ?? null);
      const { data: created, error: insertErr } = await admin
        .from('athletes')
        .insert({
          name,
          email,
          role: 'runner',
          status: 'invited',
          coach_id: COACH_ID,
          approved: false,
          strava_auth: encrypted,
          strava_athlete_id: stravaId,
          strava_enabled: true,
          data_source: 'strava',
          ...(newPhoto ? { avatar_url: newPhoto } : {}),
        })
        .select('id')
        .single();
      if (insertErr || !created) {
        console.error('Strava login athlete insert failed:', errorCode(insertErr));
        return NextResponse.redirect(new URL('/?strava=error&reason=save_failed', origin));
      }
      athleteId = created.id;

      // The queue the coach actually looks at reads `signup_requests`, not
      // `athletes`. Without this row the person above is pending and INVISIBLE:
      // nothing lists them, so nothing can approve them, and the waiting screen is
      // where they stay for good. Best-effort by design — the account exists either
      // way, and a failure here must not turn a sign-in into an error page.
      //
      // `stravaDisplayName` and not `name`: the row above needs a non-null name and
      // takes the "Strava <id>" fallback, but an ALERT needs to know the difference
      // between a name and a stand-in for one, and it can only know it here.
      await queuePendingStravaSignup({ athleteId: created.id, email, stravaName: stravaDisplayName });
    }

    // ── Handoff mode ─────────────────────────────────────────────────────────
    // The login started in a standalone PWA, so we are running inside iOS's
    // in-app browser sheet and anything we establish here lands in the sheet's
    // storage partition, which the app cannot read. Park the login instead: the
    // app claims it with the verifier it kept, and mints the session in its OWN
    // partition. No session is created here at all — one login, one session, so
    // there is no second refresh token to rotate this one out from under the app.
    if (challenge) {
      step = 'handoff';
      // Self-cleaning, so no cron has to remember this table exists.
      await admin.from('login_handoffs').delete().lt('expires_at', new Date().toISOString());
      const { error: handoffErr } = await admin.from('login_handoffs').insert({
        challenge,
        auth_email: email,
        expires_at: new Date(Date.now() + HANDOFF_TTL_MS).toISOString(),
      });
      if (!handoffErr) {
        console.info(`[auth-debug:${debugId}] callback:handoff_parked`);
        return NextResponse.redirect(`${origin}/auth/handoff?debug=${debugId}`);
      }
      // Migration 082 not applied yet, or the insert genuinely failed. Fall
      // through to establishing the session right here — which is the behaviour
      // this branch improves on, not a broken state.
      console.error(`[auth-debug:${debugId}] callback:handoff_failed`, errorCode(handoffErr));
    }

    step = 'session';
    const authResult = await createSyntheticSession(admin, email, {
      strava_athlete_id: stravaId,
      athlete_id: athleteId,
      name,
    }, { way: 'strava', headers: request.headers });
    console.info(`[auth-debug:${debugId}] callback:session_created`, {
      hasSession: !!authResult.session,
      authUserId: authResult.user?.id || null,
      error: authResult.error?.split(':')[0] || null,
    });
    if (authResult.error || !authResult.session) {
      return NextResponse.redirect(
        new URL(
          `/?strava=error&reason=session_create_failed&debug=${encodeURIComponent(debugId)}`,
          origin,
        ),
      );
    }

    const sessionFragment = new URLSearchParams({
      access_token: authResult.session.access_token,
      refresh_token: authResult.session.refresh_token,
      expires_in: String(authResult.session.expires_in),
      token_type: authResult.session.token_type,
      type: 'strava',
      debug_id: debugId,
    });
    if (athleteId) await recordOnbEvent({ step: 'strava_login', athleteId, device: deviceFromUa(request.headers.get('user-agent')), meta: { newRow: !existing } });
    console.info(`[auth-debug:${debugId}] callback:redirect_resolve`);
    return NextResponse.redirect(`${origin}/auth/resolve#${sessionFragment.toString()}`);
  } catch (err) {
    console.error(`[auth-debug:${debugId}] callback:exception`, step, errorCode(err));
    if (!noted) await noteLinkFailure(linkAthleteId, 'save_failed');
    // Back to the app: the website's home inside its sign-in sheet could only be closed, which the app reads as "not approved".
    if (fromApp) return NextResponse.redirect(`${NATIVE_STRAVA_RETURN}?result=${saved ? 'connected&syncStarted=0' : 'error'}`);
    return NextResponse.redirect(
      new URL(`/?strava=error&reason=unknown&debug=${debugId}`, origin),
    );
  }
}
