// The reads of 'פניות': one list, for the screen and for the one tap that asks for a number. Server-only.
//
// Tolerant of unapplied migrations: a missing table reads as empty, a missing column (207 `channel`, 208 `decision_note`,
// 131 `full_name`/`phone`) falls back. Any other failed read refuses the whole answer: a part that was not read must not
// look like nobody, and may be the part that says who is under 21.

import type { createServerClient } from '@/lib/supabase/server';
import { pushReach } from '@/lib/push';
import { inquiryFor, isYouthInquiry, youthKeys, type InquiriesAccess } from '@/lib/admin/inquiries-access';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { describeSwallowed } from '@/lib/errors/swallowed';
import { youthAthleteIds } from '@/lib/youth/world';
import { readMaintenance } from '@/lib/maintenance';
import { requestMark } from '@/lib/onboarding/request-mark';
import { isBlockedByMaintenance } from '@/lib/admin/entry-queue';
import {
  buildLeads, norm,
  type AthleteFacts, type CandidateLeadInput, type EmailLogRow, type Lead, type LeadSource, type OnboardingEventRow,
  type SignupLeadInput, type TouchRow, type U21ContactLeadInput, type U21LeadInput,
} from '@/lib/admin/leads';
import type { CandidateEvent } from '@/lib/academy/funnel';

type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;

/** Another half of the truth would look like the whole of it: an under-21 person not told apart, or "no inquiries". */
export class NotRead extends Error {}

/**
 * EVERY row, in pages. The next column list only when a column of this one is not there yet; a missing table is empty.
 * Anything else that fails throws, so the whole answer is a 503.
 */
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

export interface InquiryRows {
  leads: Lead[];
  /** What the timelines are made of; empty for whoever gets no timeline. */
  rows: { emails: EmailLogRow[]; events: OnboardingEventRow[]; touches: TouchRow[] };
  /** The athlete rows that were let in. */
  approved: Set<string>;
  /** An academy card: when the last thing happened on it, which is when this wait began. */
  lastStep: Map<string, string>;
  /** Rows of somebody under 21, by any mark: filled only with `partial` for a caller who sees them and gets no number. */
  under21: Set<string>;
  /** The mark of each waiting request, by its id: only for whoever approves (lib/onboarding/request-mark). */
  marks: Map<string, string>;
  /** The doors that were not read. Only with `partial`. */
  notRead: LeadSource[];
  /** What a sign-up is compared with (./signup-twins.ts). Server only. */
  compare: { members: AthleteFacts[]; left: Map<string, string> };
}

/**
 * Everybody on the way in that THIS caller may see. Throws `NotRead` on a failed read.
 *
 * `partial`: the club's or the academy's form that was not read is named instead. Only for whoever is shown the under-21
 * rows anyway: with a form missing, somebody under 21 may not be told apart, so anybody else gets nothing at all.
 */
export async function readInquiries(db: Db, access: InquiriesAccess, now: string, opts: { timeline: boolean; partial?: boolean }): Promise<InquiryRows> {
  const names = access.view === 'names' || !opts.timeline;
  const notRead: LeadSource[] = [];
  const mayMiss = async (source: LeadSource, read: Promise<Row[]>): Promise<Row[]> => {
    if (!opts.partial || !access.youth) return read;
    try { return await read; } catch (err) {
      if (!(err instanceof NotRead)) throw err;
      console.error('inquiries: a part was not read:', err.message);
      if (!notRead.includes(source)) notRead.push(source);
      return [];
    }
  };
  const REQ = 'id, email, status, source, created_at, athlete_id';
  const [maintenance, reqRows, athRows, candRows, candEvRows, u21Rows, u21ContactRows, youth, emailRows, eventRows, touchRows] = await Promise.all([
    readMaintenance(),
    mayMiss('signup', readAll(db, 'signup_requests',
      `${REQ}, full_name, phone, channel, decision_note, decided_by_id, notify_email`,
      `${REQ}, full_name, phone, channel, decision_note, decided_by_id`,
      `${REQ}, full_name, phone, decision_note, decided_by_id`,
      `${REQ}, full_name, phone`,
      REQ)),
    readAll(db, 'athletes',
      'id, name, email, phone, approved, last_seen_at, garmin_auth:has_garmin, strava_auth:has_strava',
      'id, name, email, phone, garmin_auth:has_garmin, strava_auth:has_strava'),
    mayMiss('academy', readAll(db, 'academy_candidates',
      'id, name, email, phone, goal, source, athlete_id, archived_at, archived_reason, created_at, invited_at, accepted_at',
      'id, name, email, phone, goal, source, athlete_id, archived_at, archived_reason, created_at')),
    mayMiss('academy', readAll(db, 'academy_candidate_events', 'candidate_id, stage, occurred_at')),
    readAll(db, 'u21_registrations', 'id, track, first_name, last_name, email, phone, status, red_flag, created_at'),
    readAll(db, 'u21_contact_requests', 'id, full_name, phone, status, status_at, created_at, moved_from', 'id, full_name, phone, status, status_at, created_at'),
    access.youth && !(opts.partial && access.view !== 'full') ? null : youthAthleteIds(db as never),
    // The timeline is not in the names-only answer, so nothing of it is read for it.
    names ? [] : readAll(db, 'email_log', 'template, subject, status, recipients, athlete_id, signup_request_id, candidate_id, created_at'),
    names ? [] : readAll(db, 'onboarding_events', 'athlete_id, signup_request_id, step, meta, created_at'),
    names ? [] : readAll(db, 'lead_touches', 'lead_ref, kind, by_id, at, note'),
  ]);
  if (youth?.failed) throw new NotRead('who is under 21');

  // A browser or the iPhone app (S93), also for somebody who is not active yet.
  const pushed = await pushReach(athRows.map((a) => a.id as string), { anyStatus: true });
  if (!pushed) throw new NotRead('push devices');
  const athletes: AthleteFacts[] = athRows.map((a) => ({
    id: a.id as string,
    email: s(a.email),
    name: s(a.name),
    phone: s(a.phone),
    // Same default as the entry queue: a missing column means the club predates the gate.
    approved: a.approved === undefined ? true : a.approved !== false,
    blocked: isBlockedByMaintenance({ id: a.id as string, email: s(a.email) }, maintenance),
    lastSeenAt: s(a.last_seen_at),
    hasWatch: !!a.garmin_auth || !!a.strava_auth,
    hasPush: pushed.has(a.id as string),
  }));
  const signups: SignupLeadInput[] = reqRows
    // The 2026-09-06 backfill put the existing club into this table; they are not leads.
    .filter((r) => r.source !== 'club-backfill')
    .map((r) => ({
      id: r.id as string, email: s(r.email), fullName: s(r.full_name), phone: s(r.phone),
      status: String(r.status ?? 'pending'), source: s(r.source), channel: s(r.channel),
      createdAt: String(r.created_at), athleteId: s(r.athlete_id),
      decisionNote: s(r.decision_note), decidedById: s(r.decided_by_id),
    }));
  const marks = new Map<string, string>();
  if (access.level === 'act') {
    for (const r of reqRows) {
      // The name was not read (the last fallback): a mark without it would never fit.
      const mark = r.status === 'pending' && 'full_name' in r ? requestMark(r as { id: string }) : null;
      if (mark) marks.set(r.id as string, mark);
    }
  }
  // The steps unread: where each of them stands is not known, so none of them is shown.
  const candidates: CandidateLeadInput[] = (notRead.includes('academy') ? [] : candRows).map((c) => ({
    id: c.id as string, name: String(c.name ?? '—'), email: s(c.email), phone: s(c.phone), goal: s(c.goal),
    source: s(c.source), athleteId: s(c.athlete_id), archivedAt: s(c.archived_at), archivedReason: s(c.archived_reason),
    createdAt: String(c.created_at), invitedAt: s(c.invited_at), acceptedAt: s(c.accepted_at),
  }));
  const candidateEvents: CandidateEvent[] = candEvRows.map((e) => ({
    candidateId: e.candidate_id as string, stage: String(e.stage), occurredAt: String(e.occurred_at),
  }));
  const lastStep = new Map<string, string>();
  for (const e of candidateEvents) if (e.occurredAt > (lastStep.get(e.candidateId) ?? '')) lastStep.set(e.candidateId, e.occurredAt);
  const u21: U21LeadInput[] = u21Rows.map((u) => ({
    id: u.id as string, track: String(u.track), firstName: String(u.first_name ?? ''), lastName: String(u.last_name ?? ''),
    email: String(u.email ?? ''), phone: String(u.phone ?? ''), status: String(u.status), redFlag: u.red_flag === true,
    createdAt: String(u.created_at),
  }));

  // The address is not copied to the U21 row: it stays on the form they were moved from.
  const mailOf = new Map<string, string | null>([
    ...reqRows.map((r) => [`signup:${r.id}`, s(r.email)] as const), ...candRows.map((c) => [`academy:${c.id}`, s(c.email)] as const),
  ]);
  const u21Contacts: U21ContactLeadInput[] = u21ContactRows.map((u) => ({
    id: u.id as string, name: String(u.full_name ?? '—'), phone: s(u.phone), status: String(u.status), statusAt: s(u.status_at),
    movedFrom: s(u.moved_from), email: mailOf.get(s(u.moved_from) ?? '') ?? null, createdAt: String(u.created_at),
  }));

  const young = youthKeys(youth?.ids ?? new Set(), athletes);
  const leads = buildLeads({ signups, athletes, candidates, candidateEvents, u21, u21Contacts, now, nameFromMail: access.view === 'full' })
    .filter((l) => access.youth || !isYouthInquiry(l, young));
  const rows = {
    emails: emailRows as unknown as EmailLogRow[],
    events: eventRows as unknown as OnboardingEventRow[],
    touches: touchRows as unknown as TouchRow[],
  };
  return { leads, rows, approved: new Set(athletes.filter((a) => a.approved).map((a) => a.id)), lastStep, marks, notRead,
    compare: {
      members: athletes.filter((a) => a.approved),
      left: new Map(reqRows.flatMap((r) => { const left = norm(s(r.notify_email)); return left ? [[`signup:${r.id}`, left] as const] : []; })),
    },
    under21: new Set(leads.filter((l) => access.youth && isYouthInquiry(l, young)).map((l) => l.ref)) };
}

/**
 * The one person behind a ref, for a number or a call that was made: only somebody the caller's own list shows, so the
 * list's rules are the rules here. Somebody under 21: only for whoever is given their number. null = not theirs.
 */
export async function findInquiry(db: Db, access: InquiriesAccess, ref: string): Promise<Lead | null> {
  const seen = { ...access, youth: access.youth && access.view === 'full' };
  const { leads } = await readInquiries(db, seen, new Date().toISOString(), { timeline: false });
  return leads.find((l) => inquiryFor({ ...l, timeline: [] }, seen).ref === ref) ?? null;
}
