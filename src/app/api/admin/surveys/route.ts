import { isTrackAudience } from '@/lib/academy/track-audience';
import { refuseTrackAudience } from '@/lib/academy/track-audience-gate';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { NextResponse } from 'next/server';
import { logWeek } from '@/lib/week-setup/server';
import { israelToday } from '@/lib/utils';
import { weekOfAction } from '@/lib/week-setup/log';
import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { selectKnownColumns } from '@/lib/supabase/schema-drift';
import { requireApprover } from '@/lib/auth/require-approver';
import { publishGate } from '@/lib/access/publish-gate';
import { cancelSurveyReminders, createAndSendSurvey, dayBeforePushSoon, hasMigration164, MIGRATION_164, scheduleSurveyReminders } from '@/lib/surveys';
import { planReminders, readReminders, readReminderTarget } from '@/lib/survey-reminders';
import { closesAt } from '@/lib/publish/model';
import { MIGRATION_161, pinUntil, readPinChoice } from '@/lib/publish/pin';
import { reachAnswer, SURVEY_OUT } from '@/lib/publish/reach';
import { hasMigration161, pinPost, publishClubPost } from '@/lib/publish/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// multi_answer is migration 161, anonymous 164: a database without them retries on `*`.
const SURVEY_COLUMNS = 'id, question_he, question_en, options_he, options_en, audience_type, audience_id, created_by, created_at, closes_at, multi_answer, anonymous';

// GET /api/admin/surveys — staff-only. Lists surveys newest-first with
// per-option response counts, for the Notification Center's results view.
// It lists who answered what, so it is the approvers' too (it had no gate at all).
export async function GET(request: Request) {
  try {
    const { denied } = await requireApprover(request);
    if (denied) return denied;
    const supabase = createServerClient();
    const { data, error } = await selectKnownColumns((cols) => supabase
      .from('surveys')
      .select(cols)
      .order('created_at', { ascending: false })
      .limit(50), SURVEY_COLUMNS);
    if (error) throw error;
    const surveys = (data || []) as unknown as Array<{ id: string; options_he: string[] } & Record<string, unknown>>;

    const surveyIds = surveys.map((s) => s.id);
    // Paged: 50 surveys times the whole club is far past the 1000-row cap, which cut the
    // counts of whichever surveys fell outside it and reported them as real. Not read: the list still answers, and says so.
    const read = surveyIds.length
      ? await fetchAllRows<{ survey_id: string; option_index: number; athlete_id: string }>((from, to) => supabase
        .from('survey_responses').select('survey_id, option_index, athlete_id').in('survey_id', surveyIds).order('id').range(from, to))
        .catch((err: unknown) => { console.error('[api/admin/surveys] responses read failed:', errorCode(err)); return null; })
      : [];
    const responses = read ?? [];

    const countsBySurvey = new Map<string, number[]>();
    // People, not rows: a survey with more than one answer has a row per answer (161).
    const people = new Map<string, Set<string>>();
    for (const r of responses) {
      const who = people.get(r.survey_id) ?? new Set<string>(); who.add(r.athlete_id); people.set(r.survey_id, who);
      const arr = countsBySurvey.get(r.survey_id) || [];
      arr[r.option_index] = (arr[r.option_index] || 0) + 1;
      countsBySurvey.set(r.survey_id, arr);
    }

    const withCounts = surveys.map((s) => ({
      ...s,
      counts: s.options_he.map((_: string, i: number) => countsBySurvey.get(s.id)?.[i] || 0),
      totalResponses: people.get(s.id)?.size ?? 0,
    }));

    return NextResponse.json({
      surveys: withCounts,
      // `counts` and `totalResponses` are 0 then, as they always were: whoever knows this field shows no number.
      ...(read ? {} : { answersRead: false }),
    });
  } catch (err: unknown) {
    console.error('[api/admin/surveys]', errorCode(err));
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}

// POST /api/admin/surveys — staff-only create + send immediately (surveys
// are always "now", unlike scheduled_notifications — a delayed survey isn't
// a case anyone asked for, and it'd add a second cron-scanning path for one
// notification kind). Creates the survey row, then a linked
// scheduled_notifications row (kind='survey') so it shows in the same
// Notification Center list as every other notification, then pushes.
export async function POST(request: Request) {
  try {
    const g = await publishGate(request, 'surveys', '/api/admin/surveys', (u) => isAdminCaller(u),
      // One track is the academy manager's to pick: theirs waits for an approval like any other survey, anybody else's is not kept.
      (b, u) => refuseTrackAudience(createServerClient(), u, (b as { audience_type?: unknown } | null)?.audience_type));   // Q-187: admin-only (approvers no longer); a content grant still applies
    if (g.denied) return g.denied;
    const actorEmail = g.user.email ?? '';

    const body = await request.json();
    const { question_he, question_en, options_he, options_en, audience_type, audience_id } = body;
    const refused = await refuseTrackAudience(createServerClient(), g.user, audience_type);
    if (refused) return refused;
    // From "לפרסם › סקר" (mockup publish, C3): when it closes, whether it pushes, and a card on the feed.
    // `closesAt` is the date and time picked (polls-proposal, 10-20); `closes` the older quick choice.
    const picked = typeof body.closesAt === 'string' && Number.isFinite(Date.parse(body.closesAt)) ? new Date(body.closesAt).toISOString() : null;
    if (picked && (Date.parse(picked) <= Date.now() + 5 * 60_000 || Date.parse(picked) > Date.now() + 120 * 86_400_000)) {
      return NextResponse.json({ error: 'closesAt must be in the next 120 days' }, { status: 400 });
    }
    const closes = picked ?? (body.closes === 'tomorrow' || body.closes === 'week' ? closesAt(body.closes) : null);
    if (!question_he?.trim()) {
      return NextResponse.json({ error: 'question_he is required' }, { status: 400 });
    }
    const cleanOptionsHe = (options_he || []).map((o: string) => o.trim()).filter(Boolean);
    if (cleanOptionsHe.length < 2) {
      return NextResponse.json({ error: 'At least 2 options are required' }, { status: 400 });
    }

    // More than one answer, and pinned to the top (both 161): refused before anything is made.
    const multi = body.multi === true;
    const pin = pinUntil(readPinChoice(body.pin), new Date(), { date: typeof body.pinDate === 'string' ? body.pinDate : null, closesAt: closes });
    if ((multi || pin) && !(await hasMigration161(createServerClient()))) {
      return NextResponse.json({ error: MIGRATION_161 }, { status: 409 });
    }
    // Names hidden (164). Shown is the default and needs nothing.
    const anonymous = body.anonymous === true;
    if (anonymous && !(await hasMigration164(createServerClient()))) {
      return NextResponse.json({ error: MIGRATION_164 }, { status: 409 });
    }
    // The additional notification: to whom and in which words. Whoever answered gets no sentence of ours, so it needs one.
    const target = readReminderTarget(body.reminders);
    const { picked: keys, custom } = readReminders(body.reminders);
    const planned = closes || target.chosen ? planReminders(closes, keys, custom) : [];
    if (target.who === 'answered' && !target.text && planned.some((r) => !r.skip)) {
      return NextResponse.json({ error: 'reminder_text_required', code: 'reminder_text_required' }, { status: 400 });
    }
    const audienceType = audience_type === 'group' || audience_type === 'academy' || isTrackAudience(audience_type) ? audience_type : 'all';
    const push = body.push !== false;
    // One push a day: a club poll published shortly before "מגיעים מחר?" rides inside it.
    const joinAt = push && audienceType === 'all' ? await dayBeforePushSoon(createServerClient()).catch(() => null) : null;

    const { survey, sent, notReached, waiting } = await createAndSendSurvey({
      questionHe: question_he,
      questionEn: question_en,
      optionsHe: cleanOptionsHe,
      optionsEn: options_en,
      audienceType,
      audienceId: audienceType === 'group' ? audience_id : null,
      createdBy: actorEmail,
      closesAt: closes,
      push,
      multi,
      anonymous,
      joinAt,
    });
    // The reminders set on the publish screen, to the people chosen there (whoever has not answered, unless it says).
    let reminders = 0;
    try {
      reminders = await scheduleSurveyReminders(createServerClient(), {
        id: survey.id, question_he: question_he.trim(), audience_type: audienceType, audience_id: audienceType === 'group' ? audience_id : null,
      }, planned, actorEmail ?? null, target);
    } catch (e) {
      // The poll is out; a reminder that failed to be scheduled must not report it as failed.
      console.error('[admin/surveys] reminders not scheduled:', errorCode(e));
      await cancelSurveyReminders(createServerClient(), survey.id).catch(() => {});
    }
    // The survey on the feed, to answer in place (FeedCard's SurveyCard reads payload.surveyId).
    // The survey is out by now: a card or a pin that fails is said, never "failed", or a second try sends it to everybody again.
    let feedItemId: string | null = null;
    let missed: string | null = null;
    // To one track there is no card, or the whole club would read the question; so there is nothing to pin either.
    const oneTrack = isTrackAudience(audienceType);
    if (body.feed === true && !oneTrack) {
      try {
        feedItemId = await publishClubPost(createServerClient(), { body: question_he.trim(), payload: { surveyId: survey.id } });
        if (pin && feedItemId) await pinPost(createServerClient(), feedItemId, pin);
      } catch (e) {
        console.error('[admin/surveys] the survey is out, its feed card is not as asked:', survey.id, feedItemId, errorCode(e));
        missed = feedItemId ? SURVEY_OUT.notPinned : SURVEY_OUT.noCard;
      }
    }
    const reach = feedItemId || oneTrack ? reachAnswer(audienceType, false) : { visibleTo: 'none' as const, notice: undefined };

    // In the week's log — a Saturday's poll is for the coming week (lib/week-setup, 10-24).
    await logWeek(createServerClient(), weekOfAction(israelToday()), { athleteId: g.user.athleteId ?? null, name: g.user.name ?? '' }, 'polls', 'poll_created', String(question_he || '').slice(0, 60));
    return NextResponse.json({ survey, sent, feedItemId, reminders, joinedAt: joinAt,
      // People the push did not reach (a number, no names). Absent: no push went out now, or it is not known.
      ...(notReached === undefined ? {} : { notReached }),
      // Who to tell could not be read: the push goes out by itself once it can be.
      ...(waiting ? { waiting } : {}),
      // The survey's card on the feed is the whole club's, also for one pack or the academy: said, not assumed.
      ...reach,
      ...(oneTrack && pin ? { pinned: false } : {}),
      ...(missed ? { ...(pin ? { pinned: false } : {}), notice: [reach.notice, missed].filter(Boolean).join(' ') } : {}) });
  } catch (err: unknown) {
    console.error('Failed to create survey:', errorCode(err));
    console.error('[api/admin/surveys]', errorCode(err));
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}
