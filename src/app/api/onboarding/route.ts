import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { pushReach } from '@/lib/push';
import { authError, requireSession } from '@/lib/auth-session';
import { computeSetupState } from '@/lib/onboarding/setup-tasks';
import { phoneAppState } from '@/lib/onboarding/phone-app';
import { missingCard } from '@/lib/onboarding/missing-card';
import { KIT_SIZE_COLUMNS_100, kitSizeSetupInput } from '@/lib/kit-sizes';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// ═════════════════════════════════════════════════════════════════════════════
// GET  /api/onboarding — "is this person still new, and what's missing?"
// POST /api/onboarding — mark the tour seen / mark setup acknowledged
//
// No `?id=` parameter on purpose. This is self-only, keyed off the verified
// Supabase session, so there is nothing to point at somebody else — the
// projection carries phone/birth-date presence and would otherwise be a
// completeness oracle over the whole club.
//
// Never returns garmin_auth/strava_auth themselves, only whether they're set.
// ═════════════════════════════════════════════════════════════════════════════

// The two columns from migration 078. Selected separately from the rest because
// this route has to keep working on an environment where 078 hasn't been pasted
// in yet (migrations here are applied by hand) — same "not migrated yet"
// tolerance as /api/athletes/me and /api/athletes/notification-prefs.
const BASE_COLUMNS =
  'id, garmin_auth:has_garmin, strava_auth:has_strava, data_source, avatar_url, phone, birth_date, gender, shirt_size, shoe_size, group_id, active_shoe_id, is_academy, created_at';
const PRE_100_COLUMNS = `${BASE_COLUMNS}, onboarding_tour_seen_at, onboarding_completed_at`;
// 100's kit sizes sit outside PRE_100 so the retry below can drop THEM without also
// dropping 078's tour flags — losing those makes the tour replay, and this route
// already treats that as the outcome worth avoiding (see the comment near tourSeen).
const FULL_COLUMNS = `${PRE_100_COLUMNS}, ${KIT_SIZE_COLUMNS_100}`;

/** '42703' = Postgres undefined_column; 'PGRST204' = PostgREST's schema cache. */
function isMissingColumn(code?: string) {
  return code === '42703' || code === 'PGRST204';
}

export async function GET(request: Request) {
  try {
    const auth = await requireSession(request);
    if (!auth.ok) return authError(auth);

    // Staff that live only in the legacy `coaches` table have no athlete row to
    // score. Nothing to onboard, and nothing to nag them about.
    if (!auth.user.athleteId) {
      return NextResponse.json({ applicable: false });
    }
    // The admin account is not a member. It has an athlete row only so the app can
    // be driven with it, runs nothing, wears no kit and connects no watch, so a
    // setup score on it can never reach the end and nagged forever (feedback #70:
    // "1/4 to complete" in the admin's header). No score, no card, no tour.
    // Coaches stay in: they train, and the club asks for their sizes too.
    if (auth.user.role === 'admin') {
      return NextResponse.json({ applicable: false });
    }

    const supabase = createServerClient();

    // Every read here used to wait for the one before it (four function↔DB round
    // trips, ~1 s from iad1 to Tokyo). Only the group name needs the row, so the
    // push count rides along with the row and the phone-app state with the group.
    // `.then` is what sends it: a query builder goes out only when awaited, and
    // this one is awaited after the row (lab 2026-10-16 caught it still in series).
    // A browser or the iPhone app (S93). null = the read failed.
    const athleteId = auth.user.athleteId;
    const pushRead = pushReach([athleteId], { anyStatus: true }).then((r) => r && (r.get(athleteId)?.devices ?? 0));
    // The phone-app state needs only the push count, so it starts as soon as that lands —
    // alongside the row, not after it (one wave fewer on this every-screen read).
    const phoneRead = pushRead.then((n) => phoneAppState(athleteId, n ?? 0, new URL(request.url).origin));

    // `native_completeness_card` (off): sent now, beside the row. Never throws.
    const cardRead = missingCard(supabase, { ...auth.user, athleteId: auth.user.athleteId });

    let migrated = true;
    let { data: row, error } = await supabase
      .from('athletes')
      .select(FULL_COLUMNS)
      .eq('id', auth.user.athleteId)
      .single();

    if (isMissingColumn(error?.code)) {
      ({ data: row, error } = await supabase
        .from('athletes')
        .select(PRE_100_COLUMNS)
        .eq('id', auth.user.athleteId)
        .single());
      // `migrated` tracks 078 specifically (it gates the tour flags below), so only
      // the second step down clears it — missing 100 columns say nothing about 078.
      if (isMissingColumn(error?.code)) {
        migrated = false;
        ({ data: row, error } = await supabase
          .from('athletes')
          .select(BASE_COLUMNS)
          .eq('id', auth.user.athleteId)
          .single());
      }
    }

    if (error || !row) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const athlete = row as Record<string, unknown>;

    // Not read is not "notifications off": no checklist this time, rather than a wrong task in it.
    const pushCount = await pushRead;
    if (pushCount === null) throw new Error('push devices could not be read');

    // Separate read rather than a nested select: the FK alias for groups differs
    // between environments here, and a bad embed fails the whole request.
    const [groupName, phoneApp, card] = await Promise.all([
      athlete.group_id
        ? supabase
            .from('groups')
            .select('name')
            .eq('id', athlete.group_id as string)
            .maybeSingle()
            .then(({ data: group }) => (group?.name as string | undefined) || null)
        : Promise.resolve(null),
      phoneRead,
      cardRead,
    ]);

    const state = computeSetupState({
      hasGarminAuth: !!athlete.garmin_auth,
      hasStravaAuth: !!athlete.strava_auth,
      dataSource: (athlete.data_source as string) || null,
      avatarUrl: (athlete.avatar_url as string) || null,
      phone: (athlete.phone as string) || null,
      birthDate: (athlete.birth_date as string) || null,
      gender: (athlete.gender as string) || null,
      shirtSize: (athlete.shirt_size as string) || null,
      ...kitSizeSetupInput(athlete),
      shoeSize: (athlete.shoe_size as string) || null,
      pushSubscriptions: pushCount,
      groupName,
      hasActiveShoe: !!athlete.active_shoe_id,
    }, {
      // An academy-only trainee has no club pack to wait for (academy-dash.html).
      academyOnly: athlete.is_academy === true && !athlete.group_id,
    });

    // Before 078 lands: nobody has been marked, so everyone reads as new and the
    // tour would replay on every open. Reporting tourSeen: true in that window
    // is the safer wrong answer — a tour that never runs beats one that can't be
    // dismissed. The card still shows, because it's derived and always correct.
    const tourSeenAt = migrated ? ((athlete.onboarding_tour_seen_at as string) || null) : null;
    const completedAt = migrated ? ((athlete.onboarding_completed_at as string) || null) : null;

    return NextResponse.json({
      applicable: true,
      migrated,
      tourSeen: migrated ? !!tourSeenAt : true,
      tourSeenAt,
      // lib/onboarding-surface: "new member" (tour) vs returning (What's New), and the signup day.
      memberSince: (athlete.created_at as string) || null,
      completed: !!completedAt,
      completedAt,
      ...state,
      phoneApp,
      ...(card ? { card } : {}),
    });
  } catch (err) {
    console.error('Failed to resolve onboarding state:', errorCode(err));
    return NextResponse.json({ error: 'Failed to resolve onboarding state' }, { status: 500 });
  }
}

// POST { markTourSeen?: boolean, markCompleted?: boolean }
//
// Both are one-way and idempotent: the columns are only ever stamped, never
// cleared. Replaying the tour or bringing the card back is a deliberate reset,
// which is a SQL statement an admin runs (see the RESET block at the foot of
// migration 078) — not something a client request can ask for, or a stray
// double-tap could undo.
export async function POST(request: Request) {
  try {
    const auth = await requireSession(request);
    if (!auth.ok) return authError(auth);
    if (!auth.user.athleteId) {
      return NextResponse.json({ error: 'This account has no athlete profile' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const { markTourSeen, markCompleted, resetForTest } = body as { markTourSeen?: boolean; markCompleted?: boolean; resetForTest?: boolean };

    // `?onb=reset` (components/onboarding/OnboardingTestReset): the super user
    // walking the first run again as if new — the tour is once per account, so
    // without this it can only ever be seen once, by anybody, including the one
    // person testing it. His own row only; nobody else can.
    if (resetForTest) {
      if (!auth.user.isSuperUser) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      const { error } = await createServerClient().from('athletes')
        .update({ onboarding_tour_seen_at: null, onboarding_completed_at: null }).eq('id', auth.user.athleteId);
      if (error) throw error;
      return NextResponse.json({ ok: true, reset: true });
    }
    if (!markTourSeen && !markCompleted) {
      return NextResponse.json({ error: 'Nothing to mark' }, { status: 400 });
    }

    const now = new Date().toISOString();
    const updates: Record<string, string> = {};
    if (markTourSeen) updates.onboarding_tour_seen_at = now;
    if (markCompleted) updates.onboarding_completed_at = now;

    const supabase = createServerClient();
    const { error } = await supabase.from('athletes').update(updates).eq('id', auth.user.athleteId);

    if (isMissingColumn(error?.code)) {
      // 501, not 500: the request was fine, the column isn't there yet. The
      // client treats this as "couldn't remember that" and moves on rather than
      // showing an error — see FirstRunTour's dismiss handler.
      return NextResponse.json(
        { error: 'Onboarding columns not migrated yet (run supabase/migrations/078_onboarding_state.sql)' },
        { status: 501 },
      );
    }
    if (error) throw error;

    return NextResponse.json({ ok: true, ...updates });
  } catch (err) {
    console.error('Failed to save onboarding state:', errorCode(err));
    return NextResponse.json({ error: 'Failed to save onboarding state' }, { status: 500 });
  }
}
