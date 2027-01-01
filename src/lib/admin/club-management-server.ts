import type { createServerClient } from '@/lib/supabase/server';
import { pushReach } from '@/lib/push';
import type { SessionUser } from '@/lib/auth-session';
import { EXISTING_SOURCE, type CandidateEvent } from '@/lib/academy/funnel';
import { TEST_ACCOUNT_IDS } from '@/lib/auth/test-accounts';
import { isClubAdmin } from '@/lib/club-numbers/access';
import { describeSwallowed, noteSwallowed } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { readMaintenance } from '@/lib/maintenance';
import { isTestJoiner } from '@/lib/onboarding/journey';
import { COHORT_SINCE } from '@/lib/onboarding/journey-load';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { israelDateAnchor, israelToday } from '@/lib/utils';
import { youthAthleteIds } from '@/lib/youth/world';
import { isUnder21, registrant, type Extras, type Registrant } from './club-management';
import { isBlockedByMaintenance } from './entry-queue';
import { isYouthInquiry, mayReadInquiries, youthKeys, type InquiriesCaller } from './inquiries-access';
import { buildLeads, type AthleteFacts, type CandidateLeadInput, type Lead, type SignupLeadInput, type U21LeadInput } from './leads';

type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;

export const CLUB_MANAGEMENT_FEATURE = 'native_mgmt_club_management' as const;

export const PARTS = ['chart', 'waiting', 'funnel', 'cuts'] as const;
export type Part = (typeof PARTS)[number];

/**
 * Who sees what: nobody more than today. The screen is an admin's, as all of 'ניהול מועדון'. Inside it each number keeps the door
 * of the screen it stands on now:
 *   chart, waiting, cuts   the people of 'פניות' and the answers they wrote: only for whoever is on that personal list
 *   funnel                 GET /api/admin/onboarding-funnel: only for whoever approves people
 */
export async function clubManagementParts(db: Db, caller: InquiriesCaller): Promise<'forbidden' | 'off' | Set<Part>> {
  if (!isClubAdmin(caller)) return 'forbidden';
  if (!(await isFeatureEnabled(CLUB_MANAGEMENT_FEATURE, caller.athleteId, db))) return 'off';
  const open = new Set<Part>();
  if ((await mayReadInquiries(db, caller)).level !== 'none') { open.add('chart'); open.add('waiting'); open.add('cuts'); }
  if (decidesOnRequests(caller)) open.add('funnel');
  return open;
}

/** GET /api/admin/onboarding-funnel's own rule. */
const decidesOnRequests = (c: Pick<SessionUser, 'isSuperUser' | 'canApprove'>) => c.isSuperUser || c.canApprove;

/** A part of the truth would look like the whole of it, or would count somebody under 21. */
export class NotRead extends Error {}

/** Every row, in pages. The next column list only when a column is not there yet; a missing table is empty; any other failure throws. */
async function readAll(db: Db, table: string, ...columnSets: string[]): Promise<Row[]> {
  for (const cols of columnSets) {
    try {
      return await fetchAllRows<Row>((from, to) =>
        db.from(table).select(cols).order('id').range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: unknown }>);
    } catch (error) {
      if (isMissingTable(error)) return [];
      if (!isMissingColumn(error)) throw new NotRead(`${table}: ${describeSwallowed(error)}`);
    }
  }
  throw new NotRead(`${table}: a column is missing`);
}

const s = (v: unknown) => (typeof v === 'string' && v ? v : null);

/** A card that was opened for somebody who trained here already, or came from a file: nobody registered. */
const NOT_A_FORM = new Set([EXISTING_SOURCE, 'import']);

export interface ClubPeople {
  today: string;
  registrants: Registrant[];
  /** The people of 'פניות' without anybody under 21, each at their stage. null = the stages were not read, or not asked for. */
  leads: Lead[] | null;
}

export async function loadClubPeople(db: Db, want: { stages: boolean }, now = new Date()): Promise<ClubPeople> {
  const ATH = 'id, name, email, approved, last_seen_at, created_at, garmin_auth:has_garmin, strava_auth:has_strava';
  const CARD = 'id, name, email, goal, source, athlete_id, archived_at, archived_reason, created_at';
  const REQ = 'id, email, status, source, created_at, athlete_id';
  const stages = want.stages
    ? Promise.all([
      readMaintenance(),
      readAll(db, 'academy_candidate_events', 'candidate_id, stage, occurred_at'),
    ]).catch((err: unknown) => { noteSwallowed('club-management.stages', err); return null; })
    : null;
  const [requests, accounts, cards, u21Rows, youth, stagesRead] = await Promise.all([
    readAll(db, 'signup_requests', `${REQ}, full_name, intake`, `${REQ}, full_name`, REQ),
    readAll(db, 'athletes', `${ATH}, birth_date, academy_track`, `${ATH}, birth_date`, ATH),
    readAll(db, 'academy_candidates', `${CARD}, invited_at, accepted_at, intake`, `${CARD}, invited_at, accepted_at`, CARD),
    readAll(db, 'u21_registrations', 'id, track, first_name, last_name, email, status, created_at'),
    youthAthleteIds(db as never),
    stages,
  ]);
  if (youth.failed) throw new NotRead('who is under 21');

  // A browser or the iPhone app (S93), also for somebody who is not active yet. Not read = the stages were not read.
  const pushed = stagesRead ? await pushReach(accounts.map((a) => a.id as string), { anyStatus: true }) : null;
  const staged = pushed ? stagesRead : null;
  const [maintenance, eventRows] = staged ?? [null, [] as Row[]];
  const athletes: AthleteFacts[] = accounts.map((a) => ({
    id: a.id as string, email: s(a.email), name: s(a.name), phone: null,
    approved: a.approved === undefined ? true : a.approved !== false,
    blocked: !!maintenance && isBlockedByMaintenance({ id: a.id as string, email: s(a.email) }, maintenance),
    lastSeenAt: s(a.last_seen_at), hasWatch: !!a.garmin_auth || !!a.strava_auth, hasPush: !!pushed?.has(a.id as string),
  }));
  const signups: SignupLeadInput[] = requests.filter((r) => r.source !== 'club-backfill' && r.status !== 'moved').map((r) => ({
    id: r.id as string, email: s(r.email), fullName: s(r.full_name), phone: null, status: String(r.status ?? 'pending'),
    source: s(r.source), channel: null, createdAt: String(r.created_at), athleteId: s(r.athlete_id), decisionNote: null, decidedById: null,
  }));
  const candidates: CandidateLeadInput[] = cards.map((c) => ({
    id: c.id as string, name: String(c.name ?? '—'), email: s(c.email), phone: null, goal: s(c.goal), source: s(c.source),
    athleteId: s(c.athlete_id), archivedAt: s(c.archived_at), archivedReason: s(c.archived_reason), createdAt: String(c.created_at),
    invitedAt: s(c.invited_at), acceptedAt: s(c.accepted_at),
  }));
  const candidateEvents: CandidateEvent[] = eventRows.map((e) => ({ candidateId: e.candidate_id as string, stage: String(e.stage), occurredAt: String(e.occurred_at) }));
  const u21: U21LeadInput[] = u21Rows.map((u) => ({
    id: u.id as string, track: String(u.track), firstName: String(u.first_name ?? ''), lastName: String(u.last_name ?? ''),
    email: String(u.email ?? ''), phone: '', status: String(u.status), redFlag: false, createdAt: String(u.created_at),
  }));

  const extras: Extras = {
    athletes: new Map(accounts.map((a, i) => [a.id as string, { approved: athletes[i].approved, lastSeenAt: athletes[i].lastSeenAt, hasWatch: athletes[i].hasWatch, birthDate: a.birth_date, track: a.academy_track }])),
    candidates: new Map(cards.map((c) => [c.id as string, { intake: c.intake, accepted: !!s(c.accepted_at) }])),
    signups: new Map(requests.map((r) => [r.id as string, { intake: r.intake, status: String(r.status ?? 'pending') }])),
  };
  const day = israelDateAnchor(now);
  const nowISO = now.toISOString();
  const young = youthKeys(youth.ids, athletes);

  // Who is under 21 is asked of the whole person, every door together, and only then are the doors that count picked.
  const everybody = buildLeads({ signups, athletes, candidates, candidateEvents, u21, now: nowISO, nameFromMail: false });
  const minors = new Set(everybody.filter((l) => isYouthInquiry(l, young) || isUnder21(l, extras, day)).flatMap((l) => l.refs));
  const grown = (l: Lead) => !l.refs.some((r) => minors.has(r));

  // As the joining funnel counts them: not a member who only signed in again, and not a test account.
  const born = new Map(accounts.map((a) => [a.id as string, String(a.created_at ?? '')]));
  const byMail = new Map(athletes.flatMap((a) => (a.email ? [[a.email.toLowerCase().trim(), a.id] as const] : [])));
  const wasHere = (r: SignupLeadInput) => {
    const at = born.get(r.athleteId ?? byMail.get((r.email ?? '').toLowerCase().trim()) ?? '');
    return !!at && at < COHORT_SINCE;
  };
  const cohort = buildLeads({
    signups: signups.filter((r) => r.status !== 'member' && !wasHere(r) && !isTestJoiner([r.email], r.athleteId, TEST_ACCOUNT_IDS)),
    candidates: candidates.filter((c) => !NOT_A_FORM.has(c.source ?? '') && !isTestJoiner([c.email], c.athleteId, TEST_ACCOUNT_IDS)),
    athletes, candidateEvents, u21: [], now: nowISO, nameFromMail: false,
  });
  return {
    today: israelToday(now),
    registrants: cohort.filter(grown).map((l) => registrant(l, extras, day)),
    leads: staged ? everybody.filter(grown) : null,
  };
}
