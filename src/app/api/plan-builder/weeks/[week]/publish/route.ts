import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { claimDraft, defaultOpts, draftFor, publishVersion } from '@/lib/plan-builder/server';
import { DRAFT_CHANGED, DraftChanged } from '@/lib/plan-builder/draft-version';
import { WEEK_BUSY, WeekBusy, WeekChanged, weekChangedBody } from '@/lib/plans/week-guard';
import { defaultPublishAt } from '@/lib/plan-builder/schedule';
import { planTellOn } from '@/lib/plan-builder/week-told';
import { DEFAULT_PUBLISH_MODE, NOW_SEND_BUDGET_SEC } from '@/lib/plan-builder/constants';
import { badWeek, fail, gate } from '@/lib/plan-builder/route-helpers';

export const maxDuration = 300; // a "now" publish pushes the whole club to Garmin
export const dynamic = 'force-dynamic';

/**
 * POST { mode?: 'now'|'scheduled', publishAt?: ISO, notify?, push?, overwriteWatch?, message?, draftVersion? }
 * → { scheduled: true, publishAt } | { published: true, planId, scope, notified, pushed, garmin, stillWaiting?, weekVersion? }
 * `weekVersion` (a trainee's week): the week as it went out, which may hold days the draft did not.
 * `garmin`: how many of the people it is for have a Garmin linked. `pushed: 0` beside it = published, and sent to no watch.
 * `stillWaiting` (only when there are any): how many were waiting for another try to their watch and get this week by itself. Not in `pushed`.
 * `draftVersion`: the `draft.draftVersion` the coach was looking at (GET / PUT weeks/:week, copy-last).
 * Sent and no longer the draft → 409 { error, code: 'draft_changed' }, nothing published or scheduled.
 * Absent → whatever draft stands is published, as before. A new hour for a week published meanwhile: the same 409.
 * A trainee's week: a day the draft did not touch goes out as it is now, also when somebody else changed it since the draft
 * was begun. A day both changed → 422 { error, code: 'week_changed', days, trainees }: nothing goes out, it is a draft, and
 * publishing it again replaces theirs. 409 'week_busy': somebody is saving that week at this moment. A timed week is
 * stopped by the same rule at its hour, and waits as a draft.
 * Switch `saturday_plan_push` (lib/plan-builder/week-told.ts), off = none of this:
 *   `announce: 'hour'` with `mode: 'now'` = the week is up now and its message goes at the next round hour, not between 22:00 and
 *   07:00; so does a body with no `mode`, `announce` and `publishAt` at all (the coach chose neither). `announce: 'now'` or none
 *   beside a `mode` = the message goes with the publish. `prepWeek` (1-60): "week X of the preparation", as the coach typed it.
 *   The answer gets `announceAt` (ISO, or null = not waiting), and `notTold: true` when some could not be told now.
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
    const draft = await draftFor(db, week, who);
    const draftVersion: string | null = b.draftVersion == null ? null : String(b.draftVersion);
    if (!draft && draftVersion !== null) throw new DraftChanged();
    if (!draft) return NextResponse.json({ error: 'no draft to publish' }, { status: 409 });
    const neither = b.mode == null && b.announce == null && b.publishAt == null && await planTellOn(db);
    const opts = defaultOpts(neither ? { ...b, announce: 'hour' } : b);
    const mode = b.mode ?? (neither ? 'now' : DEFAULT_PUBLISH_MODE);
    if (mode === 'scheduled') {
      const publishAt = b.publishAt || defaultPublishAt(week);
      if (Date.parse(publishAt) > Date.now()) {
        const scheduled = { state: 'scheduled' as const, publish_at: publishAt, publish_opts: opts };
        if (draftVersion !== null) await claimDraft(db, draft, draftVersion, scheduled);
        else {
          // Only while it is still a draft: the clock may have taken it since, and the runners may see it by now.
          const { data, error } = await db.from('weekly_plan_versions').update(scheduled).eq('id', draft.id).in('state', ['draft', 'scheduled']).select('id');
          if (error) throw error;
          if (!data?.length) throw new DraftChanged();
        }
        return NextResponse.json({ scheduled: true, publishAt });
      }
    }
    return NextResponse.json({ published: true, ...(await publishVersion(db, draft, opts, me, draftVersion, until)) });
  } catch (e) {
    if (e instanceof DraftChanged) return NextResponse.json(DRAFT_CHANGED, { status: 409 });
    // 422, not 409: the app reads every 409 here as "another coach is editing".
    if (e instanceof WeekChanged) return NextResponse.json(await weekChangedBody(createServerClient(), [e.week], 'publish'), { status: 422 });
    if (e instanceof WeekBusy) return NextResponse.json(WEEK_BUSY, { status: 409 });
    return fail(e, 'publish failed');
  }
}
