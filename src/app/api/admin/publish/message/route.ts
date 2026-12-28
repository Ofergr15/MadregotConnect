import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { logWeek } from '@/lib/week-setup/server';
import { israelToday } from '@/lib/utils';
import { weekOfAction } from '@/lib/week-setup/log';
import { israelParts } from '@/lib/week-setup/model';
import { createServerClient } from '@/lib/supabase/server';
import { publishGate } from '@/lib/access/publish-gate';
import { resolveAudience } from '@/lib/push';
import { legacyPush } from '@/lib/notifications/legacy-transport';
import { sendNotification } from '@/lib/notifications/send';
import { rowSendWaits } from '@/lib/notifications/send-approval';
import { isPeopleNotRead } from '@/lib/notifications/people-not-read';
import { leaveForScanner } from '@/lib/notifications/leave-for-scanner';
import { unifiedSendersOn } from '@/lib/notifications/unified-flag';
import { publishAnnouncement } from '@/lib/feed/announce';
import { closeTry, EARLIER_TRY_UNSURE, NO_EARLIER_TRY, earlierTry, EarlierTryUnsure, messageKey, openTry, partlySentText, skippedText, targetKey, type EarlierTry, type TryRecord } from '@/lib/publish/earlier-try';
import { audienceTargets, postedText, readAudience, splitMessage } from '@/lib/publish/model';
import { hasMigration161, packPostIds, pinPost, postWithText, publishClubPost } from '@/lib/publish/server';
import { packFeedAudienceOn } from '@/lib/feed/audience';
import { NOT_PINNED, PEOPLE_NEED_PUSH, peopleNeedPush, reachAnswer } from '@/lib/publish/reach';
import { HOUR_PASSED, HOUR_PASSED_UNSURE, SAVED_UNSURE, sendHour } from '@/lib/publish/passed-hour';
import { waitingAlready } from '@/lib/publish/waiting-already';
import { MIGRATION_161, pinUntil, readPinChoice } from '@/lib/publish/pin';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** Publish a club message (לפרסם › הודעה): one feed post, plus an optional push sent now or at scheduleAt. */
// POST { text, imageUrl?, audience: { mode: all|groups|people, groupIds?, athleteIds? }, scheduleAt?, push, pin?, pinDate? }
//   -> { feedItemId? , notifications: n, sent }; `pinned: false` + the reason in `notice` when a pin was asked for and is not on
//
// "לפרסם › הודעה" (mockup publish, C1). With the push: one scheduled_notifications row per
// audience target (everyone / each pack / each person), sent now or at `scheduleAt`, and the
// one feed post publishAnnouncement leaves (it folds the same text into one post). Without
// the push: the feed post alone, now. To named people that post would be the whole club's, so
// without the push it is refused (400 `people_need_push`) and nothing is published.
// A `scheduleAt` that has passed, or is under a minute away: 409 `schedule_passed`, nothing is sent or kept (lib/publish/passed-hour).
// This very message is on that hour already, from an earlier try whose answer was lost (lib/publish/waiting-already): answered as
// that one, whether the hour is ahead or has passed. Not known: 409 with `unsure: true`, `schedule_passed` or, with the hour ahead,
// `earlier_try_unsure`; nothing is added.
// To several packs or people: a try that fails part-way answers 500 with how many got it (`reached`, `notReached`), and the
// same message sent again within ten minutes skips them (lib/publish/earlier-try).
// To everyone: the same message again within ten minutes is not sent, and the answer is the first one's `sent` with a `notice`.
// The answer says who can see the post: `visibleTo` + a Hebrew `notice` when it is wider than the packs picked.
export async function POST(request: Request) {
  // Approvers as before; a messages publisher too; "באישור" keeps it as a draft (lib/access/publish-gate).
  const g = await publishGate(request, 'messages', '/api/admin/publish/message', (u) => !!u.canApprove,
    (body) => (peopleNeedPush(body) ? NextResponse.json(PEOPLE_NEED_PUSH, { status: 400 })
      : sendHour(body) === 'passed' ? NextResponse.json(HOUR_PASSED, { status: 409 }) : null));
  if (g.denied) return g.denied;
  const email = g.user.email ?? '';
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const text = typeof b?.text === 'string' ? b.text.trim().slice(0, 2000) : '';
  if (!text) return NextResponse.json({ error: 'text required' }, { status: 400 });
  const audience = readAudience(b?.audience);
  if (!audience) return NextResponse.json({ error: 'bad audience' }, { status: 400 });
  if (peopleNeedPush(b)) return NextResponse.json(PEOPLE_NEED_PUSH, { status: 400 });
  const imageUrl = typeof b?.imageUrl === 'string' && /^https:\/\//.test(b.imageUrl) ? b.imageUrl : null;
  const scheduleAt = sendHour(b);
  const db = createServerClient();
  // "נעוץ בראש הפיד" (161). Not for a scheduled message: its post does not exist yet, and the answer says so.
  const askedPin = pinUntil(readPinChoice(b?.pin), new Date(), { date: typeof b?.pinDate === 'string' ? b.pinDate : null });
  const targets = audienceTargets(audience);
  // On its hour from an earlier try. Without the push nothing is ever put on an hour.
  const onHour = scheduleAt && b?.push !== false ? await waitingAlready(db, { email, text, imageUrl, targets, scheduleAt: b?.scheduleAt }) : new Set<string>();
  if (onHour && onHour.size === targets.length && targets.length) {
    const reach = reachAnswer(targets[0]?.audience_type, audience.mode === 'groups' && (await packFeedAudienceOn(db)));
    const waits = askedPin && reach.visibleTo !== 'none' ? NOT_PINNED.waits : null;
    const notice = [reach.notice, waits].filter(Boolean).join(' ');
    return NextResponse.json({ notifications: targets.length, sent: 0, scheduled: true, ...reach, ...(waits ? { pinned: false } : {}), ...(notice ? { notice } : {}) });
  }
  if (scheduleAt === 'passed') return NextResponse.json(onHour && !onHour.size ? HOUR_PASSED : HOUR_PASSED_UNSURE, { status: 409 });
  if (!onHour) return NextResponse.json(SAVED_UNSURE, { status: 409 });
  const pin = scheduleAt ? null : askedPin;
  // In the week's log: a Saturday's message is the coming week's; a scheduled one, its day's week (lib/week-setup, 10-24).
  const logMessage = () => logWeek(db, scheduleAt ? weekOfAction(israelParts(scheduleAt).date) : weekOfAction(israelToday()),
    { athleteId: g.user.athleteId ?? null, name: g.user.name ?? '' }, 'message', 'message_sent', text.split('\n')[0].slice(0, 60));
  // The rows this request inserted that are still 'scheduled'. If the request fails, they go:
  // the coach sees "the publish failed" and retries, and a left-over 'scheduled' row would be
  // sent by cron/notifications a minute later too, so members got the push twice (14.12 report).
  const pending = new Set<string>();
  const sender = g.user.athleteId ?? email;
  const key = messageKey({ mode: audience.mode, text, imageUrl });
  const club = audience.mode === 'all';
  let prior: EarlierTry = NO_EARLIER_TRY;
  let current: TryRecord | null = null;
  /** Who it was sent to in this try; `took`: of them, at least one device took it. */
  const sentTo = new Set<string>(); const took = new Set<string>();
  const waitingFor = new Set<string>();
  let unmarked = false;
  /** Being sent to right now: a throw there does not say who of them got it. */
  let cut: string | null = null;
  try {
    if (pin && !(await hasMigration161(db))) return NextResponse.json({ error: MIGRATION_161 }, { status: 409 });
    // T121 (flag pack_feed_audience): a message to packs is one pack-only post per pack.
    const packPosts = audience.mode === 'groups' && (await packFeedAudienceOn(db));
    // FU1: every pack's copy carries this send's id, so staff see the message once (lib/feed/audience oncePerMessage).
    let messageId: string | null = packPosts ? randomUUID() : null;
    const reach = reachAnswer(targets[0]?.audience_type, packPosts);
    if (b?.push === false) {
      const media = imageUrl ? [{ path: '', url: imageUrl, w: null, h: null }] : [];
      const ids = packPosts
        ? await Promise.all(targets.map((t) => publishClubPost(db, { body: text, media, payload: { message: true, messageId }, audienceGroupId: t.audience_id })))
        : [await publishClubPost(db, { body: text, media, payload: { message: true } })];
      const pinned = !pin || await pinAll(db, ids.filter((id): id is string => !!id), pin);
      await logMessage();
      return NextResponse.json({
        feedItemId: ids[0] ?? null, notifications: 0, sent: 0, ...reach,
        ...(pinned ? {} : { pinned: false, notice: [reach.notice, NOT_PINNED.failed].filter(Boolean).join(' ') }),
      });
    }
    const { title, body } = splitMessage(text);
    let sent = 0; let rows = onHour.size; let waiting = false;
    /** The audiences it went out to now. That their post is up is not known: publishAnnouncement hides its own errors. */
    const went: string[] = [];
    let idOf = new Map<string, string>();
    if (!scheduleAt) {
      prior = await earlierTry(db, sender, key, targets, club);
      if (packPosts && prior.record?.messageId) messageId = prior.record.messageId;
      // The club has it: nothing to send, and its ten minutes go on from the first send.
      const opened = club && prior.got.size ? null
        : await openTry(db, sender, key, prior, targets.filter((t) => !prior.got.has(targetKey(t))), targets.length, messageId, club);
      if (opened) { current = opened.record; idOf = opened.idOf; }
      // Their posts are up from the earlier try, so a pin is put on them as well.
      went.push(...targets.filter((t) => prior.got.has(targetKey(t))).map((t) => t.audience_id ?? ''));
    }
    for (const t of targets) {
      const to = targetKey(t);
      if (prior.got.has(to) || onHour.has(to)) continue; // a part of the packs may be on the hour already: only the rest is added
      const row = {
        kind: 'custom', title_he: title, body_he: body, url: '/feed', image_url: imageUrl,
        audience_type: t.audience_type, audience_id: t.audience_id,
        schedule_type: scheduleAt ? 'once_at' : 'now', scheduled_at: scheduleAt,
        // Send-now: no next_run_at, so cron/notifications can't send it again while this request does.
        next_run_at: scheduleAt ?? null, status: 'scheduled', created_by: email,
        ...(idOf.has(to) ? { id: idOf.get(to) } : {}),
      };
      const table = db.from('scheduled_notifications');
      const { data: created, error } = await (prior.again.has(to) ? table.update(row).eq('id', prior.again.get(to)) : table.insert(row)).select().single();
      if (error) throw error;
      pending.add(created.id);
      rows++;
      if (scheduleAt) continue; // cron/notifications sends it and posts it then
      const push = () => ({
        title, body, url: row.url, tag: `notif-${created.id}`, category: 'news' as const,
        ...(imageUrl ? { icon: imageUrl, image: imageUrl } : {}),
      });
      // notif_unified_senders (d0112): same audience row, same resolve, same push.
      let r: { sent: number };
      cut = to;
      try {
        await rowSendWaits(); // item 142: the scanner asks the owner first, and then sends and posts it
        r = (await unifiedSendersOn())
          ? await sendNotification('custom', { audience: row.audience_type, id: row.audience_id }, { push })
          : await legacyPush.localized(await resolveAudience(row.audience_type, row.audience_id), push);
      } catch (err) {
        if (!isPeopleNotRead(err)) throw err;
        cut = null;
        // Nobody of this audience got it: the scanner (cron/notifications) sends and posts it once they can be read. A
        // 500 would have the coach send again to the packs that have it.
        // It stays in `pending`: if a later audience fails the request, this row goes too, or the coach's second try would
        // reach them twice.
        await leaveForScanner(db, created.id);
        waiting = true;
        sentTo.add(to); waitingFor.add(to);
        continue;
      }
      cut = null;
      sent += r.sent;
      sentTo.add(to); if (r.sent > 0) took.add(to);
      const marked = await db.from('scheduled_notifications').update({ status: 'sent', last_sent_at: new Date().toISOString(), sent_count: r.sent }).eq('id', created.id);
      // They have it, so this is not "the publish failed". Without next_run_at the cron never sends the row that kept 'scheduled'.
      if (marked.error) { unmarked = true; console.error('[publish/message] sent, not marked as sent:', created.id, errorCode(marked.error)); }
      pending.delete(created.id);
      await publishAnnouncement(db, { ...created, message_id: messageId, pack_only: packPosts });
      went.push(t.audience_id ?? '');
    }
    if (current) await closeTry(db, sender, key, current, new Set([...prior.got, ...sentTo]), null, club);
    // Nothing of this message went out yet: a post with the same words is an earlier one, not this one's.
    const ids = !pin || !went.length ? [] : packPosts ? await packPostIds(db, postedText(text), went) : [await postWithText(db, postedText(text))].filter((id): id is string => !!id);
    const pinSaved = !pin || await pinAll(db, ids, pin);
    // A message to named people leaves no post, so it has nothing to pin and nothing to say about it.
    const why: string[] = [];
    if (askedPin && reach.visibleTo !== 'none') {
      if (!went.length) why.push(NOT_PINNED.waits);
      else {
        if (waiting && packPosts) why.push(NOT_PINNED.some);
        if (ids.length < (packPosts ? went.length : 1)) why.push(packPosts && rows > 1 ? NOT_PINNED.lost : NOT_PINNED.missing);
        if (!pinSaved) why.push(NOT_PINNED.failed);
      }
    }
    if (!(club && prior.got.size)) await logMessage();
    const notice = [prior.got.size ? skippedText(audience.mode, prior.got.size) : null, reach.notice, ...why].filter(Boolean).join(' ');
    // `scheduled` also while nobody has it yet and it waits: today's apps read it before `sent`, and "sent to 0 phones"
    // would have the coach send it again.
    return NextResponse.json({
      notifications: rows, sent: club ? sent + prior.phones : sent, scheduled: !!scheduleAt || (waiting && sent === 0), ...(waiting ? { waiting } : {}), ...reach,
      ...(prior.got.size ? { skipped: prior.got.size } : {}), ...(why.length ? { pinned: false } : {}), ...(notice ? { notice } : {}),
    });
  } catch (err) {
    if (err instanceof EarlierTryUnsure) {
      console.error('[publish/message] an earlier try is not known, nothing sent:', err.message, errorCode(err.cause));
      return NextResponse.json(EARLIER_TRY_UNSURE, { status: 409 });
    }
    console.error('[publish/message] failed:', errorCode(err));
    const cutRow = current?.rows.filter((r) => r.to === cut).map((r) => r.id).filter((id) => pending.has(id)) ?? [];
    await dropPending(db, [...pending].filter((id) => !cutRow.includes(id)));
    // The ones left for the scanner went with the pending rows: they did not get it.
    const kept = current ? await closeTry(db, sender, key, current, new Set([...prior.got, ...[...sentTo].filter((to) => !waitingFor.has(to))]), cut, club) : false;
    // Its row goes only once the record says it is not known who got it. Left 'scheduled' with no next_run_at it says the same,
    // and no cron sends it.
    if (kept) await dropPending(db, cutRow);
    const reached = new Set([...prior.got, ...took]).size;
    return NextResponse.json({
      error: 'Failed to publish',
      ...(reached && targets.length > 1 ? {
        code: 'partly_sent', reached, notReached: targets.length - reached, message: partlySentText(audience.mode, reached, targets.length, kept && !unmarked && !cut),
      } : {}),
    }, { status: 500 });
  }
}

/**
 * Pins what was just published. False when a pin was not saved, never a throw: the message is out, and "the publish failed"
 * would have the coach send it to everybody again.
 */
async function pinAll(db: ReturnType<typeof createServerClient>, ids: string[], until: string): Promise<boolean> {
  let saved = true;
  for (const id of ids) {
    try { await pinPost(db, id, until); } catch (err) { saved = false; console.error('[publish/message] published, not pinned:', id, errorCode(err)); }
  }
  return saved;
}

/**
 * Deletes a failed request's still-'scheduled' rows so cron/notifications never sends them.
 * The table has no 'failed' state (027: draft | scheduled | sent | cancelled, + 'silent'), and
 * 'cancelled' would read in the Notification Center as a staff cancel. Only rows still
 * 'scheduled' match, so one the cron already claimed is left alone.
 */
async function dropPending(db: ReturnType<typeof createServerClient>, ids: string[]) {
  if (ids.length === 0) return;
  const { error } = await db.from('scheduled_notifications').delete().in('id', ids).eq('status', 'scheduled');
  if (error) console.error('[publish/message] could not drop the failed rows:', ids, errorCode(error));
}
