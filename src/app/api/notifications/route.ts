import { isTrackAudience } from '@/lib/academy/track-audience';
import { refuseTrackAudience } from '@/lib/academy/track-audience-gate';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { selectKnownColumns } from '@/lib/supabase/schema-drift';
import { resolveAudience } from '@/lib/push';
import { legacyPush } from '@/lib/notifications/legacy-transport';
import { sendNotification } from '@/lib/notifications/send';
import { rowSendWaits } from '@/lib/notifications/send-approval';
import { isPeopleNotRead } from '@/lib/notifications/people-not-read';
import { leaveForScanner } from '@/lib/notifications/leave-for-scanner';
import { unifiedSendersOn } from '@/lib/notifications/unified-flag';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { pickBilingual } from '@/lib/notifications/copy';
import { publishAnnouncement } from '@/lib/feed/announce';
import { packFeedAudienceOn } from '@/lib/feed/audience';
import { reachAnswer } from '@/lib/publish/reach';
import { requireApprover } from '@/lib/auth/require-approver';
import { isPastSchedule, runAfterWeek } from '@/lib/notifications/scheduling';
import { isCalendarDate } from '@/lib/calendar-date';

export const dynamic = 'force-dynamic';

// The list's own columns; a database missing a later one (image_url, actor_athlete_id) retries on `*`.
const LIST_COLUMNS = 'id, kind, title_he, body_he, title_en, body_en, url, image_url, audience_type, audience_id, schedule_type, scheduled_at, recur_interval, recur_unit, next_run_at, status, last_sent_at, sent_count, created_by, created_at, updated_at, actor_athlete_id';

// A schedule that needs a time and was handed one that is not a time ("tomorrow", "") —
// `new Date(x).toISOString()` throws on it, so it used to come back as a 500.
function badScheduledAt(scheduleType: unknown, scheduledAt: unknown): boolean {
  if (scheduleType !== 'once_at' && scheduleType !== 'recurring') return false;
  if (scheduledAt == null || scheduledAt === '') return false; // no time = now (computeNextRun)
  return typeof scheduledAt !== 'string' || !Number.isFinite(Date.parse(scheduledAt));
}
const BAD_TIME = { error: 'scheduled_at must be a date-time', code: 'bad-scheduled-at' };

// Compute the initial next_run_at from the schedule fields.
function computeNextRun(body: any): string | null {
  if (body.schedule_type === 'now') return new Date().toISOString();
  if (body.schedule_type === 'once_at' || body.schedule_type === 'recurring') {
    return body.scheduled_at ? new Date(body.scheduled_at).toISOString() : new Date().toISOString();
  }
  return null;
}

// GET /api/notifications — list scheduled + sent (admin).
export async function GET(request: Request) {
  try {
    const { denied } = await requireApprover(request);
    if (denied) return denied;

    const supabase = createServerClient();
    const { data, error } = await selectKnownColumns((cols) => supabase
      .from('scheduled_notifications')
      .select(cols)
      .eq('kind', 'custom')
      .order('created_at', { ascending: false })
      .limit(100), LIST_COLUMNS);
    if (error) throw error;
    return NextResponse.json({ notifications: data || [] });
  } catch (err: unknown) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

// POST /api/notifications — create (and, for schedule_type 'now', send immediately).
async function callerAthleteId(request: Request): Promise<string | null> {
  const { caller } = await resolveVerifiedCaller(request);
  return caller?.athleteId ?? null;
}

export async function POST(request: Request) {
  try {
    const { denied, email: actorEmail } = await requireApprover(request);
    if (denied) return denied;

    const body = await request.json();
    const { title_he, body_he } = body;

    if (!title_he || !body_he) {
      return NextResponse.json({ error: 'title_he and body_he are required' }, { status: 400 });
    }
    // A non-positive interval never advances forward (cron/notifications'
    // `advance()` would move next_run_at backward or leave it stuck), which
    // makes it due on every tick forever — a runaway re-send to the whole
    // audience with nothing to stop it short of an admin noticing and
    // cancelling the row by hand.
    if (body.schedule_type === 'recurring' && (!Number.isInteger(body.recur_interval) || body.recur_interval < 1)) {
      return NextResponse.json({ error: 'Recurring interval must be a whole number ≥ 1' }, { status: 400 });
    }
    // A time that has gone by used to send at the next scan, unannounced — and a recurring
    // one would then fire once for every run it had "missed".
    if (badScheduledAt(body.schedule_type, body.scheduled_at)) return NextResponse.json(BAD_TIME, { status: 400 });
    if ((body.schedule_type === 'once_at' || body.schedule_type === 'recurring') && isPastSchedule(body.scheduled_at, Date.now())) {
      return NextResponse.json({ error: 'השעה שבחרת כבר עברה — בחרו שעה מאוחרת יותר' }, { status: 400 });
    }

    const refused = await refuseTrack(request, body);
    if (refused) return refused;

    const supabase = createServerClient();
    const row = {
      kind: 'custom',
      title_he,
      body_he,
      title_en: body.title_en || null,
      body_en: body.body_en || null,
      url: body.url || '/dashboard',
      image_url: body.image_url || null,
      audience_type: body.audience_type || 'all',
      audience_id: body.audience_id || null,
      schedule_type: body.schedule_type || 'now',
      scheduled_at: body.scheduled_at || null,
      recur_interval: body.schedule_type === 'recurring' ? body.recur_interval : null,
      recur_unit: body.schedule_type === 'recurring' ? (body.recur_unit || null) : null,
      // Send-now: no next_run_at. This request sends it below; a due one would let the
      // every-minute scanner (cron/notifications) pick the row up mid-send and push it twice.
      next_run_at: (body.schedule_type || 'now') === 'now' ? null : computeNextRun(body),
      status: 'scheduled',
      created_by: actorEmail,
      // "נשלח בשם" (תחילת שבוע): no actor = the club; `as: 'me'` = the sender, by their own row.
      ...(body.as === 'me' ? { actor_athlete_id: await callerAthleteId(request) } : {}),
    };

    let { data: created, error } = await supabase
      .from('scheduled_notifications')
      .insert(row)
      .select()
      .single();
    if (error?.code === '42703' || error?.code === 'PGRST204') {
      // image_url not migrated yet — retry without it rather than failing
      // every broadcast over one missing column.
      const { image_url, ...rowWithoutImage } = row;
      ({ data: created, error } = await supabase
        .from('scheduled_notifications')
        .insert(rowWithoutImage)
        .select()
        .single());
    }
    if (error) throw error;
    if (!created) return NextResponse.json({ error: 'Failed to create notification' }, { status: 500 });

    // Who can see the feed post it leaves (now, or when the cron sends it): told when wider than the audience picked.
    const packOnly = row.audience_type === 'group' && (await packFeedAudienceOn(supabase));
    // A recurring one leaves no post (lib/feed/announce).
    const reach = row.schedule_type === 'recurring' ? { visibleTo: 'none' as const } : reachAnswer(row.audience_type, packOnly);

    // Send-now: deliver immediately and mark sent, rather than waiting for the
    // scanner cron's next tick.
    if (row.schedule_type === 'now') {
      // Each recipient gets the column they can read. This used to be
      // `title_he || title_en`, which meant an admin who filled in BOTH
      // languages still only ever reached Hebrew.
      const push = (locale: NotificationLocale) => ({
        title: pickBilingual(locale, { he: row.title_he, en: row.title_en }) || 'Madregot',
        body: pickBilingual(locale, { he: row.body_he, en: row.body_en }),
        url: row.url,
        tag: `notif-${created.id}`,
        // Coach-composed general announcements are the "news" toggle — this
        // used to be unmutable by design; the athlete-facing ask was
        // explicitly to be able to turn general news on/off, so it's now a
        // normal category like everything else instead of forced-on.
        category: 'news' as const,
        ...(row.image_url ? { icon: row.image_url, image: row.image_url } : {}),
      });
      // notif_unified_senders (d0112): the same audience resolve + push through sendNotification. The
      // scheduled_notifications row above stays the broadcast's record (no inbox rows per member, as before).
      let sent: number;
      try {
        await rowSendWaits(); // item 142: the scanner asks the owner first, and then sends it
        ({ sent } = (await unifiedSendersOn())
          ? await sendNotification('custom', { audience: row.audience_type, id: row.audience_id }, { push })
          : await legacyPush.localized(await resolveAudience(row.audience_type, row.audience_id), push));
      } catch (err) {
        if (!isPeopleNotRead(err)) throw err;
        // Nobody got it, so it is not "sent": the scanner (cron/notifications) sends it once they can be read.
        const next_run_at = await leaveForScanner(supabase, created.id);
        return NextResponse.json({ notification: { ...created, next_run_at }, sent: 0, waiting: true, ...reach });
      }
      await supabase
        .from('scheduled_notifications')
        .update({ status: 'sent', last_sent_at: new Date().toISOString(), sent_count: sent })
        .eq('id', created.id);
      // Leave the broadcast in the feed too, so it outlives the notification
      // shade — see lib/feed/announce.ts for what it does and does not publish.
      await publishAnnouncement(supabase, { ...created, pack_only: packOnly });
      return NextResponse.json({ notification: { ...created, status: 'sent', sent_count: sent }, sent, ...reach });
    }

    return NextResponse.json({ notification: created, ...reach });
  } catch (err: unknown) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

/**
 * "Not this week" for a repeating notification: only its next run moves, past the week; the row stays scheduled. The
 * write matches the run that was read, as the sender's own claim does (api/cron/notifications), so a send going out
 * right now and this one cannot both win. The answer's `skipped` says it was done: an older server answers 200 to
 * this body too, without it.
 */
async function skipWeek(id: string, week: unknown): Promise<NextResponse> {
  if (typeof week !== 'string' || !isCalendarDate(week) || new Date(`${week}T12:00:00Z`).getUTCDay() !== 0) {
    return NextResponse.json({ error: 'skip_week must be the Sunday of a week', code: 'bad-week' }, { status: 400 });
  }
  const supabase = createServerClient();
  const { data: n, error } = await supabase.from('scheduled_notifications')
    .select('id, kind, status, schedule_type, next_run_at, recur_interval, recur_unit').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!n) return NextResponse.json({ error: 'notification not found', code: 'not_found' }, { status: 404 });
  if (n.kind !== 'custom' || n.status !== 'scheduled' || n.schedule_type !== 'recurring' || !n.recur_interval || !n.recur_unit || !n.next_run_at) {
    return NextResponse.json({ error: 'only a repeating notification that is still running can skip a week', code: 'not-repeating' }, { status: 409 });
  }
  const after = runAfterWeek(n, week, Date.now());
  if ('early' in after) {
    return NextResponse.json({ error: 'the next send is before that week', code: 'earlier-send-waiting' }, { status: 409 });
  }
  if (!after.nextRunAt) return NextResponse.json({ skipped: true, next_run_at: n.next_run_at });
  const { data: won, error: writeError } = await supabase.from('scheduled_notifications')
    .update({ next_run_at: after.nextRunAt, updated_at: new Date().toISOString() })
    .eq('id', id).eq('status', 'scheduled').eq('next_run_at', n.next_run_at).select('id');
  if (writeError) throw writeError;
  if (!won?.length) {
    return NextResponse.json({ error: 'it was sent or changed just now', code: 'changed-meanwhile' }, { status: 409 });
  }
  return NextResponse.json({ skipped: true, next_run_at: after.nextRunAt });
}

// PUT /api/notifications — edit a scheduled notification, cancel it (a repeating one: the whole series), or, with
// `skip_week`, skip one week of a repeating one.
export async function PUT(request: Request) {
  try {
    const { denied } = await requireApprover(request);
    if (denied) return denied;

    const body = await request.json();
    const { id } = body;
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
    if ('skip_week' in body) return await refuseChange(request, createServerClient(), id, body) ?? await skipWeek(id, body.skip_week);
    // Same runaway-recurrence guard as POST — see the comment there.
    const effectiveScheduleType = body.schedule_type ?? body.scheduleType;
    if (
      (effectiveScheduleType === 'recurring' || ('recur_interval' in body && effectiveScheduleType === undefined))
      && 'recur_interval' in body
      && (!Number.isInteger(body.recur_interval) || body.recur_interval < 1)
    ) {
      return NextResponse.json({ error: 'Recurring interval must be a whole number ≥ 1' }, { status: 400 });
    }

    if ('scheduled_at' in body && body.status !== 'cancelled' && isPastSchedule(body.scheduled_at, Date.now())) {
      return NextResponse.json({ error: 'השעה שבחרת כבר עברה — בחרו שעה מאוחרת יותר' }, { status: 400 });
    }

    const supabase = createServerClient();
    const refused = body.status === 'cancelled' ? null : await refuseChange(request, supabase, id, body);
    if (refused) return refused;
    // next_run_at is derived from BOTH schedule fields. A PUT carrying only one of them
    // used to recompute from the body alone: a new time without schedule_type set
    // next_run_at to null (never sent), a schedule_type without the time set it to now
    // (sent at once). The missing one comes from the stored row.
    let schedule: { schedule_type: unknown; scheduled_at: unknown } | null = null;
    if ('scheduled_at' in body || 'schedule_type' in body) {
      schedule = { schedule_type: body.schedule_type, scheduled_at: body.scheduled_at };
      if (!('scheduled_at' in body && 'schedule_type' in body)) {
        const { data: stored, error: storedError } = await supabase
          .from('scheduled_notifications')
          .select('schedule_type, scheduled_at')
          .eq('id', id)
          .maybeSingle();
        if (storedError) throw storedError;
        if (!stored) return NextResponse.json({ error: 'notification not found', code: 'not_found' }, { status: 404 });
        schedule = {
          schedule_type: 'schedule_type' in body ? body.schedule_type : stored.schedule_type,
          scheduled_at: 'scheduled_at' in body ? body.scheduled_at : stored.scheduled_at,
        };
      }
      if (body.status !== 'cancelled' && badScheduledAt(schedule.schedule_type, schedule.scheduled_at)) {
        return NextResponse.json(BAD_TIME, { status: 400 });
      }
    }
    const update: any = { updated_at: new Date().toISOString() };
    for (const k of ['title_he', 'body_he', 'title_en', 'body_en', 'url', 'image_url', 'audience_type', 'audience_id', 'schedule_type', 'scheduled_at', 'recur_interval', 'recur_unit', 'status']) {
      if (k in body) update[k] = body[k];
    }
    if (schedule) {
      update.next_run_at = body.status === 'cancelled' && badScheduledAt(schedule.schedule_type, schedule.scheduled_at)
        ? null
        : computeNextRun(schedule);
    }

    let { data, error } = await supabase
      .from('scheduled_notifications')
      .update(update)
      .eq('id', id)
      .eq('status', 'scheduled')
      .select()
      .maybeSingle();
    if ((error?.code === '42703' || error?.code === 'PGRST204') && 'image_url' in update) {
      const { image_url, ...updateWithoutImage } = update;
      ({ data, error } = await supabase
        .from('scheduled_notifications')
        .update(updateWithoutImage)
        .eq('id', id)
        .eq('status', 'scheduled')
        .select()
        .maybeSingle());
    }
    if (error) throw error;
    if (!data) return await notWaiting(supabase, id, body);
    return NextResponse.json({ notification: data });
  } catch (err: unknown) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

/**
 * No row changed: the message no longer waits. Matching by id alone answered "done" for one that
 * already went out, and a cancel then took it out of every member's inbox (which lists 'sent' rows).
 * A recurring one keeps 'scheduled' between its runs, so it stays editable.
 */
async function notWaiting(supabase: ReturnType<typeof createServerClient>, id: string, body: { status?: unknown }) {
  const { data: row, error } = await supabase.from('scheduled_notifications').select().eq('id', id).maybeSingle();
  if (error) throw error;
  if (!row) return NextResponse.json({ error: 'notification not found', code: 'not_found' }, { status: 404 });
  const cancelled = row.status === 'cancelled';
  // The same cancel again, after an answer that got lost: it is what was asked for.
  if (cancelled && body.status === 'cancelled') return NextResponse.json({ notification: row });
  return NextResponse.json(
    { error: cancelled ? 'ההתראה כבר בוטלה, אי אפשר לשנות אותה' : 'ההתראה כבר נשלחה, אי אפשר לשנות או לבטל אותה', code: 'not_waiting' },
    { status: 409 },
  );
}

// DELETE /api/notifications?id=… — remove a notification.
export async function DELETE(request: Request) {
  try {
    const { denied } = await requireApprover(request);
    if (denied) return denied;

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
    const supabase = createServerClient();
    const { error } = await supabase.from('scheduled_notifications').delete().eq('id', id);
    if (error) throw error;
    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

/** A message to one track of the academy: the academy's managers only (lib/academy/track-audience). */
async function refuseTrack(request: Request, body: { audience_type?: unknown }): Promise<Response | null> {
  if (!isTrackAudience(body.audience_type)) return null;
  const { denied, caller } = await resolveVerifiedCaller(request);
  return denied ?? refuseTrackAudience(createServerClient(), caller, body.audience_type);
}

/**
 * Any change of a waiting message to one track goes by the track's rule: its words, its hour, a skipped week, also one that aims it
 * elsewhere. Cancelling is every approver's and does not come here.
 */
async function refuseChange(request: Request, db: ReturnType<typeof createServerClient>, id: string, body: { audience_type?: unknown }): Promise<Response | null> {
  const { data: was, error } = await db.from('scheduled_notifications').select('audience_type, status').eq('id', id).maybeSingle();
  if (error) throw error;
  return await refuseTrack(request, body) ?? (was?.status === 'scheduled' ? await refuseTrack(request, was) : null);
}
