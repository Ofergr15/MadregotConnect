import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireMember } from '@/lib/auth/self-or-staff';
import { requireAthlete, authError } from '@/lib/auth-session';
import { israelToday } from '@/lib/utils';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { notifyAthlete } from '@/lib/push';
import { meetupPostedCopy, meetupCancelledCopy } from '@/lib/notifications/copy';
import { CLUB_SPOTS, KIND_LABEL, TIME_PASSED, hourPassed, validateMeetupDraft, sortMeetups, usualPace, addDaysIso, feedHiddenIds, paceToSeconds } from '@/lib/runs/meetups';
import { rosterFull, toMeetup, factsFor, visibleTo, runBand, type MeetupRow, type RequestRow } from '@/lib/runs/meetups-server';
import { clubSpots, hostStarts, cancelRun } from '@/lib/runs/together-server';
import { isYouthCaller } from '@/lib/youth/world';
import { createFanout, changeFanout, distanceM, homeProximityWarning, jitterArea, parseVisibility, sortNear } from '@/lib/runs/together';
import { errorCode } from '@/lib/errors/swallowed';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { clientIdOf } from '@/lib/api/client-id';

export const dynamic = 'force-dynamic';

/**
 * "ריצות משותפות" — the board. v3 (migration 190, prototype approved 2026-11-21):
 * visibility club | squad | private, filtered HERE; the exact meeting point reaches only
 * the host and the people who joined (toMeetup strips it before serialisation, so it is
 * never in a non-joiner's response); writes take the host from the session.
 */

/** A count that may be missing. */
async function safeRows<T>(q: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await q;
  return error ? [] : ((data || []) as T[]);
}
/** Who is in and who was invited decide which runs are shown and to whom: not read is an error. A table that is not there yet has nobody in it. */
async function sureRows<T>(q: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await q;
  if (error && !isMissingTable(error)) throw error;
  return (data || []) as T[];
}

// GET /api/runs/meetups[?v=3&scope=squad|near|club&lat&lng]
//   → { meetups, today, viewer: { id, pack, groupId, pace }, spots }
// lat/lng (scope=near) are used to sort only and are never echoed or stored.
export async function GET(request: Request) {
  const denied = await requireMember(request);
  if (denied) return denied;
  try {
    const url = new URL(request.url);
    const v3 = url.searchParams.get('v') === '3';
    const scope = url.searchParams.get('scope') || 'club';
    const auth = await requireAthlete(request);
    const viewerId = auth.ok ? auth.user.athleteId : null;
    const db = createServerClient();
    const today = israelToday();
    const [{ data: rows, error }, ros, recent, { data: me }, spots] = await Promise.all([
      db.from('run_meetups').select('*').gte('date', today).order('date'),
      rosterFull(db),
      viewerId
        ? db.from('athlete_activities').select('distance, duration').eq('athlete_id', viewerId)
          .gte('start_time', `${addDaysIso(today, -45)}T00:00:00`).order('start_time', { ascending: false }).limit(40)
        : Promise.resolve({ data: [] }),
      viewerId ? db.from('athletes').select('notification_prefs').eq('id', viewerId).maybeSingle() : Promise.resolve({ data: null }),
      clubSpots(db),
    ]);
    if (error) throw error;
    const allRows = (rows || []) as MeetupRow[];
    const allIds = allRows.map((m) => m.id);
    const [reqsAll, invitesAll, msgs, testIds] = await Promise.all([
      allIds.length ? sureRows<RequestRow>(db.from('run_meetup_requests').select('meetup_id, athlete_id, status, created_at').in('meetup_id', allIds)) : [],
      allIds.length ? sureRows<{ meetup_id: string; athlete_id: string }>(db.from('run_meetup_invites').select('meetup_id, athlete_id').in('meetup_id', allIds)) : [],
      allIds.length ? safeRows<{ meetup_id: string }>(db.from('run_meetup_messages').select('meetup_id').in('meetup_id', allIds)) : [],
      testAccountIds(db),
    ]);
    // Test accounts (migration 201 — the App Review account): their runs, their joins and their
    // requests are not on anyone else's board. Staff and the account itself still see them.
    const hiddenTest = (await callerVisibility(db, { athleteId: viewerId, isStaff: auth.ok && auth.user.isStaff }, testIds)).hidden;
    const reqs = hiddenTest.size ? reqsAll.filter((r) => !hiddenTest.has(r.athlete_id)) : reqsAll;
    const invites = hiddenTest.size ? invitesAll.filter((r) => !hiddenTest.has(r.athlete_id)) : invitesAll;
    const groupId = viewerId ? ros.groupOf.get(viewerId) ?? null : null;
    const viewer = viewerId ? { id: viewerId, groupId } : null;
    const hidden = new Set(feedHiddenIds((me as { notification_prefs?: unknown } | null)?.notification_prefs));
    const msgCount = new Map<string, number>();
    for (const m of msgs) msgCount.set(m.meetup_id, (msgCount.get(m.meetup_id) || 0) + 1);

    let out = allRows.flatMap((m) => {
      if (hiddenTest.has(m.host_athlete_id)) return [];
      const f = factsFor(m, reqs, invites, viewerId);
      if (!visibleTo(m, f, viewer, ros.groupOf.get(m.host_athlete_id))) return [];
      const involved = !!viewerId && (m.host_athlete_id === viewerId || f.myStatus === 'accepted' || f.myStatus === 'waitlist' || f.myStatus === 'pending');
      // A cancelled run stays on the board, greyed, for the people it was cancelled ON (v3 only).
      if (m.status === 'cancelled' && !(v3 && involved)) return [];
      if (v3 && scope === 'squad') {
        const inSquad = (m.squad_id && m.squad_id === groupId) || (groupId && ros.groupOf.get(m.host_athlete_id) === groupId);
        if (!inSquad && !involved) return [];
      }
      return [{ ...toMeetup(m, f.joinedIds, ros.people, viewerId, msgCount.get(m.id) || 0, f), feedHidden: hidden.has(m.id) }];
    });
    out = sortMeetups(out);
    const lat = Number(url.searchParams.get('lat')), lng = Number(url.searchParams.get('lng'));
    if (v3 && scope === 'near' && Number.isFinite(lat) && Number.isFinite(lng) && lat && lng) {
      // Day sections stay in order; within a day, nearest area first.
      const days = [...new Set(out.map((m) => m.date))];
      out = days.flatMap((d) => sortNear(out.filter((m) => m.date === d), { lat, lng }));
    }

    return NextResponse.json({
      meetups: out,
      today,
      viewer: viewerId ? { ...(ros.people.get(viewerId) ?? { id: viewerId, name: '', avatarUrl: null, pack: null }), groupId, pace: usualPace((recent.data || []) as Array<{ distance: number; duration: number }>) } : null,
      // Club-curated public places only. Hosts' custom pins are never offered to others
      // (they used to be — a home corner one host used became everyone's chip).
      spots: spots.map((s) => ({ id: s.id, name: s.name, areaLabel: s.areaLabel, lat: s.lat, lng: s.lng })),
    });
  } catch (err: unknown) {
    console.error('Meetups fetch error:', errorCode(err));
    return NextResponse.json({ error: 'Failed to load meetups' }, { status: 500 });
  }
}

// POST /api/runs/meetups { date, startTime, spotId? | (location, lat, lng), kind?, plannedPace?, plannedPaceTo?,
//   distanceKm?, notes?, visibility?, capacity?, planId?, planDay?, invitedIds?, ackHomeWarning? }
//   → { id } | 409 { error: 'home_proximity' }
//
// `clientId` (optional uuid, one per run somebody publishes): sent again after a lost answer it returns
// the first run, with no second run and no second push. It IS the run's id, so no column is needed and
// the primary key settles two at once.
async function publishedBefore(db: ReturnType<typeof createServerClient>, id: string, hostId: string, invitedIds: string[]) {
  const { data: run, error } = await db.from('run_meetups').select('id, host_athlete_id, status, visibility').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!run) return null;
  if (run.host_athlete_id !== hostId) return NextResponse.json({ error: 'clientId is taken', code: 'client_id_taken' }, { status: 409 });
  // Called off since: it must not read as published. The form takes a new id and the next tap is a new run.
  if (run.status === 'cancelled') return NextResponse.json({ error: 'The run was cancelled', code: 'cancelled' }, { status: 409 });
  // The first request may have stopped before the invites, and then nobody could see a private run.
  if (run.visibility === 'private' && invitedIds.length) {
    const { error: inviteErr } = await db.from('run_meetup_invites').upsert(invitedIds.map((a) => ({ meetup_id: run.id, athlete_id: a })), { onConflict: 'meetup_id,athlete_id', ignoreDuplicates: true });
    if (inviteErr) throw inviteErr;
  }
  return NextResponse.json({ id: run.id, notified: 0, repeat: true });
}

export async function POST(request: Request) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);
  try {
    const body = await request.json().catch(() => ({}));
    const db = createServerClient();
    const today = israelToday();
    const hostId = auth.user.athleteId;
    // U21 youth (migration 414): a youth athlete does not publish a run-together place. Fails closed.
    if (await isYouthCaller(db, auth.user)) return NextResponse.json({ error: 'youth', code: 'youth_no_location' }, { status: 403 });

    const clientId = clientIdOf(body.clientId);
    if (body.clientId != null && !clientId) {
      return NextResponse.json({ error: 'clientId must be a uuid', field: 'clientId' }, { status: 400 });
    }
    const visibility = parseVisibility(body.visibility, body.audience);
    const invitedIds: string[] = visibility === 'private' && Array.isArray(body.invitedIds)
      ? [...new Set((body.invitedIds as unknown[]).filter((x): x is string => typeof x === 'string' && x !== hostId))].slice(0, 40) : [];
    // Before every other rule: its hour may have passed since, and the run is still published.
    const before = clientId ? await publishedBefore(db, clientId, hostId, invitedIds) : null;
    if (before) return before;

    // A club spot fills the place; a custom pin keeps the host's own name for it.
    const spots = await clubSpots(db);
    const spot = typeof body.spotId === 'string' ? spots.find((s) => s.id === body.spotId) : undefined;
    const draft = spot ? { ...body, location: spot.name, lat: spot.lat, lng: spot.lng } : body;
    const parsed = validateMeetupDraft(draft, today);
    if (!parsed.ok) return NextResponse.json({ error: 'invalid', field: parsed.field, reason: parsed.reason }, { status: 400 });
    const v = parsed.value;
    // Today, at an hour that already passed: nobody can come, and the pack was still told.
    if (hourPassed(v.date, v.startTime, new Date())) return NextResponse.json(TIME_PASSED, { status: 400 });
    const paceTo = typeof body.plannedPaceTo === 'string' && paceToSeconds(body.plannedPaceTo) != null ? body.plannedPaceTo.trim() : null;
    const capacity = Number.isInteger(body.capacity) && body.capacity >= 2 && body.capacity <= 60 ? body.capacity : null;
    const planDay = Number.isInteger(body.planDay) && body.planDay >= 0 && body.planDay <= 6 ? body.planDay : null;
    const planId = typeof body.planId === 'string' && planDay != null ? body.planId : null;

    // Custom pin near where the host usually starts = probably home. Warn once; the
    // host may still go ahead (ackHomeWarning) — the exact point only reaches joiners.
    if (!spot && v.lat != null && v.lng != null && body.ackHomeWarning !== true) {
      if (homeProximityWarning({ lat: v.lat, lng: v.lng }, await hostStarts(db, hostId, today))) {
        return NextResponse.json({ error: 'home_proximity' }, { status: 409 });
      }
    }

    const ros = await rosterFull(db);
    const hostGroup = ros.groupOf.get(hostId) ?? null;
    let area: { label: string; lat: number | null; lng: number | null };
    if (spot) area = { label: spot.areaLabel, lat: spot.areaLat, lng: spot.areaLng };
    else if (v.lat != null && v.lng != null) {
      const near = spots.find((s) => distanceM(s, { lat: v.lat!, lng: v.lng! }) < 2000);
      // The jitter seed must not be guessable from the point; a random per-run seed.
      const j = jitterArea(v.lat, v.lng, crypto.randomUUID());
      area = { label: near ? near.areaLabel : 'אזור המפגש', lat: j.lat, lng: j.lng };
    } else area = { label: 'אזור המפגש', lat: null, lng: null };

    const base = {
      ...(clientId ? { id: clientId } : {}),
      host_athlete_id: hostId, date: v.date, start_time: v.startTime, location: v.location,
      planned_pace: v.plannedPace, distance_km: v.distanceKm, notes: v.notes,
    };
    let res = await db.from('run_meetups').insert({
      ...base, kind: v.kind, lat: v.lat, lng: v.lng, audience: visibility === 'squad' ? 'pack' : 'club',
      visibility, squad_id: visibility === 'squad' ? hostGroup : null, capacity, plan_id: planId, plan_day: planDay,
      spot_id: spot?.id ?? null, area_label: area.label, area_lat: area.lat, area_lng: area.lng, planned_pace_to: paceTo,
    }).select('id').single();
    // Before migration 190 the new columns are missing. A private run can't be honoured
    // without them, so refuse rather than post it to the club.
    if (res.error && (res.error as { code?: string }).code === '42703') {
      if (visibility === 'private') return NextResponse.json({ error: 'Private runs need migration 190' }, { status: 503 });
      res = await db.from('run_meetups').insert({ ...base, kind: v.kind, lat: v.lat, lng: v.lng, audience: visibility === 'squad' ? 'pack' : 'club' }).select('id').single();
    }
    if (res.error && clientId && (res.error as { code?: string }).code === '23505') {
      const first = await publishedBefore(db, clientId, hostId, invitedIds);
      if (first) return first;
    }
    if (res.error) throw res.error;
    const id = (res.data as { id: string }).id;
    if (invitedIds.length) await db.from('run_meetup_invites').insert(invitedIds.map((a) => ({ meetup_id: id, athlete_id: a })));

    let notified = 0;
    try {
      const { data: active } = await db.from('athletes').select('id, group_id').eq('status', 'active');
      const { data: acts } = await db.from('athlete_activities').select('athlete_id, distance, duration')
        .gte('start_time', `${addDaysIso(today, -30)}T00:00:00`).limit(1000);
      const byAthlete = new Map<string, Array<{ distance: number; duration: number }>>();
      for (const a of (acts || []) as Array<{ athlete_id: string; distance: number; duration: number }>) byAthlete.set(a.athlete_id, [...(byAthlete.get(a.athlete_id) || []), a]);
      const to = createFanout({
        visibility, squadId: visibility === 'squad' ? hostGroup : null, hostId, invitedIds,
        athletes: ((active || []) as Array<{ id: string; group_id: string | null }>).map((a) => ({ id: a.id, groupId: a.group_id, paceSec: paceToSeconds(usualPace(byAthlete.get(a.id) || [])) })),
        band: runBand({ planned_pace: v.plannedPace, planned_pace_to: paceTo }),
      });
      const host = ros.people.get(hostId);
      await Promise.all(to.map((athleteId) => notifyAthlete({
        athleteId, kind: 'meetup_posted', actorAthleteId: hostId, url: `/dashboard/run-together/${id}`, tag: `meetup-${id}`,
        category: 'teammates', icon: host?.avatarUrl || undefined,
        // The AREA, never the exact point: recipients haven't joined.
        copy: (locale) => meetupPostedCopy(locale, {
          name: host?.name, date: v.date, startTime: v.startTime, place: area.label,
          kind: v.kind ? KIND_LABEL[v.kind] : null, km: v.distanceKm, pace: v.plannedPace, today,
        }),
      }).then(() => { notified++; }).catch(() => {})));
    } catch { /* best-effort */ }
    return NextResponse.json({ id, notified });
  } catch (err: unknown) {
    console.error('Meetup create error:', errorCode(err));
    return NextResponse.json({ error: 'Failed to create meetup' }, { status: 500 });
  }
}

// DELETE /api/runs/meetups?id=<id>[&note=…] — the host cancels. Kept, not deleted (see migration 107).
export async function DELETE(request: Request) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);
  try {
    const sp = new URL(request.url).searchParams;
    const id = (sp.get('id') || '').trim();
    const note = (sp.get('note') || '').trim().slice(0, 200) || null;
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });
    return await cancelRun(createServerClient(), id, auth.user.athleteId, note);
  } catch (err: unknown) {
    console.error('Meetup cancel error:', errorCode(err));
    return NextResponse.json({ error: 'Failed to cancel meetup' }, { status: 500 });
  }
}

