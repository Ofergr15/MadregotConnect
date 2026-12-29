import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { saveDraft, watchSendDays, weekState, readLock } from '@/lib/plan-builder/server';
import { messageApproval } from '@/lib/plan-builder/message-approval';
import { notKnownOfWeek } from '@/lib/plan-builder/week-told';
import { waitingAt } from '@/lib/plan-builder/week-told-clock';
import { notSentAt, refusedWith } from '@/lib/plan-builder/timed-may';
import { DRAFT_NOT_SAVED, DraftChanged, mayDeleteDraft, withDraftVersion } from '@/lib/plan-builder/draft-version';
import { isWeekVersion } from '@/lib/plan-builder/week-version';
import { lockView } from '@/lib/plan-builder/lock';
import { badWeek, fail, gate, replaceUnsentOf } from '@/lib/plan-builder/route-helpers';
import { WeekChanged, weekChangedBody } from '@/lib/plans/week-guard';
import { openable, settleDays } from '@/lib/plans/bad-day';
import { PAST_DAYS_STAY } from '@/lib/watch/send-words';
import { tellsWorkoutsApart } from '@/lib/plans/day-sessions';

export const dynamic = 'force-dynamic';
type P = { params: Promise<{ week: string }> };

/**
 * GET → { week, published, draft, diff:{changes,groups,message}, lock, push, lastWeek }
 * `draft.draftVersion` names this save of the draft; publish takes it back (./publish).
 * With ?athleteId: that trainee's week, plus { athleteId, fromClub } — fromClub = no version of
 * their own yet, and `draft` is the group week as a seed (id null, version 0). And `weekVersion`: the week this
 * draft was begun on, or the one that is out. While it is there, a publish keeps the days that were changed elsewhere and
 * the draft did not touch, and refuses a day both changed (./publish), so `published` read after it may not be the draft.
 * Not there = the draft goes out whole. `pastDaysStay`: a send leaves the days that passed as they are.
 * Also for a trainee, each only when there is one: `daysNow` [{ dayOfWeek, workouts }], the days the plan holds now
 * otherwise than `published.body` (workouts [] = nothing there now), and with no draft `weekVersionNow`: a page that opens on
 * `published.body` with those days in it sends it back as `weekVersion`; `toldDays` [dayOfWeek], the days a 422
 * `week_changed` already named for this draft, where the draft still has its own: a publish replaces them.
 * `mayDeleteDraft: true` while the trainee has a stored draft that DELETE ./draft would take; PUT and copy-last say it too.
 * `countsAllSessions: true` = a trainee's week in which every workout of a day is counted (SECOND_WORKOUT_FROM). Not there = only
 * the first of a day is, on every day of this week or on some.
 * Switch `saturday_plan_push`: `announceAt` = when the message about the published week goes out by itself (ISO), null = none
 * waits. Not there = the switch is off, or it could not be read: the page does not know. `messageNotKnown: n` = the server stopped in the middle of
 * sending it, and for n people it is not known whether it reached them; it is not sent to them again by itself. Not there = none.
 * Switch `send_approval_gate`: `messageApproval` 'needed' = the message about this week goes out only after an approval, also when the week
 * is timed; 'unread' = the switch was not read, so no message may be promised. Not there = off.
 * Switch `week_watches_all_packs`: `noWatchHasWeek: true` = the club's week is up and was not sent to the watches, so a publish
 * with them goes to every pack (whoever sent it to their own watch is not sent it again). Not there = only the packs that changed.
 * Switch `watch_changed_days_only`, a trainee's week: `watchSendDays` [0-6] = the days a publish to their watch would send now, of the draft
 * (or, with none, of the week that is out); PUT says it of what it saved. [] = nothing new for the watch. By our own records: a workout the
 * runner deleted in Garmin is found only by the send, and goes too. Not there = every day still ahead goes, or it is not known.
 * `prepWeek` (1-60) = this is "week X of the preparation", by the club's dates (../../config `prep`). Not there = no start date, before
 * it, after the race, or it could not be read: nothing is said.
 * `publishing`: 'running' = a publish of this week is on its way (`published` has no `published_at`); 'cut' = one stopped in the middle,
 * nobody was told and nothing was sent: publish it again. Within minutes it is the `draft` again, with 'cut' until it is published.
 * `lastParts` { date: n } = the highest part number a workout of that day ever had, over everybody in a club week: a new one takes the
 * next (lib/plan-builder/last-parts). Not there = nothing went out yet, or it could not be read.
 * `notSentAt` (ISO): this trainee's week was timed for that hour and did not go out, because they were not in the academy then. It stays a draft
 * until somebody publishes or times it. While they are still out it comes with the 403, for who runs the academy and for the coach who timed it.
 * A workout that was saved with no day of the week comes on a day of its own, `dayUnsure: true` and its question in its name
 * (lib/plans/bad-day): it is saved like every week, and published once the coach chose its day and took the question out of its name.
 */
export async function GET(req: NextRequest, { params }: P) {
  const { denied, me, caller, who } = await gate(req);
  const { week } = await params;
  const bad = badWeek(week);
  if (denied) return bad ? denied : refusedWith(denied, week, who, caller);
  if (bad) return bad;
  try {
    const db = createServerClient();
    const [state, announceAt, approval, sendDays] = await Promise.all([weekState(db, week, me, who), waitingAt(db, week, who), messageApproval(!!who), watchSendDays(db, week, who)]);
    const notKnown = announceAt === undefined ? 0 : await notKnownOfWeek(db, week, who);
    const missed = who ? notSentAt(state.draft) : null;
    return NextResponse.json({
      ...state, ...(missed ? { notSentAt: missed } : {}), ...(notKnown ? { messageNotKnown: notKnown } : {}), ...(announceAt !== undefined ? { announceAt } : {}), ...PAST_DAYS_STAY, ...approval, ...(sendDays ? { watchSendDays: sendDays } : {}),
      // The version is of the week as it is stored.
      published: openable(state.published), draft: state.draft && openable(withDraftVersion(state.draft)),
      ...(caller.viewingAsBy ? {} : mayDeleteDraft(who, state.draft)), ...(who && tellsWorkoutsApart(week) ? { countsAllSessions: true } : {}),
    });
  }
  catch (e) { return fail(e, 'week read failed'); }
}

/**
 * PUT { body: { workouts }, weekVersion?, draftVersion?, publishedId? } → { draft, weekVersion?, mayDeleteDraft?, watchSendDays? }: saves the draft (new version after a publish).
 * 409 if locked by someone else. `weekVersion` (a trainee's week): the one the screen was given; the first save of a
 * draft is begun on that week, and a later save does not move it. Sent and older than the week the draft was begun on, a
 * save that would put its day over a newer one → 422 { error, code: 'week_changed', days, weekVersion }, nothing saved;
 * the same page's next save goes, as `error` says. Not sent, or no version = the week that is out now, as before.
 * `draftVersion`: the `draft.draftVersion` the page read (GET, or its last save), or 'none' when it read no stored draft. When
 * another save stands by now → 409 { error, code: 'draft_changed' }, nothing saved. Not sent or null = saved over whatever
 * draft stands, as before. `publishedId`: the `published.id` the page read, or 'none': a newer week that is out → the same 409. The same week sent again after a lost answer is answered with the draft that is there.
 * `keepTiming: true` (switch `coach_plan_deadline`): a week that is timed stays timed with what was saved, and the `draft` of the answer says
 * so (`state: 'scheduled'`). Not sent, or a week that can't go out as it is = the timing is cancelled, as before.
 * `asksBeforeReplace: true` (the club's week) = this page can ask: a per-pack week stored on the website and not sent → 409 { error, code: 'unsent_week',
 * week, packs }, nothing saved. The same save with `replaceUnsent: true` replaces it, and is not asked again. Not sent = saved, as before.
 * A workout whose `dayOfWeek` is not 0-6 is saved on a day of its own, with the question in its name, as GET gives it: a phone with edits
 * that are not saved yet never gets stuck. The publish asks for the day.
 */
export async function PUT(req: NextRequest, { params }: P) {
  const { denied, me, who } = await gate(req);
  if (denied) return denied;
  const { week } = await params;
  const bad = badWeek(week);
  if (bad) return bad;
  try {
    const said = await req.json();
    const { body, weekVersion, draftVersion, publishedId, keepTiming } = said;
    if (!Array.isArray(body?.workouts)) return NextResponse.json({ error: 'body.workouts required', code: 'bad_request' }, { status: 400 });
    body.workouts = settleDays(body.workouts);
    const db = createServerClient();
    const lock = lockView(await readLock(db, week, who), me);
    if (lock.state === 'other') return NextResponse.json({ error: 'locked', lock }, { status: 409 });
    const draft = await saveDraft(db, week, body, me, who, isWeekVersion(weekVersion) ? weekVersion : undefined, false,
      typeof draftVersion === 'string' && draftVersion ? draftVersion : undefined, typeof publishedId === 'string' && publishedId ? publishedId : undefined, keepTiming === true, replaceUnsentOf(said));
    const seen = who ? draft.source?.seen : undefined;
    const sendDays = await watchSendDays(db, week, who);
    return NextResponse.json({ draft: withDraftVersion(draft), ...mayDeleteDraft(who, draft), ...(seen !== undefined ? { weekVersion: seen } : {}), ...(sendDays ? { watchSendDays: sendDays } : {}) });
  } catch (e) {
    if (e instanceof DraftChanged) return NextResponse.json(DRAFT_NOT_SAVED, { status: 409 });
    if (e instanceof WeekChanged) return NextResponse.json(await weekChangedBody(createServerClient(), [e.week]), { status: 422 });
    return fail(e, 'draft save failed');
  }
}
