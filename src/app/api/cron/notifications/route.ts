import { errorCode } from '@/lib/errors/swallowed';
import { monitorCron } from '@/lib/sentry/cron';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveAudience, subscriptionsForAthletes } from '@/lib/push';
import { legacyPush } from '@/lib/notifications/legacy-transport';
import { sendNotification } from '@/lib/notifications/send';
import { unifiedSendersOn } from '@/lib/notifications/unified-flag';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { QUIET_DEFERRED_KIND } from '@/lib/notifications/quiet-hours';
import { neutralHeldCopy, pushNeutralTextOn } from '@/lib/notifications/neutral-push';
import { deferredCategory, deferredStillEligible, mayTryAgain } from '@/lib/notifications/quiet-deferred';
import { pickBilingual, surveyReminderBody } from '@/lib/notifications/copy';
import { publishAnnouncement } from '@/lib/feed/announce';
import { ACADEMY_REMINDER_KINDS } from '@/lib/academy/testReminders';
import { cronPaused } from '@/lib/cron-pause';
import { cronAuthDenied } from '@/lib/cron/auth';
import { nextRecurrence } from '@/lib/notifications/scheduling';
import { isReminderKind, reminderWho } from '@/lib/survey-reminders';
import { notifySurveyNonResponders } from '@/lib/surveys';
import { isPeopleNotRead, PeopleNotRead } from '@/lib/notifications/people-not-read';
import { stopsBefore, markSent, startSending, withApproval, withGateOff } from '@/lib/notifications/send-approval';
import { dropRow, rowStopped, rowVerdict, runSendApprovals } from '@/lib/notifications/send-approval-run';
import { TimeoutError, withTimeout } from '@/lib/with-timeout';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * A held row is claimed, then it is read whether it is still to be sent, and a read that failed gives the row back. All of it
 * has to end inside maxDuration, or the row stays claimed with nobody told: claimed in the first HELD_START_MS only (a claim may
 * take the database's 30 s), read for RIGHTS_MS at most and never past RIGHTS_END_MS, given back in GIVE_BACK_MS.
 */
const HELD_START_MS = 20_000;
const RIGHTS_MS = 8_000;
const RIGHTS_END_MS = 53_000;
const GIVE_BACK_MS = 5_000;
/**
 * Any other row is given back in the time that is left, up to a write's usual 30 s: its people read gives up after 8 s, so the
 * database may still be stalled, and a row that is not given back is never sent. Nothing is claimed after CLAIM_UNTIL_MS: 8 s for
 * the people and GIVE_BACK_MS still fit before GIVE_BACK_END_MS. What is not claimed is sent by the next run, a minute later.
 */
const GIVE_BACK_MAX_MS = 30_000;
const GIVE_BACK_END_MS = 58_000;
const CLAIM_UNTIL_MS = 45_000;

/**
 * Notification Center scanner. Vercel Cron runs it every minute (vercel.json), and it is
 * the only thing that does — the 5-minute tick used to call it too, and at 06:00 UTC the
 * two ran at once over the same rows. Finds notifications whose next_run_at has passed,
 * CLAIMS each one (moves it on, `WHERE` it still has the next_run_at it was read with), and
 * sends only what it claimed: two overlapping runs can no longer both send the same row.
 * A recurring row moves to its next run in Israel's wall clock, past any it missed.
 * "Send now" delivers from the API route and never waits for this.
 */
async function run(request: Request) {
  const started = Date.now();
  if (await cronPaused()) return NextResponse.json({ paused: true });
  const denied = cronAuthDenied(request);
  if (denied) return denied;

  const supabase = createServerClient();
  // Short for the reads whose failure sends nothing and is tried again a minute later: which rows are due, a poll, the people.
  const people: typeof resolveAudience = (type, id) => resolveAudience(type, id, { shortReads: true });
  const nowIso = new Date().toISOString();

  // Academy test reminders are deliberately NOT ours. They live in this table (migration 112
  // chose that over a second reminder engine), but this scanner sends every due row it finds,
  // unconditionally — which is right for a broadcast and wrong for the follow-up reminder, whose
  // whole content is "we have no result for your test". That one has to be checked against the
  // invitation first, because sending it to somebody who ran the test is the message this
  // product cannot take back. So `dispatchDueTestReminders` owns those two kinds (it runs from
  // five-minute tick) and they are skipped here: two scanners
  // over the same rows would race to send the same push twice.
  const { data: due, error } = await createServerClient({ shortReads: true })
    .from('scheduled_notifications')
    .select('*')
    .eq('status', 'scheduled')
    .not('kind', 'in', `(${ACADEMY_REMINDER_KINDS.join(',')})`)
    .lte('next_run_at', nowIso) // leaves out a row with no time
    .order('next_run_at'); // the oldest first: a run may end before the last one

  if (error) return NextResponse.json({ error: 'Internal error' }, { status: 500 });

  // Item 142 (switch send_approval_gate): the owner's approval of group sends. The rows below go by its answer. After the rows that
  // are due, so with the switch off nothing is read before them; its reads are short, its writes are not.
  const approvals = await runSendApprovals(createServerClient({ shortReads: true }));

  const results: Array<{ id: string; sent: number }> = [];
  // notif_unified_senders (d0112), read once per scan.
  const unified = await unifiedSendersOn();

  const stops = approvals || !(due || []).some((n) => n.kind !== QUIET_DEFERRED_KIND) ? [] : await stopsBefore();

  for (const [i, n] of (due || []).entries()) {
    // Not claimed, so it stays scheduled: the next run starts with time to spare.
    if (n.kind === QUIET_DEFERRED_KIND && Date.now() - started > HELD_START_MS) continue;
    if (Date.now() - started > CLAIM_UNTIL_MS) {
      console.warn(`[cron/notifications] out of time, rows left for the next run: ${due!.length - i}`);
      break;
    }
    let claimed: { status?: string; next_run_at?: string } | null = null;
    try {
      const said = approvals ? rowVerdict(n, approvals.held, Date.now()) : null;
      // Stopped by the owner, and the switch turned off before the minute job had taken it off.
      if (rowStopped(n, stops)) { await dropRow(supabase, n, Date.now()); continue; }
      if (said?.say === 'wait') continue;
      if (said?.say === 'drop') { await dropRow(supabase, n, Date.now()); continue; }
      // From here "stop" comes too late; stopped just now = the next run takes it off.
      if (said?.held && !(await startSending(supabase, [said.held]))) continue;
      const passed = <T,>(send: () => Promise<T>): Promise<T> => (said ? withApproval(send) : withGateOff(send));
      const sentOf = async (sent: number) => { if (said?.held) await markSent(supabase, [said.held], sent); };
      // Claim first. The update only matches while the row still has the next_run_at we
      // read, so whichever run gets here second matches nothing and sends nothing.
      const recurring = n.schedule_type === 'recurring' && n.recur_interval && n.recur_unit;
      // A poll's reminder ends 'silent', not 'sent': it went only to whoever had not answered,
      // so it must not land in everybody's inbox (which lists 'sent' rows by audience).
      // A held-over quiet-hours alert is silent too: its inbox row was written when it first fired.
      const reminder = isReminderKind(n.kind) || n.kind === QUIET_DEFERRED_KIND;
      const claim = recurring
        ? { next_run_at: nextRecurrence(n.next_run_at, n.recur_interval, n.recur_unit, Date.now()), last_sent_at: nowIso, updated_at: nowIso }
        : { status: reminder ? 'silent' : 'sent', last_sent_at: nowIso, updated_at: nowIso };
      const { data: won } = await supabase
        .from('scheduled_notifications')
        .update(claim)
        .eq('id', n.id)
        .eq('status', 'scheduled')
        .eq('next_run_at', n.next_run_at)
        .select('id');
      if (!won || won.length === 0) continue;
      claimed = claim;

      // A staff alert held over the recipient's quiet hours (lib/push.ts): to that one
      // person, as management, never as a club announcement.
      if (n.kind === QUIET_DEFERRED_KIND) {
        // Re-checked at delivery, not trusted from enqueue. Reads only: when it takes too long the run goes on, and nothing was sent.
        const rights = async () => {
          const elig = await deferredStillEligible(supabase, n);
          const one = elig.ok && n.audience_id ? await subscriptionsForAthletes([n.audience_id], { orThrow: true }) : [];
          return { elig, one, neutral: elig.ok && await pushNeutralTextOn(supabase) };
        };
        const left = Math.max(0, Math.min(RIGHTS_MS, started + RIGHTS_END_MS - Date.now()));
        const { elig, one, neutral } = await withTimeout(rights(), left, 'who may hear of it')
          .catch((err: unknown) => { throw err instanceof TimeoutError ? new PeopleNotRead('who may hear of it', err) : err; });
        if (!elig.ok) {
          console.info(`[cron/notifications] deferred ${n.id} not sent: ${elig.reason}`);
          await supabase.from('scheduled_notifications').update({ sent_count: 0 }).eq('id', n.id);
          results.push({ id: n.id, sent: 0 });
          continue;
        }
        // A pain alert stays management; a held plan / training reminder keeps its own category (SC-2).
        const category = deferredCategory(n);
        const text = { title: n.title_he, body: n.body_he };
        const held = neutral ? neutralHeldCopy(n.created_by, text) : text;
        const or = elig.orCategory ? { orCategory: elig.orCategory } : {};
        // The one sender exempt from quiet hours: it IS the delivery the window held back.
        const { sent } = unified
          ? await sendNotification(QUIET_DEFERRED_KIND, { devices: one }, {
            push: () => ({ ...held, url: n.url ?? undefined, category, kind: 'quiet_deferred', ...or }),
            transport: 'single',
            quietHours: 'exempt',
          })
          : await legacyPush.detailed(one, { ...held, url: n.url ?? undefined, category, kind: 'quiet_deferred', deferred: true, ...or });
        await supabase.from('scheduled_notifications').update({ sent_count: sent }).eq('id', n.id);
        results.push({ id: n.id, sent });
        continue;
      }
      // A poll's reminder (lib/survey-reminders): only to the people its kind names (who still
      // hasn't answered, unless the staff chose otherwise), and nothing once the poll has closed.
      if (reminder) {
        const sent = n.survey_id ? await passed(() => surveyReminder(n)) : 0;
        await supabase.from('scheduled_notifications').update({ sent_count: sent }).eq('id', n.id);
        await sentOf(sent);
        results.push({ id: n.id, sent });
        continue;
      }

      // Recurring notifications reuse the same `notif-${n.id}` tag on every
      // fire (one-time ones only ever send once), so each new occurrence
      // REPLACES the prior one on the lock screen — set renotify so that
      // replacement still alerts the athlete instead of silently swapping it.
      // Each recipient gets the column they can read, falling back to
      // whichever one the admin actually filled in.
      const push = (locale: NotificationLocale) => ({
        title: pickBilingual(locale, { he: n.title_he, en: n.title_en }) || 'Madregot',
        body: pickBilingual(locale, { he: n.body_he, en: n.body_en }),
        url: n.url,
        tag: `notif-${n.id}`,
        renotify: n.schedule_type === 'recurring',
        // Same category as the "send now" path (api/notifications/route.ts)
        // — scheduled/recurring broadcasts are the same feature, just on a
        // timer, and shouldn't be forced-on while their immediate sibling
        // is mutable.
        category: 'news' as const,
        ...(n.image_url ? { icon: n.image_url, image: n.image_url } : {}),
      });
      // The claimed row is the record; no dedup (a recurring row legitimately sends the same tag again).
      const { sent } = await passed(async () => (unified
        ? sendNotification(String(n.kind || 'custom'), { audience: n.audience_type, id: n.audience_id }, { push }, { resolveAudience: people })
        : legacyPush.localized(await people(n.audience_type, n.audience_id), push)));
      await sentOf(sent);
      await supabase
        .from('scheduled_notifications')
        .update({ sent_count: (n.sent_count || 0) + sent })
        .eq('id', n.id);
      // Same feed trace the send-now path leaves. Recurring reminders are
      // filtered out inside publishAnnouncement, not here, so the two callers
      // cannot disagree about what counts as an announcement.
      await publishAnnouncement(supabase, n, nowIso);
      results.push({ id: n.id, sent });
    } catch (e: unknown) {
      // Don't let one bad notification block the rest. A claimed row that failed to
      // send is not retried: a missed push is better than the same one twice.
      console.error('[cron/notifications] failed for', n.id, errorCode(e));
      // Unless who to send to was not read: then nobody got it, and the claim is given back for the next run.
      if (claimed && isPeopleNotRead(e) && mayTryAgain(n, Date.now())) {
        const timeoutMs = n.kind === QUIET_DEFERRED_KIND ? GIVE_BACK_MS : Math.max(GIVE_BACK_MS, Math.min(GIVE_BACK_MAX_MS, started + GIVE_BACK_END_MS - Date.now()));
        await giveBack(createServerClient({ timeoutMs }), n, claimed, nowIso);
      }
    }
  }

  return NextResponse.json({ ok: true, processed: results.length, results });
}

/** The row as it was before this run claimed it. Only while it is still this run's claim: not one that staff cancelled since. */
async function giveBack(
  supabase: ReturnType<typeof createServerClient>,
  n: { id: string; next_run_at: string; last_sent_at?: string | null },
  claimed: { status?: string; next_run_at?: string },
  nowIso: string,
): Promise<void> {
  const { error } = await supabase
    .from('scheduled_notifications')
    .update({ status: 'scheduled', next_run_at: n.next_run_at, last_sent_at: n.last_sent_at ?? null, updated_at: nowIso })
    .eq('id', n.id)
    .eq('status', claimed.status ?? 'scheduled')
    .eq('next_run_at', claimed.next_run_at ?? n.next_run_at)
    .eq('last_sent_at', nowIso);
  if (error) console.error('[cron/notifications] not given back, so not sent:', n.id, errorCode(error));
}

async function surveyReminder(n: { kind: string; survey_id: string; audience_type: string; audience_id: string | null; title_he: string; body_he: string; id: string }): Promise<number> {
  const { data: survey, error } = await createServerClient({ shortReads: true }).from('surveys').select('closes_at').eq('id', n.survey_id).maybeSingle();
  if (error) throw new PeopleNotRead('the poll', error);
  const closes = (survey as { closes_at?: string | null } | null)?.closes_at;
  if (!survey || (closes && Date.parse(closes) <= Date.now())) return 0;
  return notifySurveyNonResponders({
    surveyId: n.survey_id,
    audienceType: n.audience_type,
    audienceId: n.audience_id,
    who: reminderWho(n.kind),
    copy: (locale) => ({ title: n.title_he, body: surveyReminderBody(n.body_he, locale) }),
    tag: `survey-reminder-${n.id}`,
    shortReads: true,
  });
}

export const GET = monitorCron('/api/cron/notifications', run);
export const POST = monitorCron('/api/cron/notifications', run);
