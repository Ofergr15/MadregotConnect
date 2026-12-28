import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { getStreamServerClient } from '@/lib/stream/server';
import { postAcademyTestSummary } from '@/lib/academy/thread-server';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { coachIdsOf } from '@/lib/academy/trainee-coaches';
import { notifyTestAnalysis } from '@/lib/academy/loop-notify';
import { contentKey } from '@/lib/notifications/told';
import { changedSince } from '@/lib/academy/test-analysis-version';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * `POST /api/academy/test-analysis/send` — tell the trainee what their test meant.
 *
 * The last step of funnel step 8, and the only one in this slice that leaves the building. It
 * posts the APPROVED summary into the trainee's academy thread — the same thread the weekly
 * reviews land in, because a coaching record split across two places is the WhatsApp problem
 * again with better fonts.
 *
 * ── A SEPARATE REQUEST FROM APPROVING, DELIBERATELY ───────────────────────────────────────
 *
 * Approving is a decision about numbers; sending is a message to a person. Three reasons they
 * are not one call:
 *
 *  - They fail differently. A Stream outage must not turn a signed analysis into an unsigned one.
 *  - A coach working through eight analyses must not discover afterwards that he also sent eight
 *    messages. An outward-facing write gets its own tap.
 *  - The text is usually edited between the two. Approving fixes the paces; the sentence about
 *    the person often gets one more pass.
 *
 * ── WHAT IT REFUSES ───────────────────────────────────────────────────────────────────────
 *
 * A draft (nothing has been decided yet), an empty summary (the text IS the message), and
 * anybody else's trainee. It does NOT refuse a second send: that is how a corrected sentence
 * reaches someone who already read the first one, and the message id is derived from the test so
 * the correction edits what they have rather than adding to it.
 */

/** The delivery columns land in migration 114, which is pasted by hand like every other one. */
const DELIVERY_COLUMNS = ['sent_at', 'sent_by', 'sent_summary'];

export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!(caller.isSuperUser || caller.isStaff)) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const testId = String(body?.testId || '');
    if (!testId) return NextResponse.json({ error: 'testId is required' }, { status: 400 });

    const supabase = createServerClient();
    const isManager = isAcademyManager(caller);

    const { data: analysis, error: readError } = await supabase
      .from('academy_test_analyses')
      .select('id, test_id, athlete_id, summary, status, updated_at')
      .eq('test_id', testId)
      .maybeSingle();
    if (readError && isMissingTable(readError)) {
      return NextResponse.json({ error: 'The analyses table is not set up yet' }, { status: 503 });
    }
    // No row is not an error the coach caused — it is "you have not saved this yet", which the
    // screen can act on. Distinguished from an unapproved row below for the same reason.
    if (!analysis) return NextResponse.json({ error: 'No analysis to send', code: 'no_analysis' }, { status: 404 });

    // Scope on the ATHLETE the analysis belongs to, read here rather than trusted from the body:
    // a summary is the most personal thing on this screen, and the test id came from the client.
    const { data: athlete, error: athleteError } = await supabase
      .from('athletes')
      .select('id, is_academy, academy_coach_id')
      .eq('id', String(analysis.athlete_id))
      .eq('coach_id', COACH_ID)
      .maybeSingle();
    if (athleteError) throw athleteError;
    if (!athlete?.is_academy) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (!isManager && !(await coachIdsOf(supabase, athlete.id, athlete.academy_coach_id ?? null, { orThrow: true, unless: caller.athleteId })).includes(caller.athleteId ?? '')) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    // `seen` = `analysis.updatedAt` as the screen read it: the stored words are what goes out, and other ones stand now than
    // the coach saw. Without it: not checked, as before.
    if (typeof body?.seen === 'string' && changedSince(body.seen, analysis.updated_at)) {
      return NextResponse.json({ error: 'The analysis was changed meanwhile', code: 'analysis_changed' }, { status: 409 });
    }

    if (analysis.status !== 'approved') {
      // The draft exists precisely so that nothing has been said yet.
      return NextResponse.json(
        { error: 'Approve the analysis before sending it', code: 'not_approved' },
        { status: 400 },
      );
    }
    const summary = String(analysis.summary || '').trim();
    if (!summary) {
      return NextResponse.json({ error: 'There is nothing to send', code: 'empty_summary' }, { status: 400 });
    }
    if (!caller.athleteId) {
      // Every message in the thread is from a person, and the seat the bubble is drawn in comes
      // from the author id. A staff caller with no athlete row has no seat to speak from.
      return NextResponse.json({ error: 'No athlete identity for the sender' }, { status: 400 });
    }

    // These very words went out already: the message stays as it is, and the trainee is told of it only if they were not then. A
    // corrected sentence is news. Before migration 114, or not read: told, as before.
    const { data: gone } = await supabase.from('academy_test_analyses').select('sent_at, sent_summary').eq('test_id', testId).maybeSingle();
    const again = !!(gone as { sent_at?: string | null } | null)?.sent_at && (gone as { sent_summary?: string | null }).sent_summary === summary;

    // The Stream client is built INSIDE the guard (launch N25): with the keys missing or the
    // service down, `getStreamServerClient()` throws, and outside a try that was a bare 500
    // instead of the documented 502 `{delivered:false}` the screen knows how to say.
    let delivery: { posted: boolean; updated?: boolean };
    try {
      delivery = await postAcademyTestSummary(getStreamServerClient(), supabase, {
        athleteId: String(analysis.athlete_id),
        authorStreamId: caller.athleteId,
        testId,
        summary,
      });
    } catch (err) {
      console.error('test summary delivery failed:', errorCode(err));
      delivery = { posted: false };
    }

    // Recorded only if it actually went. A `sent_at` written beside a failed send would tell the
    // next coach the trainee has been told — which is worse than the screen admitting it failed.
    if (!delivery.posted) {
      return NextResponse.json({ delivered: false, error: 'Delivery to the thread failed' }, { status: 502 });
    }

    const sentAt = new Date().toISOString();
    const { error: stampError } = await supabase
      .from('academy_test_analyses')
      .update({ sent_at: sentAt, sent_by: caller.athleteId, sent_summary: summary, updated_at: sentAt })
      .eq('test_id', testId);

    // The message is in the thread either way — it cannot be unsent. So a missing column (114 not
    // pasted yet) is reported as a delivery that happened but was not recorded, which is exactly
    // what it is. Saying it failed would invite a resend of something the trainee already has.
    const recorded = !stampError;

    // The thread alone pushed nothing: the trainee found the analysis only through the
    // unread dot (launch BL8). Best-effort.
    await notifyTestAnalysis(supabase, { athleteId: String(analysis.athlete_id), actorId: caller.athleteId, told: { objectId: `${testId}:${contentKey(summary)}`, again, byLast: true } });
    if (stampError && !isMissingColumn(stampError) && !isMissingTable(stampError)) {
      console.error('test summary delivery stamp failed:', errorCode(stampError));
    }

    return NextResponse.json({
      delivered: true,
      updated: delivery.updated,
      recorded,
      sentAt: recorded ? sentAt : null,
      ...(recorded ? {} : { unrecordedColumns: DELIVERY_COLUMNS }),
    });
  } catch {
    return NextResponse.json({ error: 'Failed to send the summary' }, { status: 500 });
  }
}
