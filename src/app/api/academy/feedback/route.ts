import { israelDayOf } from '@/lib/academy/home';
import { shiftDate } from '@/lib/academy/load';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireSession } from '@/lib/auth-session';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import {
  NOTE_MAX,
  LAP_COMMENT_MAX,
  isMissingFeedbackTable,
  renderFeedbackHebrew,
  validateFeedback,
  type ActionTag,
  type EffortTag,
  type ExecutionTag,
  type LapComment,
  type WorkoutFeedback,
} from '@/lib/academy/feedback';
import { ACTION_LABELS, EFFORT_LABELS, EXECUTION_LABELS } from '@/lib/academy/feedback';
import { getStreamServerClient } from '@/lib/stream/server';
import { postAcademyFeedback } from '@/lib/academy/thread-server';
import { notifyAthlete } from '@/lib/push';
import { academyFeedbackCopy } from '@/lib/notifications/copy';
import { callerMaySeePain } from '@/lib/feedback/pain-server';
import { commentWithNotice } from '@/lib/feedback/pain-view';
import { mayCoach } from '@/lib/academy/pairing-server';
import { academyThreadUrl } from '@/lib/academy/deep-links';

import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { internalErrorBody } from '@/lib/api-error';
export const dynamic = 'force-dynamic';

// Everything `toApi` below reads, and nothing else. All of it is migration 103's own table.
const FEEDBACK_COLUMNS = 'id, athlete_id, workout_date, activity_id, author_id, execution, effort, action, lap_comments, note, rendered, metric, sent_at';

/**
 * The mentor's weekly feedback on one workout.
 *
 * GET  ?athleteId=&date=            → the feedback already written for that day (or null)
 * GET  ?athleteId=&from=&to=        → the range, for the queue and the trainee's history
 * POST { athleteId, date, ... }     → write it (upsert — a mentor may revise a draft)
 *
 * Reading is self-or-staff: feedback is written ABOUT a trainee and addressed TO
 * them, so they see their own and staff see everyone's. Writing is staff only — the
 * whole value of a uniform form is that the feedback came from a mentor.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const athleteId = searchParams.get('athleteId');
    if (!athleteId) return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });

    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!mayActFor(caller, athleteId) || !(await mayCoach(caller, athleteId))) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const date = searchParams.get('date');
    const from = searchParams.get('from');
    const to = searchParams.get('to');

    const supabase = createServerClient();
    let q = supabase
      .from('academy_workout_feedback')
      .select(FEEDBACK_COLUMNS)
      .eq('athlete_id', athleteId)
      .order('workout_date', { ascending: false });
    if (date) q = q.eq('workout_date', date);
    if (from) q = q.gte('workout_date', from);
    if (to) q = q.lte('workout_date', to);

    const { data, error } = await q;
    if (error) {
      // The table is a hand-applied migration (103). Until it is pasted, the screen
      // should render the workout with an empty form rather than an error banner —
      // reviewing is still possible, saving is what isn't.
      if (isMissingFeedbackTable(error)) return NextResponse.json({ feedback: date ? null : [], unmigrated: true });
      return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    }

    // Who wrote it, by name. The trainee's card is addressed — "המשוב שלך מיוסי" —
    // because the club is 1:1 and the mentor is a person they know; a uniform form
    // signed by nobody is the anonymity this feature exists to remove. Resolved in a
    // second small query rather than an embedded select: this table has TWO foreign
    // keys into `athletes` (the trainee and the mentor), so an embed has to be
    // disambiguated by constraint name, which is a thing that breaks silently when
    // the constraint is renamed.
    const authorIds = [...new Set((data ?? []).map((r: any) => r.author_id).filter(Boolean))];
    const names = new Map<string, string>();
    if (authorIds.length) {
      const { data: authors } = await supabase
        .from('athletes')
        .select('id, name')
        .in('id', authorIds);
      for (const a of authors ?? []) names.set(a.id, a.name);
    }

    const rows = (data ?? []).map((r: any) => ({ ...toApi(r), mentorName: names.get(r.author_id) ?? null }));
    if (!date) return NextResponse.json({ feedback: rows });

    // What the trainee said about that day's run — feel, 1–10, pain, comment — so the coach
    // writes the review with it in view rather than from memory (academy E2E S6.2 / m5).
    // Best-effort: a missing report is just no block on the form.
    // An academy manager may open a club runner here (mayCoach) but not their pain: then the pain is
    // null, never false, and the words that came with one stay out (pain-view.ts).
    let traineeReport: { feel: number | null; difficulty: number | null; pain: boolean | null; painDetail: string | null; comment: string | null; painHidden?: true } | null = null;
    try {
      const { data: acts } = await supabase
        .from('athlete_activities')
        .select('garmin_activity_id, start_time').or(RUNS_ONLY_OR)
        .eq('athlete_id', athleteId)
        // A day wide on both sides, then the Israel calendar day decides: a fixed +02:00
        // was an hour off all summer (+03:00).
        .gte('start_time', `${shiftDate(date, -1)}T12:00:00Z`)
        .lt('start_time', `${shiftDate(date, 1)}T12:00:00Z`)
        .not('garmin_activity_id', 'is', null);
      const ids = ((acts ?? []) as Array<{ garmin_activity_id: number | null; start_time: string }>)
        .filter((a) => israelDayOf(a.start_time) === date)
        .map((a) => a.garmin_activity_id).filter((x): x is number => x != null);
      if (ids.length) {
        const { data: fb } = await supabase
          .from('workout_feedback')
          .select('feel, difficulty, pain, pain_detail, comment, created_at')
          .eq('athlete_id', athleteId)
          .in('garmin_activity_id', ids)
          .order('created_at', { ascending: false })
          .limit(1);
        const f = (fb ?? [])[0] as { feel: number | null; difficulty: number | null; pain: boolean | null; pain_detail: string | null; comment: string | null } | undefined;
        if (f && !(await callerMaySeePain(supabase, caller, athleteId))) {
          traineeReport = { feel: f.feel, difficulty: f.difficulty, pain: null, painDetail: null, comment: commentWithNotice(f), painHidden: true };
        } else if (f) traineeReport = { feel: f.feel, difficulty: f.difficulty, pain: !!f.pain, painDetail: f.pain_detail, comment: f.comment };
      }
    } catch { /* no block */ }
    return NextResponse.json({ feedback: rows[0] ?? null, traineeReport });
  } catch (error: any) {
    console.error('Academy feedback GET error:', error);
    return NextResponse.json(internalErrorBody('Failed to read feedback'), { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireSession(request);
    if (!auth.ok) return authError(auth);
    // Staff only, and deliberately not self: a trainee writing their own uniform
    // feedback would make the mentor-minutes metric meaningless and the history a
    // mix of two different things.
    if (!auth.user.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    const body = await request.json();
    const athleteId = String(body.athleteId || '');
    const date = String(body.date || '');
    if (!athleteId || !date) {
      return NextResponse.json({ error: 'athleteId and date are required' }, { status: 400 });
    }
    // Their own coach (or the manager) writes it, not any coach on staff.
    const { caller } = await resolveVerifiedCaller(request);
    if (caller.athleteId === athleteId || !(await mayCoach(caller, athleteId))) {
      return NextResponse.json({ error: 'Not your trainee' }, { status: 403 });
    }

    const feedback: WorkoutFeedback = {
      execution: sanitizeTags(body.execution, EXECUTION_LABELS) as ExecutionTag[],
      effort: (sanitizeTags(body.effort ? [body.effort] : [], EFFORT_LABELS)[0] ?? null) as EffortTag | null,
      action: (sanitizeTags(body.action ? [body.action] : [], ACTION_LABELS)[0] ?? null) as ActionTag | null,
      lapComments: sanitizeLapComments(body.lapComments),
      note: String(body.note ?? '').slice(0, NOTE_MAX),
    };

    const problems = validateFeedback(feedback);
    if (problems.length) {
      return NextResponse.json({ error: problems[0].message, problems }, { status: 422 });
    }

    // Rendered HERE, not on the client: the point of the uniform form is that one
    // place decides how feedback reads, and a client-supplied string would let a
    // patched or older client write whatever it liked into the trainee's message.
    const rendered = renderFeedbackHebrew(feedback, {
      workoutName: String(body.workoutName || '').slice(0, 200),
      mentorName: body.mentorName ? String(body.mentorName).slice(0, 60) : undefined,
      segments: Array.isArray(body.segments) ? body.segments : undefined,
    });

    const supabase = createServerClient();
    const row = {
      athlete_id: athleteId,
      workout_date: date,
      activity_id: body.activityId ? String(body.activityId) : null,
      author_id: auth.user.athleteId ?? null,
      execution: feedback.execution,
      effort: feedback.effort,
      action: feedback.action,
      lap_comments: feedback.lapComments,
      note: feedback.note,
      rendered,
      metric: body.metric === 'pace' || body.metric === 'hr' || body.metric === 'mixed' ? body.metric : null,
      // A save IS the send. There is no separate "publish" step because a mentor who
      // has filled the form has finished the review, and a draft the trainee never
      // receives is the WhatsApp silence this replaces.
      sent_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    // Was there a review here already? Decides "new review → push" when the thread can't
    // say (Stream down: launch N25). A failed read just counts as new.
    let existedBefore = false;
    try {
      let q = supabase.from('academy_workout_feedback').select('id').eq('athlete_id', athleteId).eq('workout_date', date);
      q = row.activity_id ? q.eq('activity_id', row.activity_id) : q.is('activity_id', null);
      const { data: prior } = await q.limit(1);
      existedBefore = Array.isArray(prior) && prior.length > 0;
    } catch { /* new */ }

    const { data, error } = await supabase
      .from('academy_workout_feedback')
      .upsert(row, { onConflict: 'athlete_id,workout_date,activity_id' })
      .select(FEEDBACK_COLUMNS)
      .maybeSingle();

    if (error) {
      if (isMissingFeedbackTable(error)) {
        return NextResponse.json(
          { error: 'טבלת הפידבק עוד לא הוקמה במסד — הרץ את מיגרציה 103.', code: 'unmigrated' },
          { status: 503 }
        );
      }
      return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    }

    // ── Deliver it ────────────────────────────────────────────────────────────
    //
    // AFTER the commit, and never blocking it. Up to here a saved review was a row
    // the trainee had no way of learning about — the whole point of the thread is
    // that a review arrives somewhere the trainee already looks. `postAcademyFeedback`
    // swallows its own failures because the row above is the source of truth: a Stream
    // outage must not turn a written review into a lost one.
    //
    // Reported back rather than hidden, so the mentor's form can say "saved, not yet
    // delivered" instead of a green tick that means only half of what it looks like.
    // The client is built inside the guard (launch N25): missing keys used to throw the raw
    // "STREAM_API_KEY … not configured" out as a 500, and the push below was skipped although
    // the review was saved.
    const postIt = async () => {
      try {
        return await postAcademyFeedback(getStreamServerClient(), supabase, {
        athleteId,
        authorStreamId: auth.user.athleteId as string,
        workoutDate: date,
        activityId: row.activity_id,
        workoutName: String(body.workoutName || '').slice(0, 200) || null,
        feedback: {
          ...feedback,
          sentAt: row.sent_at,
          mentorName: body.mentorName ? String(body.mentorName).slice(0, 60) : null,
        },
      });
      } catch (err) {
        console.error('Academy feedback delivery failed:', err);
        return { posted: false, updated: false, error: 'thread unavailable' };
      }
    };
    const delivery = auth.user.athleteId
      ? await postIt()
      // A staff account with no `athletes` row has no Stream identity to post as.
      // The review still saves; it just cannot be attributed to a person in a thread.
      : { posted: false, updated: false, error: 'no athlete identity for author' };

    // ── Tell them it arrived ──────────────────────────────────────────────────
    //
    // A card sitting in a thread nobody is looking at is the same silence as before,
    // just in a nicer place — WhatsApp at least buzzed. `notifyAthlete` sends the push
    // AND writes the inbox row, so the review is still findable after the notification
    // is dismissed or missed.
    //
    // ONLY ON A NEW REVIEW, never on a revision. Saving is an upsert and a mentor may
    // fix a typo three times; `delivery.updated` is what tells the two apart, which is
    // the second reason that flag exists. Re-buzzing a trainee for an edit they cannot
    // even see is how people turn notifications off.
    // Delivered: the thread knows whether it was new. Not delivered: the row above does —
    // the review is saved and the trainee still has to hear about it.
    const isNewReview = delivery.posted ? !delivery.updated : !existedBefore;
    let told = false;
    if (isNewReview) {
      try {
        const push = await notifyAthlete({
          athleteId,
          kind: 'academy_feedback',
          actorAthleteId: auth.user.athleteId ?? null,
          copy: (locale) => academyFeedbackCopy(locale, {
            mentorName: body.mentorName ? String(body.mentorName).slice(0, 60) : null,
          }),
          // The conversation, opened — not the run page, and not the academy home with
          // the thread three scrolls down. The tap should land on the review it is
          // inviting a reply to. See lib/academy/deep-links.ts.
          url: academyThreadUrl({ recipientIsStaff: false, traineeId: athleteId }),
          // Keyed to the review, so two reviews do not collapse into one banner while
          // a re-send of the same one replaces it.
          tag: `academy-feedback-${athleteId}-${date}`,
          category: 'coach',
        });
        told = (push?.delivered ?? 0) > 0;
      } catch (notifyError) {
        // Best-effort, like every other notify call site: the review is saved and in
        // the thread, and a failed push must not report the save as failed.
        console.error('Academy feedback notification failed:', notifyError);
      }
    }

    return NextResponse.json({
      feedback: data ? toApi(data) : null,
      rendered,
      delivery,
      saved: true,
      delivered: !!delivery.posted,
      ...(delivery.posted ? {} : { message: `המשוב נשמר, אבל עוד לא הגיע לשיחה.${told ? ' המתאמן קיבל התראה.' : ''}` }),
    });
  } catch (error: any) {
    console.error('Academy feedback POST error:', error);
    return NextResponse.json(internalErrorBody('Failed to save feedback'), { status: 500 });
  }
}

/** Postgres 42P01 = undefined_table; PostgREST also reports it in the message. */
/** Only values the closed vocabulary defines — an unknown tag would render blank. */
function sanitizeTags(raw: unknown, labels: Record<string, string>): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(String).filter(t => t in labels);
}

function sanitizeLapComments(raw: unknown): LapComment[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((c: any) => ({ index: Number(c?.index), text: String(c?.text ?? '').slice(0, LAP_COMMENT_MAX) }))
    .filter(c => Number.isInteger(c.index) && c.index >= 0 && c.text.trim().length > 0);
}

function toApi(row: any) {
  return {
    id: row.id,
    athleteId: row.athlete_id,
    date: row.workout_date,
    activityId: row.activity_id,
    authorId: row.author_id,
    execution: row.execution ?? [],
    effort: row.effort ?? null,
    action: row.action ?? null,
    lapComments: row.lap_comments ?? [],
    note: row.note ?? '',
    rendered: row.rendered ?? '',
    metric: row.metric ?? null,
    sentAt: row.sent_at ?? null,
  };
}
