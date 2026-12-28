import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireAthlete, authError } from '@/lib/auth-session';
import { isVisibleTo } from '@/lib/events/lifecycle';
import { rsvpClosed, rsvpDecision, type RsvpClosed } from '@/lib/events/rsvp';
import { rebalanceWaitlist } from '@/lib/events/rsvp-server';
import { withEventRsvpLock } from '@/lib/events/rsvp-lock';
import { eventCancelled } from '@/lib/events/cancelled';
import { israelToday } from '@/lib/utils';
import { errorCode } from '@/lib/errors/swallowed';

type RegistrationRow = { id: string; event_id: string; athlete_id: string; status: string; created_at: string };

// A lease another RSVP on this event still holds after the wait: try again in a second
// (the native outbox resends on 503). Never a silent over-booking.
const busy = () => NextResponse.json({ error: 'busy', retryable: true }, { status: 503, headers: { 'Retry-After': '1' } });

const CLOSED: Record<RsvpClosed | 'event_cancelled', string> = {
  event_cancelled: 'האירוע בוטל, אי אפשר להירשם אליו',
  event_over: 'האירוע כבר הסתיים, אי אפשר להירשם אליו',
  registration_closed: 'ההרשמה לאירוע נסגרה',
};

export const dynamic = 'force-dynamic';

async function capacitySummary(
  supabase: ReturnType<typeof createServerClient>,
  eventId: string,
  capacity: number | null,
) {
  const [{ count: registeredCount }, { count: waitlistCount }] = await Promise.all([
    supabase
      .from('event_registrations')
      .select('id', { count: 'exact', head: true })
      .eq('event_id', eventId)
      .eq('status', 'registered'),
    supabase
      .from('event_registrations')
      .select('id', { count: 'exact', head: true })
      .eq('event_id', eventId)
      .eq('status', 'waitlisted'),
  ]);
  return {
    registeredCount: registeredCount || 0,
    waitlistCount: waitlistCount || 0,
    capacity,
  };
}

// POST /api/events/[id]/register — the caller registers themselves.
//
// Security: always uses the authenticated athlete's own id from
// requireAthlete(), never a client-supplied athleteId — otherwise anyone
// could register (or bump) another member's spot.
//
// Waitlist gate: counts OTHER athletes' current `registered` rows against
// capacity (excludes the caller's own row), so re-registering after a cancel
// never wrongly waitlists someone due to their own stale prior row. Re-
// registering also refreshes `created_at`, so a lapsed member who rejoins the
// waitlist queues behind existing waitlisted members rather than jumping the
// line on an old timestamp.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);

  try {
    const { id: eventId } = await params;
    const supabase = createServerClient();

    const { data: event, error: eventError } = await supabase
      .from('events')
      .select('*')
      .eq('id', eventId)
      .maybeSingle();
    if (eventError) throw eventError;
    // v2: no RSVP to a draft / not-yet-live event (it reads as missing).
    if (event && !isVisibleTo(event, !!auth.user.isStaff, new Date())) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }
    if (!event) return NextResponse.json({ error: 'Event not found' }, { status: 404 });

    // Over, or registration closed: nobody new. Whoever is already in, or waiting, gets their own
    // state back below (a resend after a lost answer); cancelling (DELETE) is never refused.
    let closed: RsvpClosed | 'event_cancelled' | null = rsvpClosed(event, israelToday());

    // Q-178: the count below and the write after it are one decision — two members tapping
    // for the last spot at once both counted it free and the event went over capacity. They
    // now take turns per event (lib/events/rsvp-lock).
    const locked = await withEventRsvpLock(supabase, eventId, async () => {
      // Read in this turn: a cancel counts whom to tell in the same one.
      if (await eventCancelled(supabase, eventId)) closed = 'event_cancelled';
      // Fill any free spots from the waitlist, oldest first, BEFORE deciding this caller (QA 29.11
      // #9). A rebalance that failed after a cancel or a capacity edit is never retried otherwise,
      // and the free spot then went to whoever tapped "coming" next — a waitlisted member jumping
      // the older waiters, or a newcomer jumping all of them. Best-effort: the decision below still
      // counts what is actually registered.
      if (!closed) try { await rebalanceWaitlist(supabase, eventId, event.capacity ?? null); } catch (e) { console.error('register: waitlist rebalance failed:', errorCode(e)); }

      const { count: othersRegistered, error: countError } = await supabase
        .from('event_registrations')
        .select('id', { count: 'exact', head: true })
        .eq('event_id', eventId)
        .eq('status', 'registered')
        .neq('athlete_id', auth.user.athleteId);
      if (countError) throw countError;

      const { data: existing, error: exErr } = await supabase
        .from('event_registrations')
        .select('id, event_id, athlete_id, status, created_at')
        .eq('event_id', eventId)
        .eq('athlete_id', auth.user.athleteId)
        .maybeSingle();
      if (exErr) throw exErr;

      // Idempotent (lib/events/rsvp.ts): a repeat tap changes nothing, and a waitlisted
      // member keeps their place in line instead of being re-queued at the back.
      const decision = rsvpDecision(existing, othersRegistered || 0, event.capacity);
      let registration = existing as RegistrationRow | null;
      if (closed && decision.action === 'write') return 'closed' as const;
      if (!closed && decision.action === 'promote' && existing) {
        const { data, error } = await supabase.from('event_registrations')
          .update({ status: 'registered' }).eq('id', existing.id)
          .select('id, event_id, athlete_id, status, created_at').single();
        if (error) throw error;
        registration = data as RegistrationRow;
      } else if (decision.action === 'write') {
        const { data, error } = await supabase
          .from('event_registrations')
          .upsert(
            {
              event_id: eventId,
              athlete_id: auth.user.athleteId,
              status: decision.status,
              created_at: new Date().toISOString(),
            },
            { onConflict: 'event_id,athlete_id' },
          )
          .select('id, event_id, athlete_id, status, created_at')
          .single();
        if (error) throw error;
        registration = data as RegistrationRow;
      }
      return registration;
    });
    if (!locked.ok) return busy();
    const registration = locked.value;
    if (closed && registration === 'closed') return NextResponse.json({ error: CLOSED[closed], code: closed }, { status: 409 });
    if (!registration || registration === 'closed') throw new Error('registration missing after RSVP');

    const summary = await capacitySummary(supabase, eventId, event.capacity);

    return NextResponse.json({
      registration: {
        id: registration.id,
        eventId: registration.event_id,
        athleteId: registration.athlete_id,
        status: registration.status,
        createdAt: registration.created_at,
      },
      ...summary,
    });
  } catch (error) {
    console.error('Failed to register for event:', errorCode(error));
    return NextResponse.json({ error: 'Failed to register for event' }, { status: 500 });
  }
}

// DELETE /api/events/[id]/register — the caller cancels their own
// registration (`status='cancelled'`). If they were actually `registered`
// (not just `waitlisted`) and the event has a capacity, promotes the oldest
// `waitlisted` row (by created_at) into the freed `registered` spot — the
// "spot opens up" promotion described in the migration's schema comment.
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);

  try {
    const { id: eventId } = await params;
    const supabase = createServerClient();

    const [
      { data: existing, error: existingError },
      { data: event, error: eventError },
    ] = await Promise.all([
      supabase
        .from('event_registrations')
        .select('id, status')
        .eq('event_id', eventId)
        .eq('athlete_id', auth.user.athleteId)
        .maybeSingle(),
      supabase.from('events').select('capacity').eq('id', eventId).maybeSingle(),
    ]);
    if (existingError) throw existingError;
    if (eventError) throw eventError;
    if (!event) return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    if (!existing || existing.status === 'cancelled') {
      return NextResponse.json({ error: 'Registration not found' }, { status: 404 });
    }

    // Under the same per-event lease as POST, so the freed spot is filled from the waitlist
    // without a concurrent RSVP taking it too.
    const locked = await withEventRsvpLock(supabase, eventId, async () => {
      // Re-read under the lease: a waitlisted row may have been promoted since the read
      // above, and then cancelling it DOES free a spot.
      const { data: now, error: nowErr } = await supabase
        .from('event_registrations').select('id, status').eq('id', existing.id).maybeSingle();
      if (nowErr) throw nowErr;
      if (!now || now.status === 'cancelled') return [] as string[];
      // Conditional on that status: of two cancels at once (a double tap, the outbox
      // resending, or the lock not applied yet) only the one that flips the row frees a
      // spot and rebalances; the other answers success with nobody promoted.
      const { data: flipped, error: cancelError } = await supabase
        .from('event_registrations')
        .update({ status: 'cancelled' })
        .eq('id', existing.id)
        .eq('status', now.status)
        .select('id');
      if (cancelError) throw cancelError;
      if (!flipped || flipped.length === 0) return [] as string[];

      // Only cancelling a truly `registered` row frees a spot. Rebalance to the CURRENT
      // capacity rather than promoting exactly one, so a capacity raised since the last
      // cancel is filled too (lib/events/rsvp.ts).
      return now.status === 'registered' ? await rebalanceWaitlist(supabase, eventId, event.capacity) : [];
    });
    if (!locked.ok) return busy();
    const promoted = locked.value;
    const promotedAthleteId: string | null = promoted[0] ?? null;

    const summary = await capacitySummary(supabase, eventId, event.capacity);
    return NextResponse.json({ success: true, promotedAthleteId, promotedAthleteIds: promoted, ...summary });
  } catch (error) {
    console.error('Failed to cancel event registration:', errorCode(error));
    return NextResponse.json({ error: 'Failed to cancel event registration' }, { status: 500 });
  }
}
