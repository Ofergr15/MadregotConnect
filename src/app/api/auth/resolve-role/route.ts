import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@/lib/supabase/server';
import { pickAthleteRow, stravaIdFromAuthEmail } from '@/lib/auth/athlete-identity';
import { authError, requireSession } from '@/lib/auth-session';
import { memberInOtherLetters } from '@/lib/auth/email-row';
import { isRemoved } from '@/lib/admin/entry-queue';
import { livingRows } from '@/lib/auth/closed-row';
import { NOT_REMOVED, wroteNothing } from '@/lib/auth/account-inactive';
import { keepsPause } from '@/lib/auth/pause';

// Every athlete field any branch below needs, so the table is read once.
const ATHLETE_COLUMNS =
  'id, name, email, group_id, status, garmin_auth, strava_auth, approved, role, created_at, strava_athlete_id';

interface AthleteRow {
  id: string;
  name: string | null;
  email: string;
  group_id: string | null;
  status: string | null;
  garmin_auth: unknown;
  strava_auth: unknown;
  approved: boolean | null;
  role: string | null;
  created_at: string;
  strava_athlete_id: number | null;
}

/**
 * The athlete fields this route may hand back. Never spread a raw row into a
 * response: it carries garmin_auth and strava_auth, which are OAuth credentials.
 */
function publicProfile(row: AthleteRow) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    group_id: row.group_id,
    status: row.status,
  };
}

/**
 * The email of the verified Supabase session on this request, or null.
 *
 * This route used to take the email from the request body with no session at
 * all, so anyone could POST any address and get back that member's id, name,
 * group, role and Garmin/Strava status — and, as side effects, create a member
 * row for it or reactivate a non-active one. Not requireSession: that 403s a
 * session with no athletes row, and creating that row is this route's job.
 */
async function verifiedEmail(req: NextRequest): Promise<string | null> {
  const header = req.headers.get('authorization') || '';
  if (!/^bearer\s+/i.test(header)) return null;
  const token = header.replace(/^bearer\s+/i, '').trim();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!token || !url || !anonKey) return null;
  const { data, error } = await createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  }).auth.getUser(token);
  if (error || !data.user?.email) return null;
  return data.user.email.toLowerCase().trim();
}

export async function POST(req: NextRequest) {
  try {
    const sessionEmail = await verifiedEmail(req);
    if (!sessionEmail) {
      return NextResponse.json({ error: 'Invalid or missing session' }, { status: 401 });
    }
    // A phone of staff that waits for its approval (lib/auth/phone-step): the waiting page, and nothing is read or written.
    if (process.env.STAFF_PHONE_STEP === 'on') {
      const auth = await requireSession(req);
      if (!auth.ok && auth.error === 'pending_approval') return NextResponse.json({ pendingApproval: true, missingGarmin: false });
      if (!auth.ok && (auth.status === 401 || auth.status === 503)) return authError(auth);
    }
    // The body's email is ignored: identity comes from the token only.
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Bad request' }, { status: 400 });
    const { name, avatarUrl } = body as { name?: string; avatarUrl?: string };

    const supabase = createServerClient();
    const lowerEmail = sessionEmail;

    // Backfill the Google profile photo for any athlete row that doesn't have one
    // yet (a manual upload always wins because it's set explicitly elsewhere).
    // Nothing read below depends on it and it isn't in the response, so it rides
    // along with the reads instead of adding a round trip in front of them.
    const backfill = avatarUrl
      ? supabase
          .from('athletes')
          .update({ avatar_url: avatarUrl })
          .eq('email', lowerEmail)
          .is('avatar_url', null)
          .or(NOT_REMOVED)
      : null;

    // A Strava login arrives as strava_<id>@strava.madregot.local — an address the
    // app invents, which no roster row is keyed on. Looking athletes up on it
    // alone is how three admins ended up signed in as brand-new runners: their
    // real row was never a candidate, only the duplicate that happened to own the
    // synthetic address. The id inside the address is the actual identity, so
    // match on it too.
    //
    // The `.or()` below interpolates a request-body value into a PostgREST
    // filter, which is only safe because it runs solely when this regex matched:
    // ^strava_\d+@strava\.madregot\.local$ admits no comma or parenthesis, so no
    // extra filter can be smuggled in. Don't loosen it without switching to a
    // second query.
    const stravaId = stravaIdFromAuthEmail(lowerEmail);

    // One read serves every branch. This route used to query athletes for the same
    // email up to four times in sequence — coach/admin, then active, then invited,
    // then any status, plus a re-read of a row it had already found — and it runs on
    // the critical path of every sign-in, so each round trip was time the athlete
    // spent on a loading screen. The filtering is pure logic; do it here.
    const [coachRes, athleteRes] = await Promise.all([
      supabase.from('coaches').select('id, email, name').eq('email', lowerEmail).maybeSingle(),
      stravaId
        ? supabase
            .from('athletes')
            .select(ATHLETE_COLUMNS)
            .or(`email.eq.${lowerEmail},strava_athlete_id.eq.${stravaId}`)
            .order('created_at', { ascending: false })
        : supabase
            .from('athletes')
            .select(ATHLETE_COLUMNS)
            .eq('email', lowerEmail)
            .order('created_at', { ascending: false }),
      backfill,
    ]);

    const coach = coachRes.data;
    // Newest first, so every `find` below picks the most recent matching row.
    // Duplicates must never throw here: the old code used maybeSingle(), which
    // errors on more than one row, and a stray duplicate then read as "no athlete"
    // and wrongly forced a returning user back through registration.
    const rows = (athleteRes.data || []) as unknown as AthleteRow[];
    // A member with this address in other letters is that member, not a new person (`signin_any_case`).
    if (!rows.length && !athleteRes.error && !stravaId) {
      const other = await memberInOtherLetters(supabase, lowerEmail);
      // Two of them: nobody can say which, and a third row beside them helps nobody.
      if (other === 'many') return NextResponse.json({ error: 'Failed to resolve role' }, { status: 500 });
      if (other) {
        const { data, error } = await supabase.from('athletes').select(ATHLETE_COLUMNS).eq('id', other.id).maybeSingle();
        if (error || !data) throw error ?? new Error('member not read');
        rows.push(data as unknown as AthleteRow);
      }
    }

    // A coach is staff only if they also hold a coach/admin athletes row —
    // run-chat / Stream identify staff by athletes.id.
    if (coach) {
      const coachAthlete = rows.find(r => !isRemoved(r) && (r.role === 'coach' || r.role === 'admin'));
      if (coachAthlete) {
        return NextResponse.json({
          role: coachAthlete.role || 'coach',
          coach,
          athlete: {
            id: coachAthlete.id,
            name: coachAthlete.name || coach.name,
            email: coachAthlete.email || lowerEmail,
            group_id: coachAthlete.group_id,
          },
        });
      }
      // Coach record exists but no matching athlete — treat as new user (was deleted)
    }

    // Of the rows this login could be, the one it IS — see pickAthleteRow: the
    // Strava id first, then connected credentials, a real email over a synthetic
    // one, and a staff role over 'runner'.
    const athlete = pickAthleteRow(rows.filter(r => r.status === 'active'), stravaId);

    if (athlete) {
      if (athlete.approved === false) {
        // Include `athlete` even though pending — the client sets athlete_id
        // from this BEFORE branching on pendingApproval specifically so the
        // /pending-approval push opt-in has a subscription target; without
        // it, a returning-but-still-unapproved user never gets offered
        // "notify me when approved" at all.
        return NextResponse.json({
          pendingApproval: true,
          missingGarmin: false,
          athlete: {
            id: athlete.id,
            name: athlete.name,
            email: athlete.email,
            group_id: athlete.group_id,
          },
        });
      }
      // Honor the athlete's actual role (coach / academy_coach / academy_user / …),
      // not a hardcoded 'runner', so elevated roles resolve correctly on login.
      return NextResponse.json({
        role: athlete.role || 'runner',
        athlete: { ...publicProfile(athlete), created_at: athlete.created_at },
        hasGarmin: !!athlete.garmin_auth,
        hasStrava: !!athlete.strava_auth,
      });
    }

    // Invited athletes (may need onboarding).
    const invitedAthlete = rows.find(r => r.status === 'invited');

    if (invitedAthlete) {
      const hasGarmin = !!invitedAthlete.garmin_auth;
      // Not yet approved → hold at pending, regardless of Garmin (approval owns
      // entry; Garmin/group are optional and can be added from inside the app).
      if (invitedAthlete.approved === false) {
        return NextResponse.json({
          pendingApproval: true,
          missingGarmin: !hasGarmin,
          athlete: {
            id: invitedAthlete.id,
            name: invitedAthlete.name,
            email: invitedAthlete.email,
            group_id: invitedAthlete.group_id,
          },
        });
      }
      // Approved invited user → straight to the dashboard (no forced onboarding).
      return NextResponse.json({
        role: 'runner',
        athlete: publicProfile(invitedAthlete),
        hasGarmin,
      });
    }

    // An athlete row with some other status (could be missing garmin/group).
    // A removed duplicate never answers for a row that is still here.
    const anyAthlete = livingRows(rows)[0];

    if (anyAthlete) {
      const hasGarmin = !!anyAthlete.garmin_auth;
      // An EXISTING athlete goes straight to the dashboard — Garmin and group are
      // both optional/deferrable now, so we don't force a returning user back
      // through onboarding just because one is missing. Onboarding is only for
      // brand-new users (handled below). Approval still gates entry.
      // (Not for a removed row: nothing is coming for it, see below.)
      if (anyAthlete.approved === false && !isRemoved(anyAthlete)) {
        return NextResponse.json({
          pendingApproval: true,
          athlete: {
            id: anyAthlete.id,
            name: anyAthlete.name,
            email: anyAthlete.email,
            group_id: anyAthlete.group_id,
          },
        });
      }
      // A returning member is reactivated — EXCEPT one who was removed from the
      // club. That value is terminal: this line used to resurrect any non-active
      // status, so removing somebody would have quietly undone itself the next time
      // they opened the app. Their membership stays 'inactive', which is what the
      // shell already renders AccessBlocked for.
      let removed = isRemoved(anyAthlete);
      if (!removed && anyAthlete.status !== 'active' && !(await keepsPause(supabase, anyAthlete.status))) {
        const { data: flipped } = await supabase.from('athletes').update({ status: 'active' }).eq('id', anyAthlete.id).or(NOT_REMOVED).select('id');
        removed = wroteNothing(flipped); // removed since the read
      }
      if (removed) {
        return NextResponse.json({
          removed: true,
          athlete: { id: anyAthlete.id, name: anyAthlete.name, email: anyAthlete.email, group_id: anyAthlete.group_id },
        });
      }
      return NextResponse.json({
        role: anyAthlete.role || 'runner',
        athlete: publicProfile(anyAthlete),
        hasGarmin,
      });
    }

    // Completely new user — create record and track onboarding. Sequential on
    // purpose: the insert needs a coach for the foreign key. This is the
    // once-per-lifetime path, not the one every sign-in pays for.
    //
    // Except for a synthetic Strava address: the OAuth callback owns row creation
    // for those, and it has already run by the time we get here. Inserting one
    // from this route as well would be a second duplicate on top of the one the
    // callback used to make — so send them through onboarding, where they give a
    // real email that can actually be matched to the roster.
    if (stravaId) {
      console.warn('resolve-role: no athlete row for strava identity', stravaId);
      return NextResponse.json({
        role: 'runner',
        email: lowerEmail,
        name,
        needsOnboarding: true,
        missingGroup: true,
        missingGarmin: true,
        pendingApproval: true,
      });
    }

    const { data: defaultCoach } = await supabase
      .from('coaches')
      .select('id')
      .limit(1)
      .maybeSingle();

    await supabase
      .from('athletes')
      .upsert({
        email: lowerEmail,
        name: name || lowerEmail.split('@')[0],
        status: 'invited',
        role: 'runner',
        onboarding_status: 'google_authed',
        google_authed_at: new Date().toISOString(),
        approved: false,
        ...(avatarUrl ? { avatar_url: avatarUrl } : {}),
        ...(defaultCoach ? { coach_id: defaultCoach.id } : {}),
      }, { onConflict: 'email', ignoreDuplicates: true });

    // Email notification moved to /api/athletes/connect — fires only after
    // Garmin auth completes or user presses "I'll connect later"

    return NextResponse.json({
      role: 'runner',
      email: lowerEmail,
      name,
      needsOnboarding: true,
      missingGroup: true,
      missingGarmin: true,
      pendingApproval: true,
    });
  } catch {
    return NextResponse.json(
      { error: 'Failed to resolve role' },
      { status: 500 }
    );
  }
}
