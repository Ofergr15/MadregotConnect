import { createServerClient } from '@/lib/supabase/server';
import { iphoneSignIns } from '@/lib/push';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { readIn } from '@/lib/cron/tick-batch';
import { deviceFromUa } from '@/lib/onboarding/events';
import { isShownStep } from '@/lib/onboarding/shown-steps';
import { buildMember, summarise, type MemberInput, type TimelineEvent } from '@/lib/onboarding/funnel';
import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { requestMark } from '@/lib/onboarding/request-mark';
import { TEST_ACCOUNT_IDS } from '@/lib/auth/test-accounts';
import { LEGACY_STAGES, placeCandidate, type CandidateEvent, type CandidateRow } from '@/lib/academy/funnel';
import {
  ACADEMY_LANE_STAGES, CLUB_STAGES, byUrgency, isTestJoiner, laneStages, placeAcademyCandidate, placeClubMember,
  type JourneyPerson, type SentItem,
} from '@/lib/onboarding/journey';

// The GET /api/admin/onboarding-funnel answer — every member who joined through the real
// process (not the 2026-09-06 club backfill), as a timeline + the funnel
// (lib/onboarding/funnel.ts). Super user / approvers only: names and journeys.
export const COHORT_SINCE = '2026-09-07T00:00:00Z';

type Req = { id: string; email: string; full_name: string | null; status: string; source: string | null; created_at: string; approved_at: string | null; athlete_id: string | null; notify_email?: string | null; group_id?: string | null };

/** The mails a person joining receives (not the staff's copies of them). */
const MEMBER_TEMPLATES = ['registration_received', 'registration_approved', 'user_approved', 'join_reminder', 'entry_nudge', 'login_code', 'phone_link', 'academy_form_received', 'academy_invite', 'academy_approved', 'academy_accepted'];
/** The pushes a person joining receives. */
const MEMBER_PUSH_KINDS = ['approval', 'entry_nudge', 'academy_joined', 'academy_trainee_assigned'];

type Db = ReturnType<typeof createServerClient>;

type Page = (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>;

/** Every row, a page at a time: one request is capped at 1,000 rows and does not say so. A page that failed is the whole read
 *  failed (no rows, and the error), never a shorter list. */
async function readAll<T>(page: Page): Promise<{ rows: T[]; error: unknown }> {
  try {
    return { rows: await fetchAllRows<T>(page as Parameters<typeof fetchAllRows<T>>[0]), error: null };
  } catch (error) {
    return { rows: [], error: error ?? new Error('not read') };
  }
}

/** For a read that decides who is on the list and where they stand: without it there is no list. A table or a column that is
 *  not in the database yet has been read in full. */
function orThrow<T>(read: { rows: T[]; error: unknown }): T[] {
  if (read.error && !isSchemaMissing(read.error)) throw read.error;
  return read.rows;
}

type CandidateDbRow = { id: string; name: string; email: string | null; goal: string | null; source: string | null; athlete_id: string | null; archived_at: string | null; archived_reason: string | null; created_at: string; invited_at: string | null; accepted_at: string | null };

/** The academy lane's two reads, started with the club lane's (they depend on nothing). */
function academyReads(db: Db) {
  return Promise.all([
    readAll<CandidateDbRow>((from, to) => db.from('academy_candidates')
      .select('id, name, email, goal, source, athlete_id, archived_at, archived_reason, created_at, invited_at, accepted_at').order('id').range(from, to)),
    readAll<{ candidate_id: string; stage: string; occurred_at: string }>((from, to) => db.from('academy_candidate_events')
      .select('candidate_id, stage, occurred_at').order('id').range(from, to)),
  ]);
}

/** The academy lane: the intake board's own placement, minus archived and test rows. */
async function academyLane(reads: Awaited<ReturnType<typeof academyReads>>, sentFor: (ids: { athleteId?: string | null; candidateId?: string | null; emails: string[] }) => SentItem[], now: Date) {
  const [cands, evs] = [orThrow(reads[0]), orThrow(reads[1])];
  const events: CandidateEvent[] = evs
    .map((e) => ({ candidateId: e.candidate_id, stage: e.stage, occurredAt: e.occurred_at }));
  const people: JourneyPerson[] = [];
  for (const c of cands) {
    if (c.archived_at || c.created_at < COHORT_SINCE || isTestJoiner([c.email], c.athlete_id, TEST_ACCOUNT_IDS)) continue;
    const row: CandidateRow = {
      id: c.id, name: c.name, goal: c.goal, source: c.source, athleteId: c.athlete_id, archivedAt: c.archived_at,
      archivedReason: c.archived_reason, createdAt: c.created_at, invitedAt: c.invited_at, acceptedAt: c.accepted_at,
    };
    const placed = placeCandidate(row, events, now.toISOString());
    const dones: Record<string, string> = {};
    for (const e of events) if (e.candidateId === c.id && (!dones[e.stage] || e.occurredAt < dones[e.stage])) dones[e.stage] = e.occurredAt;
    for (const [old, now] of Object.entries(LEGACY_STAGES)) if (dones[old] && !dones[now]) dones[now] = dones[old];
    people.push(placeAcademyCandidate(placed, c.created_at, dones, c.athlete_id,
      sentFor({ athleteId: c.athlete_id, candidateId: c.id, emails: c.email ? [c.email] : [] }), now));
  }
  people.sort(byUrgency);
  return { stages: laneStages(ACADEMY_LANE_STAGES, people), people };
}
type Ath = { id: string; name: string | null; email: string | null; status: string; group_id?: string | null; created_at: string; approved_at: string | null; first_seen_at: string | null; last_seen_at: string | null; garmin_authed_at: string | null; garmin_auth: boolean | null; strava_auth: boolean | null; onboarding_tour_seen_at: string | null; onboarding_completed_at: string | null; phone_app_opened_at?: string | null };

/**
 * The whole joining journey (both lanes) as GET /api/admin/onboarding-funnel answers it. Shared with
 * GET /api/admin/joiners/in-progress (joiners_in_progress), so the list and the funnel can never disagree on
 * who stands where. The caller gates; this only reads. Throws when a read that decides who is listed failed; when only what
 * was sent to them was not read, the answer carries `missing: ['sent']`.
 */
/** `marks`: only for a caller who may approve (lib/onboarding/request-mark). */
export async function loadOnboardingJourney(db: Db, now: Date = new Date(), marks = false) {

  // Every read below that depends on nothing goes out at once (R22 G2, "page > 5 s"): they
  // used to run one after another, eight sequential round trips before the screen could draw.
  // Only the push subscriptions wait, because they are read for the cohort these decide.
  const REQ_COLS = 'id, email, full_name, status, source, created_at, approved_at, athlete_id, group_id';
  const reqRead = (async () => {
    const read = (fields: string) => readAll<Req>((from, to) => db.from('signup_requests').select(fields).neq('source', 'club-backfill')
      .order('created_at').order('id').range(from, to));
    const all = await read(`${REQ_COLS}, notify_email`);
    return all.error ? read(REQ_COLS) : all;
  })();
  const evRead = readAll<{ athlete_id: string | null; signup_request_id: string | null; step: string; device: string | null; meta?: unknown; created_at: string }>(
    (from, to) => db.from('onboarding_events').select('athlete_id, signup_request_id, step, device, meta, created_at').gte('created_at', COHORT_SINCE).order('created_at').order('id').range(from, to),
  );
  const COLS = 'id, name, email, status, group_id, created_at, approved_at, first_seen_at, last_seen_at, garmin_authed_at, garmin_auth:has_garmin, strava_auth:has_strava, onboarding_tour_seen_at, onboarding_completed_at';
  const athRead = (async () => {
    // No filter: every member the club ever had, so this is the read that passes 1,000 rows first.
    const read = (fields: string) => readAll<Ath>((from, to) => db.from('athletes').select(fields).order('id').range(from, to));
    const all = await read(`${COLS}, phone_app_opened_at`);
    return isMissingColumn(all.error) ? read(COLS) : all;
  })();
  // What the club already sent each of them: mails (by id, or by address — the older
  // ones carry no id) and the joining pushes.
  const mailsRead = readAll<{ template: string; recipients: unknown; status: string; athlete_id: string | null; signup_request_id: string | null; candidate_id: string | null; created_at: string }>(
    (from, to) => db.from('email_log').select('template, recipients, status, athlete_id, signup_request_id, candidate_id, created_at')
      .in('template', MEMBER_TEMPLATES).gte('created_at', COHORT_SINCE).order('created_at').order('id').range(from, to),
  );
  // Paged like the mails above — the cohort's pushes pass 1,000 rows too.
  const pushesRead = (async () => {
    const pushes = (await readAll<{ kind: string; audience_id: string | null; status: string; created_at: string }>(
      (from, to) => db.from('scheduled_notifications').select('kind, audience_id, status, created_at')
        .eq('audience_type', 'athlete').in('kind', MEMBER_PUSH_KINDS).gte('created_at', COHORT_SINCE)
        .order('created_at').order('id').range(from, to),
    ));
    return pushes;
  })();
  const [reqRes, ev, athRes, mails, pushes, academy] = await Promise.all([reqRead, evRead, athRead, mailsRead, pushesRead, academyReads(db)]);
  // 'moved': staff moved them to the U21 track, which has no way into the app.
  const reqs = orThrow(reqRes).filter((r) => r.status !== 'moved');
  // The newest address each member left on the waiting screen. Not read = undefined, and then a Strava member has no mark.
  const leftRead = !reqRes.error && reqs.every((r) => r.notify_email !== undefined);
  const leftBy = new Map(reqs.flatMap((r) => (r.athlete_id && r.notify_email ? [[r.athlete_id, r.notify_email] as const] : [])));
  const events = ev.rows.filter(isShownStep);
  const athletes = orThrow(athRes);
  const byEmail = new Map(athletes.map((a) => [(a.email || '').toLowerCase(), a]));
  const byId = new Map(athletes.map((a) => [a.id, a]));

  // The cohort: every non-backfill request (resolved to its athlete), every athlete
  // created since the process existed, and anyone the new events know about.
  const cohort = new Map<string, { req: Req | null; ath: Ath | null }>();
  for (const r of reqs) {
    const a = (r.athlete_id && byId.get(r.athlete_id)) || byEmail.get(r.email.toLowerCase()) || null;
    // An existing member signing in through Strava also leaves a request row; they did not join now.
    if (a && a.created_at < COHORT_SINCE) continue;
    const key = a?.id ?? `req:${r.id}`;
    if (!cohort.has(key)) cohort.set(key, { req: r, ath: a });
  }
  for (const a of athletes) if (a.created_at >= COHORT_SINCE && !cohort.has(a.id)) cohort.set(a.id, { req: null, ath: a });
  for (const e of events) if (e.athlete_id && !cohort.has(e.athlete_id) && byId.get(e.athlete_id)) cohort.set(e.athlete_id, { req: null, ath: byId.get(e.athlete_id)! });

  const ids = [...cohort.values()].map((c) => c.ath?.id).filter((x): x is string => !!x);
  // By id, a hundred at a time: the whole cohort in one address was too long before it was too many rows.
  const [devices, phones] = await Promise.all([
    readIn<{ athlete_id: string; created_at: string; user_agent: string | null }>('joiners devices', ids, (chunk, from, to) =>
      db.from('push_subscriptions').select('athlete_id, created_at, user_agent').in('athlete_id', chunk).order('created_at').order('id').range(from, to), { orThrow: true })
      .catch((error: unknown) => orThrow<{ athlete_id: string; created_at: string; user_agent: string | null }>({ rows: [], error })),
    iphoneSignIns(ids),
  ]);
  const pushBy = new Map<string, Array<{ at: string; device: string | null }>>();
  for (const p of devices) {
    pushBy.set(p.athlete_id, [...(pushBy.get(p.athlete_id) ?? []), { at: p.created_at, device: deviceFromUa(p.user_agent) }]);
  }

  // The iPhone app counts too (S93); the earliest device first, as the timeline takes the first.
  for (const p of phones) {
    pushBy.set(p.athlete_id, [...(pushBy.get(p.athlete_id) ?? []), { at: p.created_at, device: 'iphone' }].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)));
  }

  const sentFor = (who: { athleteId?: string | null; requestId?: string | null; candidateId?: string | null; emails: string[] }): SentItem[] => {
    const addrs = who.emails.map((e) => e.toLowerCase().trim()).filter((e) => e && !isSyntheticAuthEmail(e));
    const out: SentItem[] = mails.rows
      .filter((r) => (who.athleteId && r.athlete_id === who.athleteId)
        || (who.requestId && r.signup_request_id === who.requestId)
        || (who.candidateId && r.candidate_id === who.candidateId)
        || (addrs.length > 0 && addrs.some((a) => JSON.stringify(r.recipients ?? '').toLowerCase().includes(a))))
      .map((r) => ({ kind: 'email' as const, key: r.template, at: r.created_at, ok: r.status === 'sent' }));
    if (who.athleteId) {
      for (const p of pushes.rows) if (p.audience_id === who.athleteId) out.push({ kind: 'push', key: p.kind, at: p.created_at, ok: p.status !== 'failed' });
    }
    return out;
  };

  const club: JourneyPerson[] = [];
  const members = [...cohort.values()].map(({ req, ath }) => {
    const evs: TimelineEvent[] = events
      .filter((e) => (ath && e.athlete_id === ath.id) || (req && e.signup_request_id === req.id))
      .map((e) => ({ step: e.step, at: e.created_at, device: e.device, source: 'event' as const }));
    const input: MemberInput = {
      athleteId: ath?.id ?? null,
      name: ath?.name || req?.full_name || (req?.email ?? '').split('@')[0],
      source: req?.source ?? (ath ? 'direct' : null),
      requestedAt: req?.created_at ?? ath?.created_at ?? null,
      requestStatus: req?.status ?? null,
      approvedAt: req?.approved_at ?? ath?.approved_at ?? null,
      firstSeenAt: ath?.first_seen_at ?? null,
      lastSeenAt: ath?.last_seen_at ?? null,
      garminAt: ath?.garmin_authed_at ?? null,
      hasGarmin: !!ath?.garmin_auth,
      hasStrava: !!ath?.strava_auth,
      tourSeenAt: ath?.onboarding_tour_seen_at ?? null,
      setupDoneAt: ath?.onboarding_completed_at ?? null,
      phoneOpenedAt: ath?.phone_app_opened_at ?? null,
      push: ath ? pushBy.get(ath.id) ?? [] : [],
      events: evs,
    };
    const member = buildMember(input, now);
    // Turned down, removed from the club, or a test account: not somebody on the way in, so on
    // neither lane (and nobody the joiners list can remind).
    if (req?.status !== 'rejected' && ath?.status !== 'removed' && !isTestJoiner([ath?.email, req?.email], ath?.id, TEST_ACCOUNT_IDS)) {
      const person = placeClubMember({
        member,
        requestId: req?.id ?? null,
        requestStatus: req?.status ?? null,
        strava: isSyntheticAuthEmail(ath?.email) || req?.source === 'strava-login',
        notifyEmail: req?.notify_email ?? null,
        groupId: ath?.group_id ?? req?.group_id ?? null,
        sent: sentFor({ athleteId: ath?.id, requestId: req?.id, emails: [ath?.email, req?.email, req?.notify_email].filter((x): x is string => !!x) }),
      }, now);
      // Of what the approval decides on: the member's row when there is one, else the request.
      const mark = !marks || person.at !== 'approved' ? null
        : ath ? requestMark({ id: ath.id, email: ath.email, full_name: ath.name, notify_email: leftRead ? leftBy.get(ath.id) ?? null : undefined })
          : req?.status === 'pending' ? requestMark(req) : null;
      club.push({ ...person, ...(mark ? { requestMark: mark } : {}) });
    }
    return member;
  }).sort((a, b) => (b.requestedAt ?? '').localeCompare(a.requestedAt ?? ''));
  club.sort(byUrgency);

  return {
    summary: summarise(members),
    members,
    journey: {
      club: { stages: laneStages(CLUB_STAGES, club), people: club },
      academy: await academyLane(academy, sentFor, now),
    },
    eventsRecording: !ev.error,
    ...([mails, pushes].some((r) => r.error && !isSchemaMissing(r.error)) && { missing: ['sent'] }),
    at: now.toISOString(),
  };
}
