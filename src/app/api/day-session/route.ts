import { NextResponse } from 'next/server';
import { lineReader } from '@/lib/academy/one-line-reader';
import { authError, requireSession } from '@/lib/auth-session';
import { israelNow, israelToday, addDaysToDateStr } from '@/lib/utils';
import { isOnFeed, mayEditDaySession, maySeeDaySession, notifyOnce, readInput, resolveWorkout, shouldNotify, type DaySession } from '@/lib/day-session/model';
import {
  callOffLate, callOffSession, claimNotify, daySessionDevices, daySessionMessage, daySessionRecipients, deleteDaySession, readDaySession, readFromToday, readUpcoming, saveDaySession, sendDaySessionPush, tellOfSession, unmarkNotified,
} from '@/lib/day-session/server';
import { secondsFrom, secondsOfReader, withTheirs } from '@/lib/day-session/second';
import { watchHolders } from '@/lib/day-session/watch';
import { messageApproval } from '@/lib/plan-builder/message-approval';
import { bodyRev } from '@/lib/plan-builder/draft-version';
import { isCalendarDate } from '@/lib/calendar-date';
import { createServerClient } from '@/lib/supabase/server';
import { saveWorkoutsToLibrary } from '@/lib/workouts/library';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';


// "אימון ליום אחד" (mockup manual-day-workout, migration 150).
//
// GET ?date=YYYY-MM-DD   -> { setup, session }   the form: that date's row, published or not
// GET                    -> { setup, sessions }  the feed: published, on now (isOnFeed)
// GET ?list=1            -> { setup, sessions, watches }  the coach's list: today on, published
//                           or not, and how many runners each one is on the watch of (a date
//                           with no number: it could not be read). With `day_session_second` on also `seconds`:
//                           each date's second session (./second), with its `packIds`
// PUT { date, startTime, place, quickText, steps?, title?, description?, nutrition, publish, notify }
//                        -> { session, notified } save the date's row; publish pushes once, to who can see it
//   { notNotified: 'not_read' | 'not_marked' } published, and nobody was told: who can see it, or their devices, could
//                        not be read (after a second try), or the push could not be marked as sent. Publishing again tries again.
//   { notifyUnsure: 'push_failed' } published and marked as sent, but the send broke: the notification may not have
//                        gone out. Publishing again sends nothing, so it is not offered. Never together with notNotified.
// Switch `send_approval_gate`: GET ?date= and the PUT's answer get `messageApproval`: 'needed' = the message to everybody goes out only after an
//   approval, 'unread' = the switch was not read, so promise none. Not there = off. The PUT also answers `messageWaits: true` (this save's
//   message waits) or `messageLost: true` (it could not be put to the owner: not sent, and publishing again tries again); `notified` is false
//   with both. GET ?date= has `messageWaits: true` while the session's message still waits: `notifiedAt` is set then, and nobody was told.
//   To one person alone it goes at once.
//   GET ?date= has `messageNotSent: true`, and `session.notifiedAt` null, when that message was refused or not answered in time: nobody was told,
//   and publishing again asks again. Unpublishing or deleting the session calls off what waits.
//   { updatedAt }        the session the form was opened on (null: that date had none). When the
//                        stored one is another by now: 409 { code: 'session_changed', session },
//                        nothing written. Left out: saved as it is.
//                        Another startTime than the stored one clears the "coach is late" notice, with no push.
// DELETE ?date=YYYY-MM-DD -> { deleted }  the date's row (the watches first, via ./remove)
//
// `steps` are the planner editor's WorkoutStep[] (validateWorkoutSteps): stored as sent, the sentence is NOT re-parsed —
// it stays in quick_text as the coach's own words. Without `steps` the sentence is parsed
// (the form before the editor). `title` empty = the structure's name.
//
// The gate is lib/day-session/model.ts on the VERIFIED session: while DAY_SESSION_FOR_ALL is
// off the super user alone edits and sees; anybody else gets 403 on the form and an empty
// feed answer (the feed must stay quiet, not error). `setup: false` = migration 150 has not
// been pasted, which the form says in words.
export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  const params = new URL(request.url).searchParams;
  const date = params.get('date');
  try {
    if (params.get('list') === '1') {
      if (!mayEditDaySession(auth.user)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      const [{ setup, sessions }, seconds] = await Promise.all([readFromToday(), secondsFrom(createServerClient(), israelToday())]);
      const counts = await Promise.all(sessions.map((s) => watchHolders(s.date).then((h) => h.length).catch(() => null)));
      return NextResponse.json({ setup, sessions, watches: Object.fromEntries(sessions.flatMap((s, i) => (counts[i] === null ? [] : [[s.date, counts[i]]]))), ...(seconds ? { seconds } : {}) });
    }
    if (date !== null) {
      if (!mayEditDaySession(auth.user)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
      const [read, approval] = await Promise.all([readDaySession(date), messageApproval(false)]);
      const s = read.session, said = approval.messageApproval && s?.notifiedAt ? await daySessionMessage(date, s.notifiedAt) : null;
      return NextResponse.json({ ...read, ...approval, ...(said === 'waits' ? { messageWaits: true } : {}), ...(said === 'unsent' && s ? { session: { ...s, notifiedAt: null }, messageNotSent: true } : {}) });
    }
    if (!maySeeDaySession(auth.user)) return NextResponse.json({ setup: true, sessions: [] });
    const today = israelToday();
    const [{ setup, sessions }, theirs] = await Promise.all([readUpcoming(), secondsOfReader(createServerClient(), auth.user.athleteId, today, addDaysToDateStr(today, 1))]);
    const { hour, minute } = israelNow();
    return NextResponse.json({
      setup,
      sessions: withTheirs(sessions, theirs).filter((s) => isOnFeed(s, today, addDaysToDateStr(today, 1), hour * 60 + minute)),
    });
  } catch (err) {
    console.error('[day-session] GET failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to read' }, { status: 500 });
  }
}

const sameMoment = (a: string | null, b: string | null) => (a && b ? Date.parse(a) === Date.parse(b) : a === b);

// The stored session already holds everything this save writes. (Not a doc comment: gen-openapi would take it for the route's.)
const holdsAlready = (s: DaySession | null, row: { start_time: string | null; place: string | null; title: string; quick_text: string; steps: unknown; description: string | null; quality: boolean; nutrition: unknown; published_at: string | null; notify: boolean }) =>
  !!s && bodyRev([s.startTime, s.place, s.title, s.quickText, s.steps, s.description, s.quality, s.nutrition, !!s.publishedAt, s.notify])
    === bodyRev([row.start_time, row.place, row.title, row.quick_text, row.steps, row.description, row.quality, row.nutrition, !!row.published_at, row.notify]);

export async function PUT(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!mayEditDaySession(auth.user)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  if (auth.user.viewingAsBy) return NextResponse.json({ error: 'Not while viewing as somebody' }, { status: 403 });

  const input = readInput(await request.json().catch(() => null));
  if (typeof input === 'string') return NextResponse.json({ error: input }, { status: 400 });
  const { steps, title, unknown, noLength, looks, ask } = resolveWorkout(input, input.steps ? undefined : await lineReader(createServerClient));
  if (!steps.length) return NextResponse.json({ error: 'workout not understood', unknown, noLength, looks, ask }, { status: 400 });

  try {
    const existing = await readDaySession(input.date);
    if (!existing.setup) return NextResponse.json({ error: 'not_set_up' }, { status: 503 });
    const me = auth.user.athleteId;
    const row = {
      session_date: input.date,
      start_time: input.startTime,
      place: input.place,
      title,
      quick_text: input.quickText,
      steps,
      description: input.description,
      quality: input.quality,
      // Each step carries its own pace per pack now (lib/day-session/workout.ts).
      pack_paces: [null, null, null],
      nutrition: input.nutrition,
      // Keeps the first publish time across edits; unpublishing clears it.
      published_at: input.publish ? existing.session?.publishedAt ?? new Date().toISOString() : null,
      notify: input.notify,
      updated_by: me,
      ...(existing.session ? {} : { created_by: me }),
      // "15 minutes late" was said of the hour that stood then. Another hour, or none, takes it back: the cards add the
      // minutes to whatever hour the row holds.
      ...(existing.session && existing.session.startTime !== input.startTime ? { late_minutes: null, late_note: null, late_at: null } : {}),
    };
    const now = existing.session?.updatedAt ?? null;
    const changed = async () => NextResponse.json({ error: 'The session was changed by somebody else', code: 'session_changed', session: (await readDaySession(input.date)).session }, { status: 409 });
    // The same save sent again (its first answer was lost) is not somebody else's change.
    if (input.seen !== undefined && !sameMoment(input.seen, now) && !holdsAlready(existing.session, row)) return await changed();
    const saved = await saveDaySession(row, input.seen === undefined ? undefined : now);
    if (saved === 'changed') return await changed();
    if (!saved) return NextResponse.json({ error: 'not_set_up' }, { status: 503 });
    // Into the workout library too, like a day of the club's week (no pack, and no weekly plan to point at).
    // Only once published: the staff read the library, and a draft is not theirs to see yet.
    if (input.publish) {
      const written = { dayOfWeek: 0, name: title, workoutName: title, ...(input.description ? { description: input.description } : {}), steps };
      try {
        await saveWorkoutsToLibrary(createServerClient(), { planId: null, parsed: { workouts: [written] }, by: me ?? null, personal: false });
      } catch (err) {
        console.warn('[day-session] workout library:', errorCode(err));
      }
    }

    // Best-effort: the session is saved whatever the push does.
    let notified = false;
    let untold = null as 'not_read' | 'not_marked' | null; // set in the callbacks below
    let unsure = false;
    const held = { waits: false, lost: false };
    // Taken down: a message that still waits is not sent, and publishing again asks anew.
    if (existing.session?.publishedAt && !saved.publishedAt && await callOffSession(input.date) && await unmarkNotified(saved.id, saved.notifiedAt)) saved.notifiedAt = null;
    // Another hour took the "coach is late" notice back: it does not go either.
    if (existing.session?.late && !saved.late) await callOffLate(input.date);
    // Marked as told, and the message was refused or not answered: nobody has it, so this publish asks again.
    if (saved.publishedAt && saved.notify && saved.notifiedAt && (await messageApproval(false)).messageApproval
      && await daySessionMessage(input.date, saved.notifiedAt) === 'unsent' && await unmarkNotified(saved.id, saved.notifiedAt)) saved.notifiedAt = null;
    if (shouldNotify(saved)) {
      // Who can see it, and their devices, before the push is claimed: not read, nobody is told, and publishing again tries again.
      const read = async () => {
        const people = await daySessionRecipients(me, input.date);
        return { people, devices: people.length ? await daySessionDevices(people) : [] };
      };
      const to = await read().catch(() => read()).catch((err: unknown) => {
        console.error('[day-session] who can see it was not read, nobody was told:', errorCode(err));
        untold = 'not_read';
        return null;
      });
      if (to?.people.length) {
        const claim = () => claimNotify(saved.id).catch((err: unknown) => { untold = 'not_marked'; throw err; });
        try {
          const r = await tellOfSession(input.date, to.people.length, held, () => notifyOnce(saved, {
            claim,
            send: () => sendDaySessionPush(saved, to.people, new Date(), { title: input.pushTitle, body: input.pushBody }, to.devices),
          }));
          notified = r.sent && !held.waits && !held.lost;
        } catch (err) {
          console.error('[day-session] push failed:', errorCode(err));
          // Marked as sent, then the send broke: some may have it. Publishing again would send nothing, so not `notNotified`.
          unsure = !untold && !held.waits && !held.lost;
        }
        if (held.lost && !held.waits) await unmarkNotified(saved.id);
      }
    }
    return NextResponse.json({ session: saved, notified, ...(untold ? { notNotified: untold } : {}), ...(unsure ? { notifyUnsure: 'push_failed' } : {}),
      ...(held.waits ? { messageWaits: true } : held.lost ? { messageLost: true } : {}), ...(await messageApproval(false)), unknown, noLength, looks, ask });
  } catch (err) {
    console.error('[day-session] PUT failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!mayEditDaySession(auth.user)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  if (auth.user.viewingAsBy) return NextResponse.json({ error: 'Not while viewing as somebody' }, { status: 403 });
  const date = new URL(request.url).searchParams.get('date') || '';
  if (!isCalendarDate(date)) return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 });
  try {
    // The watches come off first, from the screen (api/day-session/remove): one runner at a
    // time, each removal checked back with Garmin and shown. This only drops the row.
    const deleted = await deleteDaySession(date);
    if (deleted === null) return NextResponse.json({ error: 'not_set_up' }, { status: 503 });
    // Also when the row was gone already: an earlier try may have been cut right after it.
    await callOffSession(date);
    if (!deleted) return NextResponse.json({ error: 'no session for that date' }, { status: 404 });
    return NextResponse.json({ deleted: true });
  } catch (err) {
    console.error('[day-session] DELETE failed:', errorCode(err));
    return NextResponse.json({ error: 'Failed to delete' }, { status: 500 });
  }
}
