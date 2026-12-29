import { toOnePerson } from '@/lib/notifications/send-approval';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { askBeforePublish, claimDraft, defaultOpts, draftFor, publishVersion, publishedFor, takenDraft } from '@/lib/plan-builder/server';
import { DRAFT_CHANGED, DraftChanged } from '@/lib/plan-builder/draft-version';
import { WEEK_BUSY, WeekBusy, WeekChanged, weekChangedBody } from '@/lib/plans/week-guard';
import { badDayBody } from '@/lib/plans/bad-day';
import { defaultPublishAt } from '@/lib/plan-builder/schedule';
import { messageApproval } from '@/lib/plan-builder/message-approval';
import { planTellOn } from '@/lib/plan-builder/week-told';
import { DEFAULT_PUBLISH_MODE, NOW_SEND_BUDGET_SEC } from '@/lib/plan-builder/constants';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { badWeek, fail, gate, replaceUnsentOf } from '@/lib/plan-builder/route-helpers';
import { HOUR_PASSED } from '@/lib/publish/passed-hour';

export const maxDuration = 300; // a "now" publish pushes the whole club to Garmin
export const dynamic = 'force-dynamic';

/**
 * POST { mode?: 'now'|'scheduled', publishAt?: ISO, now?: boolean, notify?, push?, overwriteWatch?, message?, draftVersion? }
 * → { scheduled: true, publishAt } | { published: true, planId, scope, notified, pushed, garmin, stillWaiting?, waitingNotSent?, weekVersion? }
 * `scheduled` for an hour that has passed (`publishAt`, or the usual hour when none is sent): `now: false` → 409 { error, code:
 * 'schedule_passed', publishAt }, the draft stays as it is; `now: true` = published at once. No `now` = published at once too, as
 * before: app 46.25 shows "publish now" for such an hour with its publish guard off, and has no field to say it. That path can be
 * closed once every app on phones sends `now`. A `publishAt` that is not a time is refused without `now: true`: no app sends one.
 * `weekVersion` (a trainee's week): the week as it went out, which may hold days the draft did not.
 * `garmin`: how many of the people it is for have a Garmin linked. `pushed: 0` beside it = published, and sent to no watch.
 * `stillWaiting` (only when there are any): how many were waiting for another try to their watch and get this week by itself. Not in `pushed`.
 * `waitingNotSent` (only when there are any, with `push: false`): how many were waiting for another try to their watch and get neither
 * the week before nor this one. In GET weeks/:week they are in `push.athletes` as `failed` / `newer_version`, and "send again" sends to them.
 * `draftVersion`: the `draft.draftVersion` the coach was looking at (GET / PUT weeks/:week, copy-last).
 * Sent and no longer the draft → 409 { error, code: 'draft_changed' }, nothing published or scheduled.
 * `publishedId`: the `published.id` the page read, or 'none'. Another week is out by now, beside the same draft → the same 409: it would
 * be replaced by somebody who did not see it. A week taken down since is not another one. Absent → not looked at, as before.
 * The same publish pressed again after a lost answer, by what became of the first: still at it → 409 'week_busy', try again; cut
 * before anybody was told or sent anything → published now, once; went out → 409 'draft_changed', and nothing goes twice.
 * Absent → whatever draft stands is published, as before. A new hour for a week published meanwhile: the same 409.
 * A trainee's week: a day the draft did not touch goes out as it is now, also when somebody else changed it since the draft
 * was begun. A day both changed → 422 { error, code: 'week_changed', days, trainees }: nothing goes out, it is a draft, and
 * publishing it again replaces theirs. 409 'week_busy': somebody is saving that week at this moment. A timed week is
 * stopped by the same rule at its hour, and waits as a draft.
 * Switch `saturday_plan_push` (lib/plan-builder/week-told.ts), off = none of this:
 *   `announce: 'hour'` with `mode: 'now'` = the week is up now and its message goes at the next round hour, not between 22:00 and
 *   07:00; so does a body with no `mode`, `announce` and `publishAt` at all (the coach chose neither). `announce: 'now'` or none
 *   beside a `mode` = the message goes with the publish. `prepWeek` (1-60): "week X of the preparation", as the coach typed it; none = by the club's dates.
 *   The answer gets `announceAt` (ISO, or null = not waiting), and `notTold: true` when some could not be told now.
 * Switch `send_approval_gate`: both answers get `messageApproval`: 'needed' = the week goes out, and its message only after an approval;
 *   'unread' = the switch was not read, so no message may be promised. Not there = off.
 * Switch `coach_plan_deadline`: the usual hour is Saturday 18:00 and not Friday 20:00.
 * A workout whose `dayOfWeek` is not 0-6, or whose name still asks for its day (lib/plans/bad-day ASK_DAY) → 400 { error, code: 'bad_day',
 * workouts: [{ index, name, dayOfWeek }] }, nothing published or scheduled. A week that was timed before this still goes out at its hour.
 * `asksBeforeReplace`, `replaceUnsent` (the club's week): as in PUT weeks/:week, nothing published or scheduled.
 * Flags never block (FLAGS_BLOCK_PUBLISH = false).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ week: string }> }) {
  const until = Date.now() + NOW_SEND_BUDGET_SEC * 1000;
  const { denied, me, who } = await gate(req);
  if (denied) return denied;
  const { week } = await params;
  const bad = badWeek(week);
  if (bad) return bad;
  try {
    const b = await req.json().catch(() => ({}));
    const db = createServerClient();
    let draft = await draftFor(db, week, who);
    const draftVersion: string | null = b.draftVersion == null ? null : String(b.draftVersion);
    if (!draft) {
      const taken = await takenDraft(db, week, who, draftVersion);
      if (taken === 'running') throw new WeekBusy();
      draft = taken;
    }
    if (!draft && draftVersion !== null) throw new DraftChanged();
    if (!draft) return NextResponse.json({ error: 'no draft to publish' }, { status: 409 });
    const badDay = badDayBody(draft.body?.workouts ?? [], 'publish');
    if (badDay) return NextResponse.json(badDay, { status: 400 });
    if (typeof b.publishedId === 'string' && b.publishedId) {
      const out = await publishedFor(db, week, who);
      if (out && out.id !== b.publishedId) throw new DraftChanged();
    }
    if (!who) await askBeforePublish(db, week, replaceUnsentOf(b));
    const neither = b.mode == null && b.announce == null && b.publishAt == null && await planTellOn(db);
    const opts = defaultOpts(neither ? { ...b, announce: 'hour' } : b);
    const mode = b.mode ?? (neither ? 'now' : DEFAULT_PUBLISH_MODE);
    if (mode === 'scheduled') {
      const publishAt = b.publishAt || defaultPublishAt(week, await clubSwitchOn('coach_plan_deadline', db));
      if (Date.parse(publishAt) > Date.now()) {
        const scheduled = { state: 'scheduled' as const, publish_at: publishAt, publish_opts: opts };
        // The week keeps who timed it, for the case that somebody else's change stops it (lib/plan-builder/timed-stopped.ts).
        const source = { ...draft.source, cutAt: undefined, left: undefined, timedBy: me, timedFor: new Date(publishAt).toISOString() };
        if (draftVersion !== null) await claimDraft(db, draft, draftVersion, { ...scheduled, source });
        else {
          // Only while it is still a draft: the clock may have taken it since, and the runners may see it by now.
          const { data, error } = await db.from('weekly_plan_versions').update(scheduled).eq('id', draft.id).in('state', ['draft', 'scheduled']).select('id');
          if (error) throw error;
          if (!data?.length) throw new DraftChanged();
          // By itself, and only on the save that was read: another save's own mark (`rev`) must not be written over.
          const mark = db.from('weekly_plan_versions').update({ source }).eq('id', draft.id).eq('state', 'scheduled');
          const rev = draft.source?.rev;
          const { error: unmarked } = await (rev ? mark.eq('source->>rev', rev) : mark.is('source->>rev', null));
          if (unmarked) console.error('[plan-builder] who timed the week was not kept', draft.id, unmarked.code ?? '');
        }
        return NextResponse.json({ scheduled: true, publishAt, ...(await messageApproval(!!who)) });
      }
      const unread = Number.isNaN(Date.parse(publishAt));
      if (b.now !== true && (unread || b.now !== undefined)) {
        return NextResponse.json({ error: HOUR_PASSED.error, code: HOUR_PASSED.code, ...(unread ? {} : { publishAt }) }, { status: 409 });
      }
    }
    const mine = draft, publish = () => publishVersion(db, mine, opts, me, draftVersion, until);
    return NextResponse.json({ published: true, ...(await (mine.athlete_id ? toOnePerson('own_week', publish) : publish())), ...(await messageApproval(!!who)) });
  } catch (e) {
    if (e instanceof DraftChanged) return NextResponse.json(DRAFT_CHANGED, { status: 409 });
    // 422, not 409: the app reads every 409 here as "another coach is editing".
    if (e instanceof WeekChanged) return NextResponse.json(await weekChangedBody(createServerClient(), [e.week], 'publish'), { status: 422 });
    if (e instanceof WeekBusy) return NextResponse.json(WEEK_BUSY, { status: 409 });
    return fail(e, 'publish failed');
  }
}
