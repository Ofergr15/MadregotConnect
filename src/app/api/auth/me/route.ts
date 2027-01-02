import { errorCode } from '@/lib/errors/swallowed';
import { after, NextResponse } from 'next/server';
import { withServerTiming } from '@/lib/perf/server-timing';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { membershipFor } from '@/lib/auth/membership';
import { recordAppOpen } from '@/lib/monitor/app-build';
import { roleLevels } from '@/lib/access/grants';
import { trackByRule, trackFromFormOn } from '@/lib/academy/track-rule';
import { isClosedRow } from '@/lib/auth/closed-row';
import { endedLine } from '@/lib/auth/ended-line';
import { deriveSetup, type SetupProgress } from '@/lib/onboarding/native-setup';
import { ownRequestStatus } from '@/lib/onboarding/own-request-status';
import { NO_MEMBERSHIP_ERROR, accountInactiveResponse, isAccountGone, namedRowState, trustedSessionAthlete, verdictUnavailableResponse, wantsSessionGate } from '@/lib/auth/account-inactive';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// GET /api/auth/me — "what may the person holding this session see?"
//
// This is the nav's bootstrap call on every page load, and it used to answer it
// for whatever address arrived in x-user-email: sending a coach's email got you
// `role: 'admin'` and the full staff nav, and it doubled as an oracle for which
// addresses are members. requireSession does the same athletes-then-coaches
// lookup, from the JWT instead.
async function handleGET(request: Request) {
  try {
    const auth = await requireSession(request);
    // The native session gate (X-Session-Gate: 1, lib/auth/account-inactive): a session whose
    // account is gone answers 401 `account_inactive`, so the app signs out instead of showing a
    // dead end. Everyone else (the web) gets exactly the answers below, unchanged.
    const gate = wantsSessionGate(request);
    if (!auth.ok) {
      // 'No membership found' = the athletes AND coaches reads both succeeded and no row
      // matches the session's EMAIL (a failed read is a 503 there). That is NOT proof the
      // account is gone: a living row's email can change. The app's sign-out trusts
      // account_inactive completely, so the gate's own athlete row is read BY ID first
      // (lib/auth/account-inactive): gone → 401, alive → today's 200 'none', failed → 503.
      const noMembership = auth.status === 403 && auth.error === NO_MEMBERSHIP_ERROR;
      if (gate && noMembership) {
        const named = trustedSessionAthlete(request);
        if (named) {
          const state = await namedRowState(createServerClient(), named);
          if (state === 'failed') return verdictUnavailableResponse();
          if (state === 'gone') return accountInactiveResponse();
          console.warn('[auth] session email no longer matches its athlete row', { athleteId: named });
        }
      }
      // This phone waits for its approval (lib/auth/phone-step; nobody else is 'pending_approval' here). The app gets
      // the 403 it knows; the web's shell needs an answer, and shows the same waiting page.
      if (!gate && auth.status === 403 && auth.error === 'pending_approval') {
        return NextResponse.json({ role: 'runner', roles: ['runner'], membership: 'pending', approved: false, isSuper: false, canApprove: false, isCoreRunner: false, qualitySession: false, isClubManager: false, contentLevels: null, appleLinked: false });
      }
      // A verified account with no membership row is an answer, not a failure —
      // it's the 'viewer' this route already fell through to. Only a missing or
      // invalid token is a real 401.
      if (noMembership) return NextResponse.json({ role: 'viewer', membership: 'none', appleLinked: false });
      return authError(auth);
    }
    // Viewing as somebody is the real caller's session: never answered for the viewed row.
    // The row found by email is removed / anonymised: proof about THAT row. If the gate's own
    // (token-bound) athlete id names a different row that is alive, the account is not gone.
    if (gate && !auth.user.viewingAsBy && auth.user.athleteId
      && isAccountGone({ status: auth.user.athleteStatus, email: auth.user.email, athleteEmail: auth.user.athleteEmail })) {
      const named = trustedSessionAthlete(request);
      // Removed by staff, not an account its owner deleted: the one line of lib/auth/ended-line.
      const line = isAccountGone({ email: auth.user.email, athleteEmail: auth.user.athleteEmail }) ? {} : await endedLine(createServerClient, { athleteId: auth.user.athleteId });
      if (!named || named === auth.user.athleteId.toLowerCase()) return accountInactiveResponse(line);
      const state = await namedRowState(createServerClient(), named);
      if (state === 'failed') return verdictUnavailableResponse();
      if (state === 'gone') return accountInactiveResponse();
      // alive: fall through to the normal answer for the row found by email.
    }

    // Staff that live only in `coaches` (legacy) have no athletes row to read
    // is_academy from, and nothing to stamp last_seen_at on.
    // `isSuper` rides along because the nav's view-as control was deciding it
    // client-side off whatever address localStorage happened to hold — a
    // synthetic Strava address answers "not the super user" and the control
    // disappears.
    //
    // Deriving it from the verified JWT email fixed the *forgeable* half but not
    // the synthetic-address half: the address is genuinely not SUPER_USER_EMAIL,
    // so the honest answer was still "no". Migration 084 moves the truth onto the
    // athlete row, and requireSession resolves row-flag-OR-literal; both flags
    // now just ride out from there. `canApprove` joins it so the Settings and
    // Registrations screens can stop importing the allowlist into the browser.
    // `=== true` rather than a bare read: JSON.stringify drops an undefined
    // value entirely, so a caller that resolved a session without these fields
    // would silently omit the keys instead of answering false.
    const isSuper = auth.user.isSuperUser === true;
    const canApproveHere = auth.user.canApprove === true;
    // הגרעין rides out the same way, and for the same reason `is_academy` does
    // below: it is a FLAG, not a role, so the client cannot derive the 🌰 badge
    // from `role` alone (migration 091). Free here — requireSession resolved it.
    const isCore = auth.user.isCoreRunner === true;
    // Every role held (migration 127) — what the top bar's view switcher offers.
    // The primary `role` stays beside it for every reader that knows only one.
    const roles = auth.user.roles?.length ? auth.user.roles : [auth.user.role || 'runner'];

    // ── May this person be inside the app at all? ───────────────────────────
    //
    // `membership` is the shell's gate, and it is deliberately a THIRD answer
    // rather than something the client derives from `role`: a revoked or
    // not-yet-approved member keeps their role ('runner'), so role alone reads
    // as "let them in". The values, and what each one means, are documented on
    // membershipFor() in src/lib/auth/membership.ts — the one place that decides.
    // Only 'active' may see club content. See AccessBlocked + the (app) layout:
    // before this existed, a revoked account got the whole signed-in shell and
    // every card inside it failed on its own with a raw English 403.
    if (!auth.user.athleteId) {
      // No athletes row = nowhere to hold an Apple ID (athletes.apple_sub), so never linked.
      return NextResponse.json({ role: auth.user.role || 'coach', roles, membership: 'active', isSuper, canApprove: canApproveHere, isCoreRunner: isCore, qualitySession: isSuper, appleLinked: false });
    }

    // A removed row: "your access is not active", and nothing else. Every other key below is read
    // from the row or a list (story editor, club manager, content grants) and none survives a
    // removal. No `approved`: an app that sees `false` there draws "waiting for approval".
    if (isClosedRow({ status: auth.user.athleteStatus, email: auth.user.athleteEmail }, auth.user.email)) {
      return NextResponse.json({ role: 'runner', roles: ['runner'], membership: 'inactive', isAcademy: false, academyOnly: false, isSuper: false, canApprove: false, isCoreRunner: false, qualitySession: false, isClubManager: false, contentLevels: null, appleLinked: false });
    }

    const supabase = createServerClient();
    const athleteId = auth.user.athleteId;

    // ONE read for everything requireSession's select doesn't carry. This is the
    // request that gates the whole app, and every sequential query in it costs a
    // full function↔DB round trip (~225 ms from iad1 to the Tokyo DB) before the
    // shell can render: it used to be four reads and two writes in a row, about
    // 1.5 s. The lab (~/.cache/madregot/lab) measured this shape at half that.
    //
    // `is_academy` rides along because academy membership is a flag, not a role:
    // an athlete with role `runner` can be in the academy (and several are), so
    // the nav can't derive their academy entry point from `role` alone. It can't
    // ride requireSession's select — that select gates every route, and a column
    // it doesn't have yet in some environment must not be able to fail it.
    //
    // `approved` is here for the same reason: it is what separates "waiting for
    // the coach" from "access was removed", and requireSession does not carry it.
    // A read that fails leaves it undefined, which membershipFor() resolves to the
    // answer that promises nothing.
    //
    // `first_seen_at` (migration 102) and `is_story_editor` (129) used to be
    // reads of their own so a column that isn't migrated yet couldn't take
    // `is_academy`/`approved` down with it. The same guarantee now costs a round
    // trip only when it's needed: if the full select errors, fall back to the
    // two columns that decide membership, and the other two read as "no".
    type Row = { is_academy?: boolean; approved?: boolean; first_seen_at?: string | null; is_story_editor?: boolean; group_id?: string | null };
    // The club-manager list rides along with the row (it was its own trip after it).
    const managersRead = import('@/lib/club-numbers/access')
      .then(({ clubManagers }) => clubManagers(supabase)).catch(() => [] as string[]);
    // Per-part Content levels (lib/access/grants.ts): the role, raised by this person's grant.
    const contentRead = import('@/lib/access/grants')
      .then(({ callerLevels }) => callerLevels(supabase, auth.user)).catch(() => null);
    // The native first-run checklist (migration 189, lib/onboarding/native-setup):
    // read in parallel with the row below, and on its own so an unapplied 189 costs
    // only `setup_progress` — the derived half still answers. garmin_auth is reduced
    // to a boolean here and never leaves the server.
    type SetupRow = { name?: string | null; avatar_url?: string | null; garmin_auth?: unknown; strava_athlete_id?: unknown; setup_progress?: SetupProgress | null };
    // Opt-in (`?setup=1`, the native app): this route gates every web page load, and
    // the web has no use for the checklist, so it never pays for the extra read.
    const wantsSetup = new URL(request.url).searchParams.get('setup') === '1';
    const setupRead = !wantsSetup ? Promise.resolve(null) : (async () => {
      const cols = 'name, avatar_url, garmin_auth, strava_athlete_id';
      const withProgress = await supabase.from('athletes').select(`${cols}, setup_progress`).eq('id', athleteId).maybeSingle();
      if (!withProgress.error) return withProgress.data as SetupRow | null;
      const without = await supabase.from('athletes').select(cols).eq('id', athleteId).maybeSingle();
      return without.data as SetupRow | null;
    })().catch(() => null);
    const fullRead$ = supabase
      .from('athletes')
      .select('is_academy, approved, first_seen_at, is_story_editor, group_id')
      .eq('id', athleteId)
      .maybeSingle();
    // `appleLinked` (Sign in with Apple, migration 398): does the CALLER's own row hold an
    // Apple ID? Its own one-column read, in parallel with the row read (no extra
    // round trip on the critical path), so an unapplied 398 (missing column) can't take the
    // membership columns down — any failure reads as false. Only the boolean leaves the server:
    // the Apple `sub` and any Apple email never do. Viewing as somebody (lib/auth/view-as.ts)
    // answers false: it is the real caller's own fact, never another member's.
    const appleRead = auth.user.viewingAsBy ? Promise.resolve(false) : (async () => {
      const { data, error } = await supabase.from('athletes').select('apple_sub').eq('id', athleteId).maybeSingle();
      const sub = (data as { apple_sub?: unknown } | null)?.apple_sub;
      return !error && typeof sub === 'string' && sub.length > 0;
    })().catch(() => false);
    // `academyTrack` (item 152): the caller's own place in the academy, for the label on their own profile. Asked by the
    // app only (`?setup=1`). Its own read, in parallel: without migration 411, or when it fails, the field is absent and
    // nothing else changes. A row nobody marked is "frontal", as migration 411 defines an empty column. Under-21 gets null,
    // "no label at all". Never while an admin views as somebody, and never anybody else's.
    const trackRead = !wantsSetup || auth.user.viewingAsBy ? Promise.resolve(undefined) : (async () => {
      if (roles.includes('u21')) return null;
      const { data, error } = await supabase.from('athletes').select('academy_track, is_youth').eq('id', athleteId).maybeSingle();
      const own = data as { academy_track?: unknown; is_youth?: unknown } | null;
      if (error || !own) return undefined;
      if (own.is_youth === true) return null;
      // `academy_track_from_form`: nobody chose, so the form says it; not known = no field, and the app names no track.
      if (own.academy_track === null && (await trackFromFormOn(supabase))) {
        const form = await supabase.from('athletes').select('academy_intake').eq('id', athleteId).maybeSingle();
        if (form.error || !form.data) return undefined;
        return trackByRule({ is_academy: true, academy_intake: (form.data as { academy_intake?: unknown }).academy_intake }) ?? undefined;
      }
      if (own.academy_track === null || own.academy_track === 'frontal') return 'frontal';
      return own.academy_track === 'online' ? 'online' : undefined;
    })().catch(() => undefined);
    const full = await fullRead$;
    let row = full.data as Row | null;
    const fullRead = !full.error;
    if (!fullRead) {
      const { data } = await supabase
        .from('athletes')
        .select('is_academy, approved, group_id')
        .eq('id', athleteId)
        .maybeSingle();
      row = data as Row | null;
    }

    const membership = membershipFor({ status: auth.user.athleteStatus, approved: row?.approved }, auth.user.isStaff || auth.user.isSuperUser);
    // Only for somebody who waits, and only to themselves: never while an admin views as them.
    // Not for an academy account: the academy answers those, and an old "no" of the club is not it.
    const requestStatus = membership === 'pending' && !auth.user.viewingAsBy && row && !row.is_academy
      ? await ownRequestStatus(supabase, { athleteId, emails: [auth.user.email, auth.user.athleteEmail] })
      : null;

    // The stamps are bookkeeping nobody waits on, so they run after the response
    // is sent (Vercel keeps the function alive for them via waitUntil).
    //
    // `first_seen_at` — the one signal that means "the app actually opened for
    // them" (migration 102). An auth account is minted the moment a Strava
    // callback lands, which on iOS can happen inside another app's browser sheet
    // while the app itself never opens, so auth.users.created_at can't stand in.
    // Only stamped when the read SAW it empty: a fallback read knows nothing, and
    // a missing column means no snapshot, which is the safe direction.
    const seenAt = new Date().toISOString();
    const stampFirstSeen = fullRead && row !== null && !row.first_seen_at;
    // Viewing as somebody (lib/auth/view-as.ts) must not stamp THEIR last-seen.
    if (!auth.user.viewingAsBy) after(async () => {
      await supabase
        .from('athletes')
        .update({ last_seen_at: seenAt })
        .eq('id', athleteId);
      await recordAppOpen(supabase, athleteId, request.headers.get('user-agent'));
      if (stampFirstSeen) {
        try {
          // Guarded by `is null` as well as by the read, so two tabs opening at
          // once can't move the timestamp forward and restart somebody's 15 minutes.
          const { data: won } = await supabase
            .from('athletes')
            .update({ first_seen_at: seenAt })
            .eq('id', athleteId)
            .is('first_seen_at', null)
            .select('id');
          // The first time the app opened for an academy trainee — installed and signed in
          // (on the email's link nobody signs in before installing): their coaches hear it,
          // once, because only one request wins the stamp (lib/academy/loop-notify).
          if (won && won.length > 0 && row?.is_academy) {
            const { notifyTraineeJoined } = await import('@/lib/academy/loop-notify');
            await notifyTraineeJoined(supabase as never, athleteId);
          }
        } catch { /* not migrated yet — the snapshot stage stays a no-op */ }
      }
    });

    // The quality session (lib/quality-session/access.ts): no 129 yet only reads as "no".
    const qualitySessionFlag = isSuper || row?.is_story_editor === true;
    // "מנהל מדרגות" (lib/club-numbers/access): a list, not a role — it adds the ניהול tab with the club's numbers.
    let isClubManager = false;
    try { isClubManager = (await managersRead).includes(athleteId); } catch { isClubManager = false; }
    const contentLevels = await contentRead;
    // The "אינסטגרם" switch is the share part's publisher, and a share grant opens the screen.
    if (contentLevels && row?.is_story_editor === true) contentLevels.share = 3;
    // Only a grant opens the share screen — staff publish the share part by role, but the
    // screen stays the super user's and the switch's, as before.
    const sharesByGrant = roleLevels(auth.user).share === 0 && (contentLevels?.share ?? 0) >= 3;

    const setupRow = await setupRead;
    const appleLinked = (await appleRead) === true;
    const academyTrack = row?.is_academy ? await trackRead : undefined;
    const setup = setupRow
      ? deriveSetup({ garminConnected: !!setupRow.garmin_auth, stravaConnected: setupRow.strava_athlete_id != null, avatarUrl: setupRow.avatar_url, progress: setupRow.setup_progress })
      : null;

    return NextResponse.json({ role: auth.user.role || 'runner', roles, membership,
      // The raw flag, for clients that route on it (the native app): false = waiting.
      approved: row?.approved !== false, isAcademy: !!row?.is_academy,
      ...(academyTrack !== undefined ? { academyTrack } : {}),
      // 'declined': their request was refused. `membership` stays 'pending', so nothing opens or closes by it.
      ...(requestStatus ? { requestStatus } : {}),
      // Native onboarding: who to greet, their pack, and where the checklist stands.
      ...(wantsSetup ? { athleteId, firstName: (setupRow?.name || '').trim().split(/\s+/)[0] || null, groupId: row?.group_id ?? null, setup } : {}),
      // In the academy and in no club group: the academy home only, never the club's week.
      academyOnly: !!row?.is_academy && row?.group_id == null, isSuper, canApprove: canApproveHere, isCoreRunner: isCore, qualitySession: qualitySessionFlag || sharesByGrant, isClubManager, contentLevels, appleLinked });
  } catch (error) {
    console.error('Failed to resolve user role:', errorCode(error));
    return NextResponse.json({ error: 'Failed to resolve role' }, { status: 500 });
  }
}

export const GET = withServerTiming(handleGET);
