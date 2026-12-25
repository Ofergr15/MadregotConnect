import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { inquiryFor, isYouthInquiry, mayReadInquiries, youthKeys } from '@/lib/admin/inquiries-access';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { describeSwallowed } from '@/lib/errors/swallowed';
import { youthAthleteIds } from '@/lib/youth/world';
import { readMaintenance } from '@/lib/maintenance';
import { isBlockedByMaintenance } from '@/lib/admin/entry-queue';
import {
  buildLeads, filterLeads, leadTimeline,
  type AthleteFacts, type CandidateLeadInput, type EmailLogRow, type OnboardingEventRow,
  type SignupLeadInput, type TouchRow, type U21LeadInput,
} from '@/lib/admin/leads';
import type { CandidateEvent } from '@/lib/academy/funnel';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/admin/leads?stage=&track=&from=&to= — who is at which signup stage,
// across the club form, the academy intake and U21, one row per person
// (lib/admin/leads.ts), each with its timeline: the mails sent, the onboarding
// events and the staff's own touches.
//
// Only for a person on the personal list `inquiries_access`; what they get inside
// follows their role (lib/admin/inquiries-access.ts). Not on it = 403, view-as
// included. Recipients are never copied into the timeline.
// Never persisted on the device: see NEVER_PERSIST in lib/swr-persist.ts.
//
// Tolerant of unapplied migrations: a missing table reads as empty, a missing
// column (207 `channel`, 208 `decision_note`, 131 `full_name`/`phone`) falls back.
// Any other failed read refuses the whole answer (503): a part that was not read
// must not look like nobody, and may be the part that says who is under 21.
// ═════════════════════════════════════════════════════════════════════════════

type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;

/** Another half of the truth would look like the whole of it: an under-21 person not told apart, or "no inquiries". */
class NotRead extends Error {}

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

export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    const access = await mayReadInquiries(db, caller);
    if (access.level === 'none') return NextResponse.json({ error: 'forbidden', code: 'not_on_list' }, { status: 403 });

    const { searchParams } = new URL(request.url);
    const query = {
      stage: searchParams.get('stage'),
      track: searchParams.get('track'),
      from: searchParams.get('from'),
      to: searchParams.get('to'),
    };
    if (query.track && !['club', 'academy', 'u21'].includes(query.track)) {
      return NextResponse.json({ error: 'track must be club, academy or u21' }, { status: 400 });
    }

    const names = access.view === 'names';
    const REQ = 'id, email, status, source, created_at, athlete_id';
    const [maintenance, reqRows, athRows, subs, candRows, candEvRows, u21Rows, youth, emailRows, eventRows, touchRows] = await Promise.all([
      readMaintenance(),
      readAll(db, 'signup_requests',
        `${REQ}, full_name, phone, channel, decision_note, decided_by_id`,
        `${REQ}, full_name, phone, decision_note, decided_by_id`,
        `${REQ}, full_name, phone`,
        REQ),
      readAll(db, 'athletes',
        'id, name, email, phone, approved, last_seen_at, garmin_auth:has_garmin, strava_auth:has_strava',
        'id, name, email, phone, garmin_auth:has_garmin, strava_auth:has_strava'),
      readAll(db, 'push_subscriptions', 'athlete_id'),
      readAll(db, 'academy_candidates',
        'id, name, email, phone, goal, source, athlete_id, archived_at, archived_reason, created_at, invited_at, accepted_at',
        'id, name, email, phone, goal, source, athlete_id, archived_at, archived_reason, created_at'),
      readAll(db, 'academy_candidate_events', 'candidate_id, stage, occurred_at'),
      readAll(db, 'u21_registrations', 'id, track, first_name, last_name, email, phone, status, red_flag, created_at'),
      access.youth ? null : youthAthleteIds(db as never),
      // The timeline is not in the names-only answer, so nothing of it is read for it.
      names ? [] : readAll(db, 'email_log', 'template, subject, status, recipients, athlete_id, signup_request_id, candidate_id, created_at'),
      names ? [] : readAll(db, 'onboarding_events', 'athlete_id, signup_request_id, step, created_at'),
      names ? [] : readAll(db, 'lead_touches', 'lead_ref, kind, by_id, at, note'),
    ]);
    if (youth?.failed) throw new NotRead('who is under 21');

    const pushed = new Set(subs.map((r) => r.athlete_id as string));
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
    const candidates: CandidateLeadInput[] = candRows.map((c) => ({
      id: c.id as string, name: String(c.name ?? '—'), email: s(c.email), phone: s(c.phone), goal: s(c.goal),
      source: s(c.source), athleteId: s(c.athlete_id), archivedAt: s(c.archived_at), archivedReason: s(c.archived_reason),
      createdAt: String(c.created_at), invitedAt: s(c.invited_at), acceptedAt: s(c.accepted_at),
    }));
    const candidateEvents: CandidateEvent[] = candEvRows.map((e) => ({
      candidateId: e.candidate_id as string, stage: String(e.stage), occurredAt: String(e.occurred_at),
    }));
    const u21: U21LeadInput[] = u21Rows.map((u) => ({
      id: u.id as string, track: String(u.track), firstName: String(u.first_name ?? ''), lastName: String(u.last_name ?? ''),
      email: String(u.email ?? ''), phone: String(u.phone ?? ''), status: String(u.status), redFlag: u.red_flag === true,
      createdAt: String(u.created_at),
    }));

    const now = new Date().toISOString();
    const young = youthKeys(youth?.ids ?? new Set(), athletes);
    const leads = buildLeads({ signups, athletes, candidates, candidateEvents, u21, now, nameFromMail: access.view === 'full' })
      .filter((l) => access.youth || !isYouthInquiry(l, young));
    const rows = {
      emails: emailRows as unknown as EmailLogRow[],
      events: eventRows as unknown as OnboardingEventRow[],
      touches: touchRows as unknown as TouchRow[],
    };

    const out = filterLeads(leads, query).map((lead) => {
      const timeline = leadTimeline(lead, rows);
      const lastEmail = timeline.find((t) => t.kind === 'email')?.at ?? null;
      return inquiryFor({ ...lead, lastEmail, timeline }, access);
    });

    return NextResponse.json({ leads: out, canApprove: access.level === 'act', at: now }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    console.error('Failed to build the leads list:', err);
    return NextResponse.json({ error: 'Failed to build the leads list' }, { status: err instanceof NotRead ? 503 : 500 });
  }
}
