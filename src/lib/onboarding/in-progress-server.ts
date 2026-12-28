import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled, enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { youthAthleteIds } from '@/lib/youth/world';
import { loadOnboardingJourney } from '@/lib/onboarding/journey-load';
import { nudgeOne } from '@/lib/admin/entry-nudge';
import { certainlyNotSent } from '@/lib/email/not-sent';
import { noClearAnswer } from '@/lib/push';
import { readIn } from '@/lib/cron/tick-batch';
import { readAllRows } from '@/lib/supabase/paginate';
import { realEmail } from '@/lib/admin/entry-queue';
import { resendJoinLink } from '@/lib/admin/join-link-resend';
import type { JourneyPerson } from '@/lib/onboarding/journey';
import {
  JOINERS_IN_PROGRESS_FEATURE, inProgressBoard, israelDayStartIso, reminderFor, stepOf, wasRemindedToday, worldOf,
  type InProgressBoard, type Reminder, type RemindedToday, type World,
} from '@/lib/onboarding/in-progress';

/**
 * The server half of F2 (joiners_in_progress): GET /api/admin/joiners/in-progress and
 * POST /api/admin/joiners/remind. Contract: docs/native-contracts/joiners-in-progress.md.
 *
 * Gate, in order: a verified staff session (401 / 403 `staff_required`), then approvers / super user only —
 * the funnel's and the entry reminder's own gate, since this lists names and journeys and prods a named
 * person (403 `approver_required`), then the flag per caller (off → 404 `feature_off`). The POST is refused
 * while viewing-as (403 `view_as`).
 */

type Db = ReturnType<typeof createServerClient>;

export const joinersErr = (status: number, code: string, extra?: Record<string, unknown>) =>
  NextResponse.json({ error: code, code, ...extra }, { status });

export async function joinersGate(request: Request, write: boolean): Promise<{ denied: Response } | { denied: null; caller: VerifiedCaller; db: Db }> {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { denied };
  if (!caller.isSuperUser && !caller.canApprove) return { denied: joinersErr(403, 'approver_required') };
  if (write && caller.viewingAsBy) return { denied: joinersErr(403, 'view_as') };
  const db = createServerClient();
  const on = caller.athleteId
    ? await isFeatureEnabled(JOINERS_IN_PROGRESS_FEATURE, caller.athleteId, db)
    : resolveClubScope(JOINERS_IN_PROGRESS_FEATURE, (await enablementRows(JOINERS_IN_PROGRESS_FEATURE, db)) ?? []);
  if (!on) return { denied: joinersErr(404, 'feature_off') };
  return { denied: null, caller, db };
}

type MailRow = { athlete_id: string | null; signup_request_id: string | null; template: string; status?: string | null; error_code?: string | null };
type DeliveryLog = { nid: string; athlete_id: string | null; accepted: boolean | null; error: string | null; shown_at: string | null };

/** A device row that says the push certainly did not go: no device, the maintenance wall, or a clear refusal. A quiet-hours row
 *  is not here: that push may have been kept for later. */
function deviceTurnedDown(d: DeliveryLog): boolean {
  if (d.accepted !== false || d.shown_at) return false;
  if (d.error === 'no-device' || d.error === 'maintenance') return true;
  const status = /^(?:apns:)?(\d{3})(?: |$)/.exec(d.error ?? '')?.[1];
  return !!status && !noClearAnswer(Number(status));
}

/**
 * Of the people whose every entry reminder today says it reached no device, those it certainly did not reach in any way.
 * Both logs are best effort, so a missing row proves nothing: each reminder needs its own device rows, all turned down, and
 * its own mail that did not go (or there is no address to write to). Not known = it reached them.
 */
async function reachedNobody(db: Db, since: string, reminders: ReadonlyMap<string, number>, mails: MailRow[]): Promise<Set<string>> {
  const ids = [...reminders.keys()];
  if (!ids.length) return new Set();
  try {
    const [devices, people] = await Promise.all([
      readIn<DeliveryLog>('entry reminder devices', ids, (chunk, from, to) => db.from('push_deliveries')
        .select('nid, athlete_id, accepted, error, shown_at').eq('kind', 'entry_nudge').gte('sent_at', since).in('athlete_id', chunk).order('id').range(from, to), { orThrow: true }),
      readIn<{ id: string; email: string | null }>('entry reminder addresses', ids, (chunk, from, to) => db.from('athletes')
        .select('id, email').in('id', chunk).order('id').range(from, to), { orThrow: true }),
    ]);
    const noAddress = new Set(people.filter((p) => !realEmail(p.email)).map((p) => p.id));
    return new Set(ids.filter((id) => {
      const sends = reminders.get(id)!;
      const mine = devices.filter((d) => d.athlete_id === id);
      if (new Set(mine.map((d) => d.nid)).size < sends || !mine.every(deviceTurnedDown)) return false;
      const unsent = mails.filter((m) => m.template === 'entry_nudge' && m.athlete_id === id && certainlyNotSent(m)).length;
      return unsent >= sends || noAddress.has(id);
    }));
  } catch {
    return new Set();
  }
}

/**
 * Who was already reminded today (Israel day), from the logs every reminder writes anyway — no new table:
 *  - the entry reminder always writes a `scheduled_notifications` row (kind `entry_nudge`, even inbox-only),
 *    and its email fallback an `email_log` row (template `entry_nudge`). A row that certainly reached no device and no
 *    mailbox is not a reminder (`reachedNobody`);
 *  - the join link is the approval mail (`email_log` template `registration_approved`, by request id).
 * A mail that certainly did not go (lib/email/not-sent.ts) is not a reminder. One that may have gone counts: `failed`, or
 * `refused` after a time-out or a fault of the mail service.
 * Either door counts — the entry queue's button and this one share the one-a-day budget.
 */
export async function remindedToday(db: Db, now: Date = new Date()): Promise<RemindedToday> {
  const since = israelDayStartIso(now);
  const athletes = new Set<string>();
  const requests = new Set<string>();
  const [pushes, mails] = await Promise.all([
    readAllRows((from, to) => db.from('scheduled_notifications').select('audience_id, sent_count').eq('audience_type', 'athlete').eq('kind', 'entry_nudge').gte('created_at', since).order('id').range(from, to)),
    readAllRows((from, to) => db.from('email_log').select('athlete_id, signup_request_id, template, status, error_code').in('template', ['entry_nudge', 'registration_approved']).gte('created_at', since).order('id').range(from, to)),
  ]);
  // A log we cannot read must not turn into "nobody was reminded" — that is how a person gets two a day.
  if (pushes.error || mails.error) throw new Error('reminder log read failed');
  const mailRows = (mails.data ?? []) as MailRow[];
  const noDevice = new Map<string, number>();
  for (const r of (pushes.data ?? []) as Array<{ audience_id: string | null; sent_count?: number | null }>) {
    if (!r.audience_id) continue;
    if (r.sent_count === 0) noDevice.set(r.audience_id, (noDevice.get(r.audience_id) ?? 0) + 1);
    else athletes.add(r.audience_id);
  }
  for (const id of athletes) noDevice.delete(id);
  const pushed = new Set(athletes);
  const byMail = new Set<string>();
  const nobody = await reachedNobody(db, since, noDevice, mailRows);
  for (const id of noDevice.keys()) if (!nobody.has(id)) athletes.add(id);
  for (const r of mailRows) {
    if (certainlyNotSent(r)) continue;
    if (r.template === 'entry_nudge' && r.athlete_id) {
      athletes.add(r.athlete_id);
      if (!pushed.has(r.athlete_id)) byMail.add(r.athlete_id);
    }
    if (r.template === 'registration_approved' && r.signup_request_id) requests.add(r.signup_request_id);
  }
  return { athletes, requests, byMail };
}

/**
 * Which of these members were already reminded today, and how it went: `remindJoiner`'s own rule, for a door that knows only
 * the member. The join link counts too, through their registration. Throws when it cannot be read: then nobody is reminded.
 */
export async function remindedMembers(db: Db, ids: string[], now: Date = new Date()): Promise<Map<string, 'push' | 'mail'>> {
  const today = await remindedToday(db, now);
  const out = new Map<string, 'push' | 'mail'>();
  for (const id of ids) if (today.athletes.has(id)) out.set(id, today.byMail?.has(id) ? 'mail' : 'push');
  const left = ids.filter((id) => !out.has(id));
  if (!today.requests.size || !left.length) return out;
  const rows = await readIn<{ id: string; athlete_id: string | null }>('registrations', left, (chunk, from, to) =>
    db.from('signup_requests').select('id, athlete_id').in('athlete_id', chunk).order('id').range(from, to), { orThrow: true });
  for (const r of rows) if (r.athlete_id && today.requests.has(r.id)) out.set(r.athlete_id, 'mail');
  return out;
}

/** The club lane and the youth ids, or null when the youth read failed (fails closed: no list mixes worlds). */
async function clubAndYouth(db: Db, now: Date): Promise<{ club: JourneyPerson[]; youth: Set<string> } | null> {
  const [journey, youth] = await Promise.all([loadOnboardingJourney(db, now), youthAthleteIds(db)]);
  if (youth.failed) return null;
  return { club: journey.journey.club.people, youth: youth.ids };
}

export async function loadInProgress(db: Db, now: Date = new Date()): Promise<InProgressBoard | null> {
  const [cy, reminded] = await Promise.all([clubAndYouth(db, now), remindedToday(db, now)]);
  if (!cy) return null;
  return inProgressBoard(cy.club, cy.youth, reminded);
}

export type RemindOutcome =
  | { ok: false; status: number; code: string }
  | { ok: true; reminder: Reminder; world: World; reachable?: boolean; emailed: boolean };

/**
 * One reminder to one person. Everything that decides it comes from the server's own read, never the body:
 * the person must be on the way in now, their stage picks the reminder, and the logs decide whether today's
 * is already spent.
 */
export async function remindJoiner(db: Db, caller: VerifiedCaller, key: string, now: Date = new Date()): Promise<RemindOutcome> {
  const cy = await clubAndYouth(db, now);
  if (!cy) return { ok: false, status: 503, code: 'youth_unknown' };
  const p = cy.club.find((x) => x.key === key);
  if (!p || !stepOf(p.at)) return { ok: false, status: 404, code: 'not_in_progress' };
  const reminder = reminderFor(p);
  if (!reminder) return { ok: false, status: 409, code: 'nothing_to_send' };
  if (wasRemindedToday(p, await remindedToday(db, now))) return { ok: false, status: 429, code: 'rate_limited' };
  const world = worldOf(p, cy.youth);
  if (reminder === 'join_link') {
    const r = await resendJoinLink(db, p.requestId!, caller.isSuperUser, { reopen: false });
    if (!r.found || !r.approved) return { ok: false, status: 409, code: 'nothing_to_send' };
    return { ok: true, reminder, world, emailed: r.emailed };
  }
  const one = await nudgeOne(db, caller, p.athleteId!);
  if (!one.found) return { ok: false, status: 404, code: 'not_in_progress' };
  return { ok: true, reminder, world, reachable: one.reachable, emailed: one.emailed };
}
