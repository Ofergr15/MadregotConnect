import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireAthlete, authError } from '@/lib/auth-session';
import { notifyAthlete } from '@/lib/push';
import { keyed, stillToTell } from '@/lib/notifications/told';
import { meetupJoinedCopy, meetupAcceptedCopy, meetupRequestCopy, meetupPromotedCopy } from '@/lib/notifications/copy';
import { israelNow, israelToday } from '@/lib/utils';
import { isJoinableMeetup, isUpcomingMeetup } from '@/lib/runs/meetups';
import { readRun, rosterFull, factsFor, visibleTo, type MeetupRow } from '@/lib/runs/meetups-server';
import { decideJoin, nextFromWaitlist, parseVisibility } from '@/lib/runs/together';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * Joining, leaving and the host answering. Every verb derives its actor from the
 * session — never an id in the body.
 *
 * v3 (migration 190): club/squad joins are instant, private runs wait on the host,
 * a full run waitlists. Capacity is enforced with insert-then-recount: two people
 * taking the last place at once both insert 'accepted', both re-read the accepted rows
 * ordered by created_at, and whoever is past capacity demotes THEMSELVES to the
 * waitlist — so the run never ends up over capacity without a lock.
 */

const MEETUP_URL = '/dashboard/run-together';
type Db = ReturnType<typeof createServerClient>;

const joinable = (m: MeetupRow) => isJoinableMeetup({ date: m.date, startTime: m.start_time, status: m.status }, { today: israelToday(), ...israelNow() });

/** Out of the run, or off its list. Pre-190 'left' isn't allowed: deleted as before. */
async function takeOut(db: Db, meetupId: string, athleteId: string): Promise<void> {
  let { error } = await db.from('run_meetup_requests').update({ status: 'left' }).eq('meetup_id', meetupId).eq('athlete_id', athleteId);
  if (error) ({ error } = await db.from('run_meetup_requests').delete().eq('meetup_id', meetupId).eq('athlete_id', athleteId));
  if (error) throw error;
}

/** Re-count after an insert; anyone accepted past capacity (by created_at) goes to the waitlist. Not counted, or not moved there = an error. */
async function enforceCapacity(db: Db, m: MeetupRow, athleteId: string): Promise<'accepted' | 'waitlist'> {
  if (m.capacity == null) return 'accepted';
  const { data, error } = await db.from('run_meetup_requests').select('athlete_id, created_at, id').eq('meetup_id', m.id).eq('status', 'accepted').order('created_at').order('id');
  if (error) throw error;
  const order = ((data || []) as Array<{ athlete_id: string }>).map((r) => r.athlete_id).filter((a) => a !== m.host_athlete_id);
  const places = m.capacity - 1; // the host holds one
  if (order.indexOf(athleteId) < places) return 'accepted';
  const { error: fullError } = await db.from('run_meetup_requests').update({ status: 'waitlist' }).eq('meetup_id', m.id).eq('athlete_id', athleteId);
  if (fullError) throw fullError;
  return 'waitlist';
}

/** Is there a place for them beside everybody else who is in? Whoever is in may have been told so: they keep their place, also when they asked later. */
async function hasPlace(db: Db, m: MeetupRow, athleteId: string): Promise<boolean> {
  if (m.capacity == null) return true;
  const { data, error } = await db.from('run_meetup_requests').select('athlete_id').eq('meetup_id', m.id).eq('status', 'accepted');
  if (error) throw error;
  const others = ((data || []) as Array<{ athlete_id: string }>).filter((r) => r.athlete_id !== athleteId && r.athlete_id !== m.host_athlete_id);
  return others.length < m.capacity - 1; // the host holds one
}

/** The host answers somebody who is not there any more. A no has nothing left to do: 200, and the app reads the list again. A yes: 410, because the app says for 409 and 404 that the run is not open or not there, and the run is fine. */
const theyLeft = (answer: 'accepted' | 'declined') => (answer === 'declined'
  ? NextResponse.json({ status: 'left' })
  : NextResponse.json({ error: 'They already left', code: 'left' }, { status: 410 }));

/** "A place opened", as a yes from the host finds it: whoever heard that knows they are in. */
const PROMOTED = 'meetup_promoted';
const promotedId = (requestId: string) => `${requestId}:promoted`;

/** An open place goes to the first on the waitlist, who is told. Who was moved up, or null: no place, nobody waiting, or somebody else moved them. */
async function moveUpFirst(db: Db, meetupId: string): Promise<string | null> {
  const { meetup, reqs } = await readRun(db, meetupId);
  // Nobody is moved up into a run that has already gone.
  if (!meetup || meetup.status !== 'open' || !joinable(meetup)) return null;
  const next = nextFromWaitlist(reqs.map((r) => ({ athleteId: r.athlete_id, status: r.status, createdAt: r.created_at || '' })), meetup.capacity ?? null);
  if (!next) return null;
  const { data: moved } = await db.from('run_meetup_requests').update({ status: 'accepted' })
    .eq('meetup_id', meetupId).eq('athlete_id', next).eq('status', 'waitlist').select('id');
  if (!moved?.length) return null;
  await notifyAthlete({
    athleteId: next, kind: PROMOTED, ...keyed(PROMOTED, promotedId(moved[0].id), next), url: `${MEETUP_URL}/${meetupId}`, tag: `meetup-${meetupId}`, category: 'teammates',
    copy: (locale) => meetupPromotedCopy(locale, { startTime: meetup.start_time, title: locale === 'he' ? 'הריצה' : 'The run' }),
  }).catch(() => {});
  return next;
}

// POST /api/runs/meetups/requests { meetupId } → { status: 'accepted' | 'pending' | 'waitlist' }
export async function POST(request: Request) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);
  try {
    const body = await request.json().catch(() => ({}));
    const meetupId = typeof body.meetupId === 'string' ? body.meetupId.trim() : '';
    if (!meetupId) return NextResponse.json({ error: 'meetupId is required' }, { status: 400 });
    const me = auth.user.athleteId;
    const db = createServerClient();
    const { meetup, reqs, invites } = await readRun(db, meetupId);
    if (!meetup) return NextResponse.json({ error: 'No such meetup' }, { status: 404 });
    // Test accounts (App Review): a test host's run doesn't exist for a real member, and a real
    // host's run doesn't exist for a test caller — joining would push the real host the
    // reviewer's name (same rule as GET /api/runs/meetups/[id]). Staff unchanged.
    if (!(await callerVisibility(db, { athleteId: me, isStaff: auth.user.isStaff })).sees(meetup.host_athlete_id)) {
      return NextResponse.json({ error: 'No such meetup', code: 'not_found' }, { status: 404 });
    }
    const ros = await rosterFull(db);
    const f = factsFor(meetup, reqs, invites, me);
    if (!visibleTo(meetup, f, { id: me, groupId: ros.groupOf.get(me) ?? null }, ros.groupOf.get(meetup.host_athlete_id))) return NextResponse.json({ error: 'No such meetup' }, { status: 404 });
    // Already accepted and asking again (a resend after a lost answer) is not joining late: answered below.
    if (!joinable(meetup) && !(f.myStatus === 'accepted' && isUpcomingMeetup({ date: meetup.date, status: meetup.status }, israelToday()))) {
      return NextResponse.json({ error: 'This run is no longer open' }, { status: 409 });
    }
    if (meetup.host_athlete_id === me) return NextResponse.json({ error: 'You are the host' }, { status: 400 });
    // Idempotent: already in (or already asked / queued) → same answer, no second push.
    if (f.myStatus === 'accepted' || f.myStatus === 'pending' || f.myStatus === 'waitlist') return NextResponse.json({ status: f.myStatus });
    // A host's "no" is not reopened by asking again.
    if (f.myStatus === 'declined') return NextResponse.json({ status: 'declined' });

    const visibility = parseVisibility(meetup.visibility, meetup.audience);
    let status: 'accepted' | 'pending' | 'waitlist' = decideJoin({ visibility, capacity: meetup.capacity ?? null, acceptedCount: f.joinedIds.length });
    // created_at reset so a re-join after leaving queues at the back.
    const { error } = await db.from('run_meetup_requests').upsert(
      { meetup_id: meetupId, athlete_id: me, status, created_at: new Date().toISOString() },
      { onConflict: 'meetup_id,athlete_id' },
    );
    if (error) {
      // Pre-190 the status check refuses 'waitlist': join as before.
      if (status === 'waitlist') {
        status = 'accepted';
        const r2 = await db.from('run_meetup_requests').upsert({ meetup_id: meetupId, athlete_id: me, status }, { onConflict: 'meetup_id,athlete_id' });
        if (r2.error) throw r2.error;
      } else throw error;
    }
    if (status === 'accepted') {
      try {
        status = await enforceCapacity(db, meetup, me);
      } catch (err) {
        // Saved as in, and nobody knows if there is a place: taken back, or the next try would answer that they are in.
        // Whoever went to the waitlist because of it meanwhile gets the place.
        try {
          await takeOut(db, meetupId, me);
          await moveUpFirst(db, meetupId);
        } catch (e) {
          console.error('Meetup join not taken back, or its place not given on:', errorCode(e));
        }
        throw err;
      }
    }

    if (status !== 'waitlist') {
      try {
        const person = ros.people.get(me);
        await notifyAthlete({
          athleteId: meetup.host_athlete_id, kind: status === 'pending' ? 'meetup_request' : 'meetup_joined', actorAthleteId: me,
          url: `${MEETUP_URL}/${meetupId}`, tag: `meetup-join-${meetupId}`, category: 'teammates', icon: person?.avatarUrl || undefined,
          copy: (locale) => status === 'pending'
            ? meetupRequestCopy(locale, { name: person?.name, date: meetup.date, startTime: meetup.start_time })
            : meetupJoinedCopy(locale, { name: person?.name, date: meetup.date, startTime: meetup.start_time, place: meetup.location, going: f.joinedIds.length + 2, today: israelToday() }),
        });
      } catch { /* best-effort */ }
    }
    return NextResponse.json({ status });
  } catch (err: unknown) {
    console.error('Meetup request error:', errorCode(err));
    return NextResponse.json({ error: 'Failed to send request' }, { status: 500 });
  }
}

// DELETE /api/runs/meetups/requests?meetupId=<id> — leave (or withdraw an ask / leave the
// waitlist). A place that opens goes to the first waitlister, who is pushed.
export async function DELETE(request: Request) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);
  try {
    const meetupId = (new URL(request.url).searchParams.get('meetupId') || '').trim();
    if (!meetupId) return NextResponse.json({ error: 'meetupId is required' }, { status: 400 });
    const db = createServerClient();
    const me = auth.user.athleteId;
    await takeOut(db, meetupId, me);
    await moveUpFirst(db, meetupId);
    return NextResponse.json({ status: null });
  } catch (err: unknown) {
    console.error('Meetup request withdraw error:', errorCode(err));
    return NextResponse.json({ error: 'Failed to withdraw request' }, { status: 500 });
  }
}

// PATCH /api/runs/meetups/requests { requestId, status: 'accepted' | 'declined' } — the host answers (private runs).
export async function PATCH(request: Request) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);
  try {
    const body = await request.json().catch(() => ({}));
    const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
    // Or by athlete — the native host sheet knows people, not request ids.
    const meetupIdIn = typeof body.meetupId === 'string' ? body.meetupId.trim() : '';
    const athleteIdIn = typeof body.athleteId === 'string' ? body.athleteId.trim() : '';
    const status = body.status === 'accepted' || body.status === 'declined' ? body.status : null;
    if ((!requestId && !(meetupIdIn && athleteIdIn)) || !status) {
      return NextResponse.json({ error: 'requestId (or meetupId + athleteId) and a valid status are required' }, { status: 400 });
    }
    const db = createServerClient();
    let q = db.from('run_meetup_requests').select('id, athlete_id, meetup_id, status, created_at');
    q = requestId ? q.eq('id', requestId) : q.eq('meetup_id', meetupIdIn).eq('athlete_id', athleteIdIn);
    const { data: reqRow, error: reqError } = await q.maybeSingle();
    if (reqError) throw reqError;
    if (!reqRow) return NextResponse.json({ error: 'No such request' }, { status: 404 });
    const { data: meetup, error: meetupError } = await db.from('run_meetups').select('*').eq('id', reqRow.meetup_id).maybeSingle();
    if (meetupError) throw meetupError;
    const m = meetup as MeetupRow | null;
    if (!m || m.host_athlete_id !== auth.user.athleteId) return NextResponse.json({ error: 'Not your meetup' }, { status: 403 });

    if (reqRow.status === 'left') return theyLeft(status);
    // A first yes to a run that is off or over would bring somebody to nothing: refused as joining it is. A repeat is answered below.
    if (status === 'accepted' && reqRow.status !== 'accepted' && !joinable(m)) return NextResponse.json({ error: 'This run is no longer open', code: 'closed' }, { status: 409 });

    // The same answer again (a second tap, a resend after a lost answer) matches no row: nothing changes, and a yes is told only if it was not then.
    const { data: changed, error } = await db.from('run_meetup_requests').update({ status }).eq('id', reqRow.id).neq('status', status).neq('status', 'left').select('id');
    if (error) throw error;
    const kind = 'meetup_accepted', objectId = `${reqRow.id}:accepted`;
    let final: string = status;
    if (changed?.length) {
      // Saved first, counted after, as a join: several at once can all find the run full, so the places they left are filled from the waitlist.
      if (status === 'accepted' && !(await hasPlace(db, m, reqRow.athlete_id))) {
        const { error: fullError } = await db.from('run_meetup_requests').update({ status: 'waitlist' }).eq('id', reqRow.id).eq('status', 'accepted');
        if (fullError) throw fullError;
        for (let i = 0; i < 5 && await moveUpFirst(db, m.id); i++);
        // Whoever was moved up has heard it there: answered now, with where they stand.
        const { data: now, error: nowError } = await db.from('run_meetup_requests').select('status').eq('id', reqRow.id).maybeSingle();
        if (nowError) throw nowError;
        if (now?.status === 'left') return theyLeft(status);
        return NextResponse.json({ status: now?.status ?? 'waitlist' });
      }
    } else {
      const { data: same, error: sameError } = await db.from('run_meetup_requests').select('status').eq('id', reqRow.id).maybeSingle();
      if (sameError) throw sameError;
      if (same?.status === 'left') return theyLeft(status);
      // A run that is off or over is not news. Somebody who left and asked again has the same row with a new created_at: a yes from before it was to the first ask.
      if (status !== 'accepted' || !joinable(m)) return NextResponse.json({ status });
      const since = reqRow.created_at ?? undefined;
      const untold = await Promise.all([stillToTell(kind, { objectId, since }, [reqRow.athlete_id]), stillToTell(PROMOTED, { objectId: promotedId(reqRow.id), since }, [reqRow.athlete_id])]);
      if (untold.some((who) => !who.length)) return NextResponse.json({ status });
      // Nobody is moved by a repeat. The first yes may have put them on the waitlist meanwhile, or stopped before it counted the places.
      const { data: now, error: nowError } = await db.from('run_meetup_requests').select('status').eq('id', reqRow.id).maybeSingle();
      if (nowError) throw nowError;
      if (!now) return NextResponse.json({ error: 'No such request', code: 'not_found' }, { status: 404 });
      if (now.status === 'left') return theyLeft(status);
      final = now.status;
      if (final === 'accepted' && !(await hasPlace(db, m, reqRow.athlete_id))) return NextResponse.json({ status: final });
    }

    // Accepting notifies; declining does not (a person, not a system, saying no).
    if (final === 'accepted') {
      try {
        const { data: host } = await db.from('athletes').select('name').eq('id', auth.user.athleteId).maybeSingle();
        await notifyAthlete({
          athleteId: reqRow.athlete_id, kind, ...keyed(kind, objectId, reqRow.athlete_id), actorAthleteId: auth.user.athleteId,
          url: `${MEETUP_URL}/${m.id}`, tag: `meetup-accepted-${m.id}`, category: 'teammates',
          copy: (locale) => meetupAcceptedCopy(locale, { name: host?.name, date: m.date, startTime: m.start_time, location: m.location }),
        });
      } catch { /* best-effort */ }
    }
    return NextResponse.json({ status: final });
  } catch (err: unknown) {
    console.error('Meetup answer error:', errorCode(err));
    return NextResponse.json({ error: 'Failed to answer request' }, { status: 500 });
  }
}
