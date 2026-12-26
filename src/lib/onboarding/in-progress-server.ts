import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled, enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { youthAthleteIds } from '@/lib/youth/world';
import { loadOnboardingJourney } from '@/lib/onboarding/journey-load';
import { nudgeOne } from '@/lib/admin/entry-nudge';
import { certainlyNotSent } from '@/lib/email/not-sent';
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

/**
 * Who was already reminded today (Israel day), from the logs every reminder writes anyway — no new table:
 *  - the entry reminder always writes a `scheduled_notifications` row (kind `entry_nudge`, even inbox-only),
 *    and its email fallback an `email_log` row (template `entry_nudge`);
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
    db.from('scheduled_notifications').select('audience_id').eq('audience_type', 'athlete').eq('kind', 'entry_nudge').gte('created_at', since).limit(1000),
    db.from('email_log').select('athlete_id, signup_request_id, template, status, error_code').in('template', ['entry_nudge', 'registration_approved']).gte('created_at', since).limit(1000),
  ]);
  // A log we cannot read must not turn into "nobody was reminded" — that is how a person gets two a day.
  if (pushes.error || mails.error) throw new Error('reminder log read failed');
  for (const r of (pushes.data ?? []) as Array<{ audience_id: string | null }>) if (r.audience_id) athletes.add(r.audience_id);
  for (const r of (mails.data ?? []) as Array<{ athlete_id: string | null; signup_request_id: string | null; template: string; status?: string | null; error_code?: string | null }>) {
    if (certainlyNotSent(r)) continue;
    if (r.template === 'entry_nudge' && r.athlete_id) athletes.add(r.athlete_id);
    if (r.template === 'registration_approved' && r.signup_request_id) requests.add(r.signup_request_id);
  }
  return { athletes, requests };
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
