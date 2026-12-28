import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { seesPending } from '@/lib/auth/pending-athletes';
import { HIDDEN_NAME, waitingView } from '@/lib/admin/not-let-in';
import { hiddenFromCaller } from '@/lib/athletes/test-accounts';
import { coachIdsOf, joinHebrewList } from '@/lib/academy/trainee-coaches';
import {
  buildPublicProfile,
  type PublicProfileAthleteRow,
  type PublicProfileGroupRow,
  type PublicProfileBandRow,
  type PublicProfileCoachRow,
} from '@/lib/athletes/public-profile';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/athletes/[id]/public — the privacy-safe, peer-facing profile.
// Deliberately NOT the same projection as GET /api/athletes/me (owner-only;
// that route selects email/onboarding_status/garmin_auth/strava_auth, which
// must never be exposed to a peer viewing someone else's profile). Only
// selects the columns that are safe for any other club member to see.
//
// Members only. It used to answer anyone with an id, signed in or not — and a
// runner still waiting for approval came back to the whole club (#77, #86).
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const supabase = createServerClient();

    const { data: athlete, error } = await supabase
      .from('athletes')
      .select(
        'id, name, avatar_url, group_id, created_at, role, is_core_runner, is_academy, academy_band_id, academy_coach_id, approved',
      )
      .eq('id', id)
      .maybeSingle();

    if (error) throw error;
    // A pending runner reads as not there, except to themselves and to staff.
    if (!athlete || (!seesPending(caller, id) && (athlete.approved === false || (await hiddenFromCaller(supabase, caller, id))))) {
      return NextResponse.json({ error: 'Athlete not found', code: 'not_found' }, { status: 404 });
    }
    // To staff too, a name and a picture only by the caller (behind a switch); asked only about somebody not let in.
    if (athlete.approved === false && caller.athleteId !== id) {
      const view = (await waitingView(supabase, caller))(id);
      if (view === 'gone') return NextResponse.json({ error: 'Athlete not found', code: 'not_found' }, { status: 404 });
      if (view === 'dash') Object.assign(athlete, { name: HIDDEN_NAME, avatar_url: null });
    }

    // groups.id / groups.name confirmed in supabase/schema.sql — a plain
    // lookup by group_id, not an embed (athlete_follows in the sibling
    // /connections route is the one with the double-FK ambiguity; this join
    // is a single, ordinary FK and has no such issue, but a second query
    // keeps this route's shape identical regardless).
    let group: PublicProfileGroupRow | null = null;
    if (athlete.group_id) {
      const { data: groupRow, error: groupError } = await supabase
        .from('groups')
        .select('name')
        .eq('id', athlete.group_id)
        .maybeSingle();
      if (groupError) throw groupError;
      group = groupRow;
    }

    // The academy band (דבוקה) and the personal coach — looked up ONLY for an
    // academy trainee. Two extra round trips that a regular member never pays,
    // and the shaping drops both anyway for a non-academy athlete, so querying
    // them unconditionally would be work spent on a field guaranteed to be null.
    let band: PublicProfileBandRow | null = null;
    let coach: PublicProfileCoachRow | null = null;
    if (athlete.is_academy) {
      if (athlete.academy_band_id) {
        const { data: bandRow } = await supabase
          .from('academy_bands')
          .select('band_number, name, goal')
          .eq('id', athlete.academy_band_id)
          .maybeSingle();
        band = bandRow;
      }
      // Every coach of a shared trainee, names only ("Dana ו־Guy").
      const coachIds = await coachIdsOf(supabase, athlete.id, athlete.academy_coach_id ?? null);
      if (coachIds.length) {
        // Name only. The coach is another athlete row, and everything else on it
        // is as private as the one this route is already being careful about.
        const { data: coachRows } = await supabase
          .from('athletes')
          .select('id, name')
          .in('id', coachIds);
        const nameOf = new Map(((coachRows || []) as Array<{ id: string; name: string | null }>).map((r) => [r.id, r.name]));
        const names = coachIds.map((id) => nameOf.get(id)).filter((n): n is string => !!n);
        coach = names.length ? { name: joinHebrewList(names) } : null;
      }
    }

    return NextResponse.json(
      buildPublicProfile(athlete as PublicProfileAthleteRow, group, band, coach),
    );
  } catch (error) {
    console.error('Failed to fetch public athlete profile:', errorCode(error));
    return NextResponse.json({ error: 'Failed to fetch public athlete profile' }, { status: 500 });
  }
}
