import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isMissingColumn, isMissingTable, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { notifyAthlete, type NotifyAthleteOptions } from '@/lib/push';
import { watchMessageHeld } from '@/lib/notifications/send-approval';
import { clearMark } from '@/lib/watch/monitor-only';
import {
  academyCoachAssignedCopy, academyJoinedCopy, academyMovedInCopy, academyTraineeLeftCopy, academyTraineeRemovedCopy,
  academyTraineesAssignedCopy, type PushCopy,
} from '@/lib/notifications/copy';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { addPairCoaches, removePairCoach } from './add-coaches-server';
import { israelToday } from '@/lib/utils';
import { errorCode } from '@/lib/errors/swallowed';
import { canTakeTrainees } from './coaches';
import { LEFT_REASON, applyAcademyMembership, coachesBeforeLeaving, leaveThread, reasonOnly } from './membership-server';
import { isInjuredBand, keptOutOf, ONLINE_NOT_INJURED } from './injured-band';
import { pairLookupError, setPairCoaches, writeCoachPair } from './pairing-server';
import { followPack } from './pack-coach';
import { traineeCoachMessage } from './coach-change-notify';
import { coachIdsByTrainee, coachIdsForWrite, coachesOf, hasTraineeCoachesTable, joinHebrewList, traineeIdsOfCoach } from './trainee-coaches';
import { bandSetMessage, notifyBandSet, notifyRemoved, removedMessage } from './loop-notify';
import { holdBulk } from './bulk-ask';
import {
  applicationDeletable, deriveLeft,
  type AcademyPeopleResponse, type AddableMember, type ApplicantRow, type BulkRequest, type DeleteRefusal,
  type HistoryRow, type PendingApplicant,
} from './manage';

/**
 * The Israel calendar day of a stored timestamp ('' for none). The undo compared the UTC date
 * prefix with Israel's today, so between 00:00 and 02:00 (03:00 in summer) a card moved that
 * night failed to return to the funnel (QA 11-19, Instinct).
 */
function israelDayOf(ts: string | null | undefined): string {
  if (!ts) return '';
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? '' : israelToday(d);
}

export type { AcademyPeopleResponse, AddableMember, PendingApplicant } from './manage';

// The server half of the manager's people tab (lib/academy/manage.ts is the pure
// half). Every caller of this module has already passed requireAcademyManager.

type Db = ReturnType<typeof createServerClient>;

// ── GET: who left, who is waiting, who could be added ───────────────────────

const PEOPLE_COLS = 'id, name, avatar_url, role, extra_roles, status, approved, approved_at, is_academy, onboarding_status, academy_coach_id, academy_joined_on, garmin_auth:has_garmin, strava_auth:has_strava, created_at, groups!group_id(name)';
const PEOPLE_COLS_MIN = 'id, name, role, status, approved, is_academy, onboarding_status, academy_coach_id, academy_joined_on, garmin_auth:has_garmin, strava_auth:has_strava, created_at';

async function readPeopleRows(supabase: Db): Promise<any[]> {
  const full = await supabase.from('athletes').select(PEOPLE_COLS).eq('coach_id', COACH_ID);
  if (!full.error) return full.data || [];
  const min = await supabase.from('athletes').select(PEOPLE_COLS_MIN).eq('coach_id', COACH_ID);
  if (min.error) throw min.error;
  return min.data || [];
}

/** Rows, or none while the table is not there. A read that failed throws: the page would say that nobody left or waits. */
function rowsRead<T>(res: { data: unknown; error: unknown }): T[] {
  if (res.error && !isSchemaMissing(res.error)) throw res.error;
  return res.error ? [] : ((res.data || []) as T[]);
}

async function readHistory(supabase: Db): Promise<HistoryRow[]> {
  return rowsRead<HistoryRow>(await supabase
    .from('academy_coach_history')
    .select('athlete_id, coach_id, started_on, ended_on'));
}

/** Live cards: not archived and not yet accepted. Before 126 there is no `accepted_at`. */
async function readLiveCards(supabase: Db): Promise<Array<{ id: string; name: string; athlete_id: string | null; created_at: string }>> {
  let res: any = await supabase
    .from('academy_candidates')
    .select('id, name, athlete_id, created_at, archived_at, accepted_at');
  if (res.error && isMissingColumn(res.error)) {
    res = await supabase.from('academy_candidates').select('id, name, athlete_id, created_at, archived_at');
  }
  return rowsRead<{ id: string; name: string; athlete_id: string | null; created_at: string; archived_at?: string | null; accepted_at?: string | null }>(res)
    .filter((c) => !c.archived_at && !c.accepted_at);
}

async function readFormEvents(supabase: Db, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const events = rowsRead<{ candidate_id: string; occurred_at: string }>(await supabase
    .from('academy_candidate_events')
    .select('candidate_id, occurred_at')
    .eq('stage', 'form')
    .in('candidate_id', ids));
  for (const e of events) out.set(String(e.candidate_id), e.occurred_at);
  return out;
}

/**
 * Applicants whose card was archived ("דחייה והעברה לארכיון"): their account still waits for an
 * approval, but nobody is about to give one, so they are on no waiting list. A card taken out of the
 * archive, by staff or by a new form, puts them back. An unreadable table hides nobody.
 */
export async function archivedApplicants(supabase: Db): Promise<Set<string>> {
  // Every page: a card left on the next one could be the live card of somebody whose older card is archived.
  const all = await fetchAllRows<{ athlete_id: string | null; archived_at: string | null }>((a, b) => supabase
    .from('academy_candidates').select('athlete_id, archived_at').order('id').range(a, b)).catch(() => []);
  const cards = all.filter((c) => c.athlete_id);
  const live = new Set(cards.filter((c) => !c.archived_at).map((c) => String(c.athlete_id)));
  return new Set(cards.map((c) => String(c.athlete_id)).filter((id) => !live.has(id)));
}

export async function loadAcademyPeople(): Promise<AcademyPeopleResponse> {
  const supabase = createServerClient();
  const [rows, history, cards, archived] = await Promise.all([
    readPeopleRows(supabase), readHistory(supabase), readLiveCards(supabase), archivedApplicants(supabase),
  ]);
  const names = new Map<string, string>(rows.map((r: any) => [r.id, r.name]));
  const byId = new Map<string, any>(rows.map((r: any) => [r.id, r]));
  // Everyone who coaches somebody — every coach of a shared trainee included.
  const coachMap = await coachIdsByTrainee(supabase, undefined, rows.filter((r: any) => r.is_academy), { orThrow: true });
  const coaching = new Set([...coachMap.values()].flat());

  const left = deriveLeft(rows, history, names, israelToday());

  // Waiting: the form's own accounts (in the academy, never approved), and the
  // club members whose card says they filled the form but nobody let in yet.
  const formAt = await readFormEvents(supabase, cards.map((c) => c.id));
  const cardByAthlete = new Map(cards.filter((c) => c.athlete_id).map((c) => [String(c.athlete_id), c]));
  const pending: PendingApplicant[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (!r.is_academy || r.approved !== false || r.status === 'removed' || archived.has(r.id)) continue;
    const card = cardByAthlete.get(r.id) ?? null;
    seen.add(r.id);
    pending.push({
      key: r.id,
      athleteId: r.id,
      candidateId: card?.id ?? null,
      name: r.name,
      appliedAt: (card && formAt.get(card.id)) || r.created_at || null,
      clubMember: false,
      deletable: applicationDeletable(r as ApplicantRow, { dataRows: 0, coachesSomeone: coaching.has(r.id) }).ok,
    });
  }
  for (const c of cards) {
    if (!formAt.has(c.id)) continue;
    const a = c.athlete_id ? byId.get(String(c.athlete_id)) : null;
    if (!a || seen.has(a.id) || a.is_academy || a.approved === false) continue;
    pending.push({
      key: a.id, athleteId: a.id, candidateId: c.id, name: a.name || c.name,
      appliedAt: formAt.get(c.id) || c.created_at, clubMember: true, deletable: false,
    });
  }
  pending.sort((a, b) => (b.appliedAt || '').localeCompare(a.appliedAt || ''));

  // What moving each one in will do besides adding them (the move-in sheet's notes).
  const cardOf = new Set(cards.map((c) => c.athlete_id).filter(Boolean) as string[]);
  const hadHistory = new Set(history.map((h) => h.athlete_id));
  const addable: AddableMember[] = rows
    .filter((r: any) => !r.is_academy && r.approved !== false && !['removed', 'invited', 'disconnected'].includes(r.status))
    .map((r: any) => ({
      athleteId: r.id,
      name: r.name,
      avatarUrl: r.avatar_url || null,
      createdAt: r.created_at || null,
      groupName: r.groups?.name ?? null,
      openCard: cardOf.has(r.id),
      wasAcademy: hadHistory.has(r.id),
      hasWatch: !!(r.garmin_auth || r.strava_auth),
      isStaff: (!!r.role && r.role !== 'runner') || (Array.isArray(r.extra_roles) && r.extra_roles.length > 0),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return { left, pending, addable };
}

// ── POST bulk ───────────────────────────────────────────────────────────────

export interface BulkResult {
  athleteId: string;
  ok: boolean;
  unchanged?: boolean;
  /** not_found | not_member | already_member | not_club_member | write_failed | no_schema | pairing_failed (in, without the coach)
   *  'undoMove': not_undoable (still in: not a move of today) | already_out | undo_partial (out, press again for the rest) */
  error?: string;
  coachId?: string | null;
  /** The trainee's coaches after the write ('coach' / 'addCoach' / 'removeCoach'). */
  coachIds?: string[];
  /** Item 142: it is saved, and their message waits for an approval / could not be put up for one, so it is not sent. */
  messageWaits?: true;
  messageLost?: true;
}

/** May this account be handed a trainee? Only an academy coach (the role, primary or extra) who is in the club. */
function canBeCoach(row: Parameters<typeof canTakeTrainees>[0]): boolean {
  return canTakeTrainees(row);
}

async function readCoach(supabase: Db, id: string): Promise<{ id: string; name: string; role: string | null; extra_roles: string[] | null; status?: string | null; approved?: boolean | null } | null> {
  let res: any = await supabase.from('athletes').select('id, name, role, extra_roles, status, approved').eq('id', id).eq('coach_id', COACH_ID).maybeSingle();
  if (res.error && isMissingColumn(res.error)) {
    res = await supabase.from('athletes').select('id, name, role').eq('id', id).eq('coach_id', COACH_ID).maybeSingle();
  }
  if (res.error) throw res.error;
  if (!res.data) return null;
  return { extra_roles: null, ...res.data };
}

/** What the coach history says about a pairing made while letting somebody in. */
const JOIN_REASON: Record<'restore' | 'moveIn' | 'add', string> = { restore: 'חזר לאקדמיה', moveIn: 'עבר לאפליקציה', add: 'נוסף לאקדמיה' };

/** What an acceptance from the funnel writes there (admit-server.ts). */
const ACCEPT_REASON = 'accepted from the funnel';

/** The coach each athlete had last, from the history the removal left behind. */
async function previousCoaches(supabase: Db, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const history = rowsRead<{ athlete_id: string; coach_id: string | null; started_on: string }>(await supabase
    .from('academy_coach_history')
    .select('athlete_id, coach_id, started_on')
    .in('athlete_id', ids));
  const latest = new Map<string, { coach_id: string | null; started_on: string }>();
  for (const h of history) {
    const cur = latest.get(h.athlete_id);
    if (!cur || h.started_on > cur.started_on) latest.set(h.athlete_id, h);
  }
  for (const [id, h] of latest) if (h.coach_id) out.set(id, h.coach_id);
  return out;
}

/**
 * Switch `send_approval_gate` on, and more than one trainee is told: their messages wait for an approval as one question (`messageWaits` on
 * the row). To one, to the coaches, and with the switch off: at once. `partOfMany`: one of several calls that are one press.
 */
export async function runBulk(req: BulkRequest, caller: VerifiedCaller, opts: { partOfMany?: boolean } = {}): Promise<Response> {
  const supabase = createServerClient();

  const { data: rowData, error: rowError } = await supabase
    .from('athletes')
    .select('id, name, is_academy, approved, status, academy_coach_id, academy_band_id, academy_joined_on')
    .in('id', req.athleteIds)
    .eq('coach_id', COACH_ID);
  if (rowError) return NextResponse.json({ error: 'Failed to read the trainees' }, { status: 500 });
  const rows = new Map(((rowData || []) as any[]).map((r) => [r.id, r]));

  // The coach and band are validated once, up front: one bad id fails the whole
  // request rather than half of it.
  let coach: { id: string; name: string } | null = null;
  if (req.coachId && ['coach', 'add', 'restore', 'addCoach'].includes(req.action) && !req.coachIds) {
    const c = await readCoach(supabase, req.coachId);
    if (!c) return NextResponse.json({ error: 'No such coach in this club' }, { status: 404 });
    if (!canBeCoach(c)) return NextResponse.json({ error: `${c.name} is not an academy coach` }, { status: 400 });
    coach = { id: c.id, name: c.name };
  }
  // A whole set ('coach'), the coaches to add ('addCoach'), or to start with
  // ('add'): every coach in it checked the same way.
  const setCoaches: Array<{ id: string; name: string }> = [];
  for (const cid of req.coachIds ?? []) {
    const c = await readCoach(supabase, cid);
    if (!c) return NextResponse.json({ error: 'No such coach in this club' }, { status: 404 });
    if (!canBeCoach(c)) return NextResponse.json({ error: `${c.name} is not an academy coach` }, { status: 400 });
    setCoaches.push({ id: c.id, name: c.name });
  }
  // Letting somebody in with several coaches before 135: refused up front, so no
  // one is half let in (in the academy, with one coach of the two asked for).
  const several = req.action === 'add' && setCoaches.length > 1
    ? await hasTraineeCoachesTable(supabase, { orThrow: true }).catch(() => null) : true;
  // Not read is not "the table is not there yet": pasting a migration would not help.
  if (several === null) return pairLookupError('unread');
  if (!several) {
    return NextResponse.json(
      { error: 'Several coaches per trainee need migration 135 — paste it first', code: 'no_schema' },
      { status: 409 },
    );
  }
  // The trainees' current sets, for 'addCoach' / 'removeCoach' and the notifications; for 'remove', who is told (launch N13).
  // Not read: the whole request stops here, before any write, with the answer of PUT /api/academy/coach.
  const isSetAction = req.action === 'coach' || req.action === 'addCoach' || req.action === 'removeCoach';
  const currentSets = isSetAction || req.action === 'remove'
    ? await coachIdsByTrainee(supabase, req.athleteIds, ((rowData || []) as any[]).map((r) => ({ id: r.id, academy_coach_id: r.academy_coach_id })), { orThrow: true }).catch(() => null)
    : new Map<string, string[]>();
  if (!currentSets) return pairLookupError('unread');
  // Names for every coach a push may mention: the targets and everyone they hold today.
  const coachNames = new Map<string, string>([...setCoaches, ...(coach ? [coach] : [])].map((c) => [c.id, c.name]));
  if (isSetAction) {
    const unknown = [...new Set([...currentSets.values()].flat())].filter((id) => !coachNames.has(id));
    if (unknown.length) {
      const { data } = await supabase.from('athletes').select('id, name').in('id', unknown);
      for (const r of (data || []) as Array<{ id: string; name: string }>) coachNames.set(r.id, r.name);
    }
  }
  const nameOf = (id: string) => coachNames.get(id) || '';
  // The pack of the injured takes nobody of ONLINE. Somebody who comes into the academy gets their track back on the way, so they are asked about after it.
  let injuredPack = false;
  let keptOut = new Set<string>();
  if (req.bandId && ['band', 'add', 'restore'].includes(req.action)) {
    const { data: band, error } = await supabase.from('academy_bands').select('id, name, active, pace_profile').eq('id', req.bandId).maybeSingle();
    if (error) return NextResponse.json({ error: 'Academy bands are not available yet' }, { status: 409 });
    if (!band || band.active === false) return NextResponse.json({ error: 'No such band' }, { status: 404 });
    injuredPack = isInjuredBand(band as { name: string | null; pace_profile: unknown });
    if (injuredPack && req.action === 'band') keptOut = await keptOutOf(supabase, req.bandId, req.athleteIds);
  }

  // "Bring back": the coach they had, when they still coach; otherwise unpaired.
  const restoreCoach = new Map<string, { id: string; name: string }>();
  // A move-in with no coaches chosen brings a returning trainee back to their coach too.
  if ((req.action === 'restore' || (req.existing && !req.coachIds?.length)) && !coach) {
    const prev = await previousCoaches(supabase, req.athleteIds);
    for (const [athleteId, coachId] of prev) {
      const c = await readCoach(supabase, coachId);
      if (c && canBeCoach(c)) restoreCoach.set(athleteId, { id: c.id, name: c.name });
    }
  }

  const levelled: Array<{ id: string; from: string | null }> = [];
  // The manager's name, for "X added you" — read once, only when someone is told.
  const by = req.notify && (req.action === 'add' || req.action === 'restore') ? await managerName(supabase, caller) : null;

  const results: BulkResult[] = [];
  /** coachId → { name, trainee names } for the one push per coach. */
  const toCoaches = new Map<string, { trainees: string[] }>();
  /** coachId → trainee names, for the coaches taken off someone. */
  const fromCoaches = new Map<string, { trainees: string[] }>();
  /** `coachIds`: the coaches it names, all of theirs. */
  const toTrainees: Array<{ athleteId: string; kind: string; copy: (locale: NotificationLocale) => PushCopy; coachIds?: string[]; /** Item 142: the words when it waits for an approval, if others. */ heldCopy?: (locale: NotificationLocale) => PushCopy }> = [];
  // Out of the academy is not a change of coach, and a club coach may do it too.
  const lostCopy = req.action === 'remove' ? academyTraineeLeftCopy : academyTraineeRemovedCopy;
  /** Trainees removed / given a band here: each is told, notify or not (launch BL8, N13). */
  const removedTrainees: string[] = [];
  const bandTrainees: string[] = [];
  const pushTo = (m: Map<string, { trainees: string[] }>, coachId: string, name: string) =>
    (m.get(coachId) ?? m.set(coachId, { trainees: [] }).get(coachId)!).trainees.push(name);

  for (const id of req.athleteIds) {
    const row = rows.get(id);
    if (!row) { results.push({ athleteId: id, ok: false, error: 'not_found' }); continue; }

    // Undo a move-in made today (the move-in sheet's "ביטול ההעברה"): as if it never happened.
    // NOT 'remove' — that tells the trainee and the coaches "removed from the academy", files
    // them under "עזבו" and keeps the history row; a mistaken move is none of those.
    if (req.action === 'undoMove') {
      const undone = await undoMoveOf(supabase, row);
      if (undone.ok) await clearMark(supabase, id);
      results.push(undone);
      continue;
    }

    if (req.action === 'coach' || req.action === 'band') {
      if (!row.is_academy) { results.push({ athleteId: id, ok: false, error: 'not_member' }); continue; }
    }

    if (isSetAction) {
      const before = coachesOf(currentSets, id);
      const target = req.action === 'coach'
        ? (req.coachIds ?? (req.coachId ? [req.coachId] : []))
        : req.action === 'addCoach'
          ? [...before, ...(req.coachIds?.length ? req.coachIds : [req.coachId!])]
          : before.filter((c) => c !== req.coachId);
      // "add" and "remove" go by the coaches as they are at the write, not by `before`, and touch only the coach asked about.
      const r = req.action === 'addCoach'
        ? await addPairCoaches(id, req.coachIds?.length ? req.coachIds : [req.coachId!], 'מנהל האקדמיה')
        : req.action === 'removeCoach'
          ? await removePairCoach(id, req.coachId!, 'מנהל האקדמיה')
          : await setPairCoaches(id, target, 'מנהל האקדמיה');
      if (!r.ok) {
        results.push({ athleteId: id, ok: false, coachId: target[0] ?? null, error: r.reason === 'no_schema' ? 'no_schema' : 'write_failed' });
        continue;
      }
      results.push({
        athleteId: id, ok: true, coachId: r.after[0] ?? null, coachIds: r.after,
        ...(r.unchanged ? { unchanged: true } : {}),
      });
      if (r.unchanged) continue;
      for (const c of r.added) pushTo(toCoaches, c, row.name);
      for (const c of r.removed) pushTo(fromCoaches, c, row.name);
      const told = traineeCoachMessage(r, nameOf);
      if (told) toTrainees.push({ athleteId: id, ...told, coachIds: r.after });
      continue;
    }

    if (req.action === 'band') {
      if ((row.academy_band_id || null) === req.bandId) { results.push({ athleteId: id, ok: true, unchanged: true }); continue; }
      if (keptOut.has(id)) { results.push({ athleteId: id, ok: false, error: ONLINE_NOT_INJURED }); continue; }
      const { error } = await supabase.from('athletes').update({ academy_band_id: req.bandId }).eq('id', id).eq('coach_id', COACH_ID);
      if (!error && req.bandId) { bandTrainees.push(id); levelled.push({ id, from: row.academy_band_id || null }); }
      results.push({ athleteId: id, ok: !error, ...(error ? { error: 'write_failed' } : {}) });
      continue;
    }

    if (req.action === 'remove') {
      // Their coaches BEFORE the pairing ends, so each is told (launch N13).
      const leaving = coachesOf(currentSets, id);
      if (!row.is_academy && !leaving.length) { results.push({ athleteId: id, ok: false, error: 'not_member' }); continue; }
      // The pairing first and the flag last: whatever fails, they are still a member here, the answer says it
      // failed, and removing them again finishes it. The other way round they were out of the academy, still on
      // their coach's list, and "not a member" for the second try.
      if (await applyAcademyMembership(supabase, id, false, { stopOnFailure: true })) {
        results.push({ athleteId: id, ok: false, error: 'write_failed' });
        continue;
      }
      // Out already, and still on a coach's list (a removal that stopped halfway before this): finished, nobody told again.
      if (!row.is_academy) { await clearMark(supabase, id); results.push({ athleteId: id, ok: true }); continue; }
      for (const c of leaving) pushTo(fromCoaches, c, row.name);
      const { error } = await supabase.from('athletes').update({ is_academy: false }).eq('id', id).eq('coach_id', COACH_ID);
      if (error) { results.push({ athleteId: id, ok: false, error: 'write_failed' }); continue; }
      await clearMark(supabase, id);
      removedTrainees.push(id);
      results.push({ athleteId: id, ok: true });
      continue;
    }

    // 'add' with a set: every coach at once, the same write as "שיבוץ מאמנים".
    const startWith = req.action === 'add' && setCoaches.length
      ? setCoaches
      : [coach ?? restoreCoach.get(id) ?? null].filter((c): c is { id: string; name: string } => !!c);
    const reason = req.action === 'restore' ? JOIN_REASON.restore : req.existing ? JOIN_REASON.moveIn : JOIN_REASON.add;
    const pairNow = async (why = reason) => (startWith.length > 1
      ? (await setPairCoaches(id, startWith.map((c) => c.id), why)).ok
      : writeCoachPair(id, startWith[0].id, why));
    const inClub = row.approved !== false && !['removed', 'invited', 'disconnected'].includes(row.status);

    // add / restore: an approved club member who is not in the academy now.
    if (row.is_academy) {
      // The second try after `pairing_failed`: they are in, without the coaches that were asked for. Only ever adds:
      // somebody with a coach who is not in the set is a member as usual.
      const asked = startWith.length > 0 && inClub;
      const has = asked ? await coachIdsForWrite(supabase, id) : null;
      // The write below is the whole set: a coach that was not read would be dropped by it.
      if (asked && !has) { results.push({ athleteId: id, ok: false, error: 'pairing_failed' }); continue; }
      if (has && has.length < startWith.length && has.every((c) => startWith.some((s) => s.id === c))) {
        // Only a join of today is written as one: 'undoMove' takes out whoever the history says was moved in today.
        const today = israelToday();
        const joinedToday = req.existing ? !!(await moveOfToday(supabase, id, { joinedOn: row.academy_joined_on, coachId: row.academy_coach_id }, today)) : row.academy_joined_on === today;
        if (!(await pairNow(joinedToday ? reason : 'מנהל האקדמיה'))) { results.push({ athleteId: id, ok: false, error: 'pairing_failed' }); continue; }
        for (const c of startWith) if (!has.includes(c.id)) pushTo(toCoaches, c.id, row.name);
        const names = joinHebrewList(startWith.map((c) => c.name));
        toTrainees.push({ athleteId: id, kind: 'academy_coach_assigned', copy: (locale) => academyCoachAssignedCopy(locale, { coach: names }), coachIds: startWith.map((c) => c.id) });
        results.push({ athleteId: id, ok: true, coachId: startWith[0].id, coachIds: startWith.map((c) => c.id) });
        continue;
      }
      // A move-in run twice is the same move: nothing to do, and not a failure.
      results.push(req.existing ? { athleteId: id, ok: true, unchanged: true } : { athleteId: id, ok: false, error: 'already_member' });
      continue;
    }
    if (!inClub) {
      results.push({ athleteId: id, ok: false, error: 'not_club_member' });
      continue;
    }
    const update: Record<string, unknown> = { is_academy: true };
    if (req.bandId && !injuredPack) update.academy_band_id = req.bandId;
    const { error } = await supabase.from('athletes').update(update).eq('id', id).eq('coach_id', COACH_ID);
    if (error) { results.push({ athleteId: id, ok: false, error: 'write_failed' }); continue; }
    await applyAcademyMembership(supabase, id, true);
    if (req.bandId && injuredPack) {
      // In the academy either way; without the pack when they are in ONLINE, or when it was not read.
      const kept = await keptOutOf(supabase, req.bandId, [id]).catch(() => null);
      if (kept && !kept.size) await supabase.from('athletes').update({ academy_band_id: req.bandId }).eq('id', id).eq('coach_id', COACH_ID);
    }
    // The trainee is in, but without the coaches that were asked for: everything else about joining still
    // happens, and the answer says what did not. Asking again sets them (above).
    const paired = !startWith.length || await pairNow();
    if (paired) for (const c of startWith) pushTo(toCoaches, c.id, row.name);
    if (req.existing) await closeAsExisting(supabase, id, row.name, req.trainingSince);
    const pairWith = startWith[0] ?? null;
    const pairName = paired && startWith.length ? joinHebrewList(startWith.map((c) => c.name)) : null;
    toTrainees.push({
      athleteId: id,
      kind: 'academy_joined',
      copy: (locale) => (req.existing
        ? academyMovedInCopy(locale, { coach: pairName })
        : pairName ? academyCoachAssignedCopy(locale, { coach: pairName }) : academyJoinedCopy(locale, { by })),
      // Waiting, it names no coach: one may be taken off before the yes, and whoever joined is to hear of it all the same.
      ...(pairName ? { heldCopy: (locale) => (req.existing ? academyMovedInCopy(locale, { coach: null }) : academyJoinedCopy(locale, { by })) } : {}),
    });
    results.push(paired
      ? { athleteId: id, ok: true, coachId: pairWith?.id ?? null, coachIds: startWith.map((c) => c.id) }
      : { athleteId: id, ok: false, error: 'pairing_failed' });
  }

  // The pack's coach comes with it (pack-coach).
  if (levelled.length) await followPack(supabase, caller, req.bandId, levelled);

  // Item 142: the trainees' messages, when they wait for an approval together. Null = each goes at once.
  const toldNow = removedTrainees.length + bandTrainees.length + (req.notify ? toTrainees.length : 0);
  const held: NotifyAthleteOptions[] | null = (toldNow > 1 || (toldNow > 0 && opts.partOfMany)) && (await watchMessageHeld()) ? [] : null;

  // Always, whatever `notify` says: leaving the academy and getting a band change what the
  // trainee's app shows, and the coaches losing a trainee must not just watch them vanish.
  {
    const sends: Promise<unknown>[] = [];
    for (const id of removedTrainees) {
      const p = { athleteId: id, actorId: caller.athleteId };
      if (held) held.push({ ...removedMessage(p), still: { of: 'academy', member: false } }); else sends.push(notifyRemoved(p));
    }
    if (bandTrainees.length && req.bandId) {
      const { data: band } = await supabase.from('academy_bands').select('name').eq('id', req.bandId).maybeSingle();
      const bandName = (band as { name?: string } | null)?.name ?? null;
      for (const id of bandTrainees) {
        const p = { athleteId: id, actorId: caller.athleteId, band: bandName };
        if (held) held.push({ ...bandSetMessage(p), still: { of: 'academy', member: true, bandId: req.bandId } }); else sends.push(notifyBandSet(p));
      }
    }
    if (req.action === 'remove' && !req.notify) {
      for (const [coachId, { trainees }] of fromCoaches) {
        if (coachId === caller.athleteId) continue;
        sends.push(notifyAthlete({
          athleteId: coachId,
          kind: 'academy_trainee_removed',
          actorAthleteId: caller.athleteId,
          copy: (locale) => lostCopy(locale, { names: trainees }),
          url: '/dashboard/academy?tab=members',
          tag: 'academy-trainees',
        }));
      }
    }
    await Promise.allSettled(sends);
  }

  if (req.notify) {
    // Best effort, after every write: a push that failed must never read as a
    // move that failed.
    const sends: Promise<unknown>[] = [];
    for (const t of toTrainees) {
      const message: NotifyAthleteOptions = {
        athleteId: t.athleteId,
        kind: t.kind,
        actorAthleteId: caller.athleteId,
        copy: t.copy,
        url: '/dashboard/academy',
        tag: 'academy-coach',
      };
      if (held) held.push({ ...message, ...(t.heldCopy ? { copy: t.heldCopy } : {}), still: { of: 'academy', member: true, ...(t.coachIds ? { coachIds: t.coachIds } : {}) } }); else sends.push(notifyAthlete(message));
    }
    for (const [coachId, { trainees }] of fromCoaches) {
      if (coachId === caller.athleteId) continue;
      sends.push(notifyAthlete({
        athleteId: coachId,
        kind: 'academy_trainee_removed',
        actorAthleteId: caller.athleteId,
        copy: (locale) => lostCopy(locale, { names: trainees }),
        url: '/dashboard/academy?tab=members',
        tag: 'academy-trainees',
      }));
    }
    for (const [coachId, { trainees }] of toCoaches) {
      if (coachId === caller.athleteId) continue;
      sends.push(notifyAthlete({
        athleteId: coachId,
        kind: 'academy_trainee_assigned',
        actorAthleteId: caller.athleteId,
        copy: (locale) => academyTraineesAssignedCopy(locale, { names: trainees }),
        url: '/dashboard/academy?tab=members',
        tag: 'academy-trainees',
      }));
    }
    await Promise.allSettled(sends).then((all) => {
      for (const r of all) if (r.status === 'rejected') console.error('Academy bulk: push failed:', errorCode(r.reason));
    });
  }

  if (held?.length) {
    const { waits, lost } = await holdBulk(req.action, caller.athleteId ?? null, held);
    for (const r of results) { if (waits.has(r.athleteId)) r.messageWaits = true; if (lost.has(r.athleteId)) r.messageLost = true; }
  }

  return NextResponse.json({
    action: req.action,
    results,
    ok: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
  });
}

async function managerName(supabase: Db, caller: VerifiedCaller): Promise<string | null> {
  if (!caller.athleteId) return null;
  const { data } = await supabase.from('athletes').select('name').eq('id', caller.athleteId).maybeSingle();
  return (data as { name?: string } | null)?.name || null;
}

// ── DELETE an application ───────────────────────────────────────────────────

/**
 * The tables where a real person's club life lives. Every one of them (and every
 * other table that references `athletes`) is ON DELETE CASCADE or SET NULL, so
 * deleting the wrong row would silently take this with it. A single row in any
 * of them refuses the delete. A table that is not there yet counts as empty; any
 * other read error counts as "has data" — unsure means no.
 */
export const APPLICANT_DATA_TABLES = [
  'athlete_activities', 'weekly_plans', 'workout_attendance', 'workout_feedback', 'feed_items',
  'event_registrations', 'store_orders', 'push_subscriptions', 'athlete_badges', 'shoes',
  'academy_tests', 'academy_workout_feedback', 'academy_test_invitations', 'academy_test_analyses',
  'academy_payments', 'academy_billing', 'academy_coach_history',
] as const;

async function countApplicantData(supabase: Db, athleteId: string): Promise<number> {
  let total = 0;
  for (const table of APPLICANT_DATA_TABLES) {
    const { count, error } = await supabase
      .from(table)
      .select('athlete_id', { count: 'exact', head: true })
      .eq('athlete_id', athleteId);
    if (error) {
      if (isMissingTable(error)) continue;
      return Number.POSITIVE_INFINITY;
    }
    total += count || 0;
  }
  return total;
}

const REFUSAL_TEXT: Record<DeleteRefusal, string> = {
  approved: 'This is an approved club member — remove them from the academy instead',
  not_form_account: 'This account was not opened by the academy form',
  staff: 'This account holds a staff role',
  connected: 'A watch was connected to this account',
  has_data: 'This account already has club data',
  coaches_someone: 'This account coaches a trainee',
  paired: 'This account was already an academy trainee',
};

/**
 * Delete an application: the funnel card and the account the form opened for it.
 * Refused (409) unless `applicationDeletable` says the account is nothing but the
 * form's. A card with no account behind it is just the card.
 */
export async function deleteApplication(p: { athleteId: string | null; candidateId: string | null }): Promise<Response> {
  const supabase = createServerClient();

  let candidateId = p.candidateId;
  let athleteId = p.athleteId;
  if (candidateId) {
    const { data: card, error } = await supabase.from('academy_candidates').select('id, athlete_id').eq('id', candidateId).maybeSingle();
    if (error && !isMissingTable(error)) return NextResponse.json({ error: 'Failed to read the application' }, { status: 500 });
    if (!card) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const linked = card.athlete_id ? String(card.athlete_id) : null;
    if (athleteId && linked && linked !== athleteId) {
      return NextResponse.json({ error: 'That card belongs to someone else' }, { status: 409 });
    }
    athleteId = athleteId || linked;
  }

  if (athleteId) {
    let res: any = await supabase
      .from('athletes')
      .select('id, approved, approved_at, status, role, extra_roles, onboarding_status, garmin_auth, strava_auth, academy_coach_id, academy_joined_on')
      .eq('id', athleteId)
      .eq('coach_id', COACH_ID)
      .maybeSingle();
    if (res.error) {
      // Not knowing every gate is a refusal, never a guess.
      return NextResponse.json({ error: 'Cannot verify this account, so it was not deleted' }, { status: 409 });
    }
    const row = res.data as ApplicantRow | null;
    if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const coached = await supabase.from('athletes').select('id', { count: 'exact', head: true }).eq('academy_coach_id', athleteId);
    if (coached.error) return NextResponse.json({ error: 'Cannot verify this account, so it was not deleted' }, { status: 409 });
    // A co-coach of a shared trainee is in the link table only (135), not the column.
    let coSharing: number;
    try {
      coSharing = (await traineeIdsOfCoach(supabase, athleteId, { orThrow: true })).length;
    } catch (err) {
      console.error('Academy application delete: trainees not read:', errorCode(err));
      return NextResponse.json({ error: 'Cannot verify this account, so it was not deleted' }, { status: 409 });
    }
    const dataRows = await countApplicantData(supabase, athleteId);
    const verdict = applicationDeletable(row, { dataRows, coachesSomeone: (coached.count || 0) > 0 || coSharing > 0 });
    if (!verdict.ok) {
      return NextResponse.json({ error: REFUSAL_TEXT[verdict.reason], code: verdict.reason }, { status: 409 });
    }

    if (!candidateId) {
      const { data: card } = await supabase.from('academy_candidates').select('id').eq('athlete_id', athleteId).maybeSingle();
      candidateId = (card as { id?: string } | null)?.id ?? null;
    }
  }

  // The card first (its events cascade with it), then the account: a card left
  // pointing at nothing is SET NULL anyway, but an account with no card is the
  // kind of orphan nobody finds again.
  if (candidateId) {
    const { error } = await supabase.from('academy_candidates').delete().eq('id', candidateId);
    if (error && !isMissingTable(error)) return NextResponse.json({ error: 'Failed to delete the application' }, { status: 500 });
  }
  if (athleteId) {
    const { error } = await supabase
      .from('athletes')
      .delete()
      .eq('id', athleteId)
      .eq('coach_id', COACH_ID)
      .eq('approved', false)
      .eq('onboarding_status', 'academy_pending');
    if (error) return NextResponse.json({ error: 'Failed to delete the account' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, athleteId, candidateId });
}

/** What the undo reads of a trainee's card. */
const UNDO_CARD = 'id, source, email, phone, goal, created_at, accepted_at, invited_at';
type UndoCard = {
  id: string; source?: string | null; email?: string | null; phone?: string | null; goal?: string | null;
  created_at?: string | null; accepted_at?: string | null; invited_at?: string | null;
};
/** The card a move of today left, and whether the move opened it: only then does it go with the undo. */
/** `trail`: an open coach history row of today says so (a removal ends it). It is there until the undo is whole. */
type MoveOfToday = { card: UndoCard | null; opened: boolean; trail: boolean };

/** Is there a row about this card? null = not read. */
async function hasRowOf(supabase: Db, table: string, cardId: string): Promise<boolean | null> {
  const { data, error } = await supabase.from(table).select('candidate_id').eq('candidate_id', cardId).limit(1);
  if (error) return isMissingTable(error) ? false : null;
  return !!(data as unknown[] | null)?.length;
}

/**
 * Did a move of today put them in the academy? Only what the move itself wrote counts, and what was not
 * read or could be something else is a no (null): a wrong yes takes a trainee out.
 *   - a coach history row of today with the reason of a move or an "add" (the app moves people in with "add"), or,
 *     when no coach came with them,
 *   - a card they had before, closed today as an existing trainee, for somebody who was out until today, or
 *   - a card opened today for somebody who joined today and was never here before.
 * A card alone says nothing: the trainee's own four questions and the coach's set-up open one, and accepting a
 * trainee of long standing again stamps theirs with today.
 * With answers on it, a card opened today is the trainee's by now, and the undo would delete it.
 * Not a move: an invitation (it writes the same reason), an acceptance from the funnel, "bring back", and a
 * return on the day they were taken out.
 */
async function moveOfToday(...args: Parameters<typeof readMoveOfToday>): Promise<MoveOfToday | null> {
  const move = await readMoveOfToday(...args);
  return move === 'unread' ? null : move;
}

async function readMoveOfToday(
  supabase: Db, athleteId: string, now: { joinedOn?: string | null; coachId?: string | null }, today: string,
): Promise<MoveOfToday | null | 'unread'> {
  const [trail, cards] = await Promise.all([
    supabase.from('academy_coach_history').select('started_on, ended_on, reason').eq('athlete_id', athleteId),
    supabase.from('academy_candidates').select(UNDO_CARD).eq('athlete_id', athleteId).maybeSingle(),
  ]);
  if (trail.error || cards.error) return 'unread';
  const history = ((trail.data || []) as Array<{ started_on: string; ended_on: string | null; reason?: string | null }>)
    .map((h) => ({ ...h, reason: reasonOnly(h.reason) }));
  const card = cards.data as UndoCard | null;
  const before = history.filter((h) => h.started_on !== today);
  const ofToday = history.filter((h) => h.started_on === today);
  const joins = ofToday.filter((h) => Object.values(JOIN_REASON).includes(h.reason ?? ''));

  if (before.some((h) => h.ended_on === today) || ofToday.some((h) => h.reason === LEFT_REASON || h.reason === ACCEPT_REASON)) return null;
  if (joins.length > 1 || joins.some((h) => h.reason === JOIN_REASON.restore)) return null;
  const closedToday = israelDayOf(card?.accepted_at) === today;
  if (israelDayOf(card?.invited_at) === today || (closedToday && card?.source !== 'existing')) return null;

  const openedToday = israelDayOf(card?.created_at) === today;
  // Nothing on it but the name: a form, a call or a step in the funnel was there before the move, and stays.
  let opened = card?.source === 'existing' && openedToday && !card.email && !card.phone && !card.goal;
  if (opened) {
    const steps = await hasRowOf(supabase, 'academy_candidate_events', card!.id);
    if (steps === null) return 'unread';
    opened = !steps;
  }
  if (opened) {
    const answers = await hasRowOf(supabase, 'academy_characterizations', card!.id);
    if (answers !== false) return answers === null ? 'unread' : null;
  }
  const move: MoveOfToday = { card, opened, trail: joins.length > 0 && ofToday.some((h) => !h.ended_on) };
  if (joins.length) return move;

  if (!closedToday || card!.invited_at || !card!.created_at) return null;
  // A coach with no history row of today was theirs before today.
  if (now.coachId && !ofToday.length) return null;
  if (!before.length) return now.joinedOn === today ? move : null;
  return openedToday || before.some((h) => !h.ended_on) ? null : move;
}

/**
 * Undo one move of today: they leave the academy first, then what the move wrote goes, each write checked.
 * An open history row of today (`trail`) goes last: it is how a second press knows that this undo stopped halfway,
 * and finishes it. With no such row nothing could tell that afterwards, so a failure puts everything back as it
 * was (the trainee, their coaches, the card), and the second press starts over.
 * Their week needs no write, as in the move: whose week they read, and are sent, follows `is_academy` (plans/scope-server
 * ownPlanRowsCount). An easy week in the club, which the move ended (easyWeekEnds), does not come back: staff start it again.
 */
async function undoMoveOf(
  supabase: Db, row: { id: string; is_academy?: boolean | null; academy_joined_on?: string | null; academy_coach_id?: string | null },
): Promise<BulkResult> {
  const id = row.id;
  const today = israelToday();
  const no = (error: string): BulkResult => ({ athleteId: id, ok: false, error });
  const read = await readMoveOfToday(supabase, id, { joinedOn: row.academy_joined_on, coachId: row.academy_coach_id }, today);
  const move = read === 'unread' ? null : read;
  if (!row.is_academy) {
    // Nobody knows whether something was left: another press asks again.
    if (read === 'unread') return no('undo_partial');
    // Halfway only when the pairing of the move is still open and the row is as the undo leaves it (a removal keeps
    // the join date of today). Anything else is not this undo's to delete.
    const halfway = !!move?.trail && !row.academy_coach_id && row.academy_joined_on !== today;
    if (!move || !halfway) return no('already_out');
    const coaches = await coachesBeforeLeaving(supabase, id);
    return (await clearMove(supabase, id, move, coaches, today)) ? { athleteId: id, ok: true } : no('undo_partial');
  }
  if (!move) return no('not_undoable');

  // While the row still names its coach: one who is only there leaves the shared conversation too.
  const coaches = await coachesBeforeLeaving(supabase, id);
  const kept = move.trail ? null : await keepMove(supabase, id, move);
  if (kept === 'unread') return no('write_failed');
  const joinedToday = row.academy_joined_on === today;
  const { error } = await supabase.from('athletes').update({ is_academy: false, academy_coach_id: null, ...(joinedToday ? { academy_joined_on: null } : {}) }).eq('id', id).eq('coach_id', COACH_ID);
  if (error) return no('write_failed');
  if (await clearMove(supabase, id, move, coaches, today)) return { athleteId: id, ok: true };
  if (!kept) return no('undo_partial');
  // Only over what this undo left: somebody may have added them again meanwhile, and that stays.
  const back = await supabase.from('athletes')
    .update({ is_academy: true, academy_coach_id: row.academy_coach_id ?? null, academy_joined_on: row.academy_joined_on ?? null })
    .eq('id', id).eq('coach_id', COACH_ID).eq('is_academy', false).is('academy_coach_id', null).select('id');
  if (back.error) return no('undo_partial');
  if (back.data?.length) await putBack(supabase, kept);
  return no('write_failed');
}

type KeptMove = { links: Array<Record<string, unknown>>; card: Record<string, unknown> | null };

/** The coach links and the card as they are before the undo touches them. Not read: the undo does not start. */
async function keepMove(supabase: Db, id: string, move: MoveOfToday): Promise<KeptMove | 'unread'> {
  const [links, card] = await Promise.all([
    supabase.from('academy_trainee_coaches').select('athlete_id, coach_id, since, created_at').eq('athlete_id', id),
    move.card ? supabase.from('academy_candidates').select('*').eq('id', move.card.id).maybeSingle() : null,
  ]);
  if ((links.error && !isMissingTable(links.error)) || card?.error) return 'unread';
  return { links: (links.data || []) as KeptMove['links'], card: (card?.data as KeptMove['card']) ?? null };
}

/** Back to how it was. What is still there stays as it is; a failure is logged (they are in again, with their lead coach). */
async function putBack(supabase: Db, { links, card }: KeptMove): Promise<void> {
  if (links.length) {
    const { error } = await supabase.from('academy_trainee_coaches').upsert(links as never, { onConflict: 'athlete_id,coach_id', ignoreDuplicates: true });
    if (error) console.error('academy undo: coaches not put back:', errorCode(error));
  }
  if (card) {
    const { error } = await supabase.from('academy_candidates').upsert(card as never, { onConflict: 'id' });
    if (error) console.error('academy undo: card not put back:', errorCode(error));
  }
}

/**
 * What a move of today wrote beside the trainee's own row. It stops at the first write that failed: false.
 * `trail`: the open history row goes last. Without one the card goes first: it is all that says there was a move.
 */
async function clearMove(supabase: Db, id: string, move: MoveOfToday, coaches: string[] | null, today: string): Promise<boolean> {
  const done = (what: string, error: { message?: string } | null) => {
    if (error) console.error(`academy undo: ${what} not cleared:`, errorCode(error));
    return !error;
  };
  const clearLinks = async () => {
    const { error } = await supabase.from('academy_trainee_coaches').delete().eq('athlete_id', id);
    // Before migration 135 there is no table, and nothing in it to clear.
    return isMissingTable(error) || done('coaches', error);
  };
  const clearCard = async () => {
    const c = move.card;
    // The card goes only if this move opened it (today, as an existing trainee); a card they
    // already had from the form stays, back to how it was.
    if (c && move.opened) return done('card', (await supabase.from('academy_candidates').delete().eq('id', c.id)).error);
    if (c?.source !== 'existing' || israelDayOf(c.accepted_at) !== today) return true;
    // Their form's card, which the move closed: back into the funnel. The form's own source
    // was not kept, so it reads as the form's default.
    return done('card', (await supabase.from('academy_candidates').update({ source: 'instagram', accepted_at: null }).eq('id', c.id)).error);
  };
  const clearHistory = async () => done('history', (await supabase.from('academy_coach_history').delete().eq('athlete_id', id).eq('started_on', today)).error);

  if (!move.trail) {
    const ok = await clearCard() && await clearLinks() && await clearHistory();
    if (ok) await leaveThread(supabase, id, coaches);
    return ok;
  }
  const unlinked = await clearLinks();
  // Also when the links stayed: whoever still has one stays in the conversation, and a coach who was only on the
  // trainee's row leaves now, since a second press no longer finds them there.
  await leaveThread(supabase, id, coaches);
  return unlinked && await clearCard() && await clearHistory();
}

/**
 * A moved-in trainee's funnel card: the one they already have (closed as an existing trainee)
 * or a new one that says so. `source: 'existing'` is what makes the board count them as joined
 * whatever stages are on record (funnel.ts EXISTING_SOURCE), and the card is where the four
 * questions are stored (the characterization hangs off a card). Plus "training since"
 * (migration 149) when given. Best-effort: the move itself has already happened.
 */
async function closeAsExisting(
  supabase: ReturnType<typeof createServerClient>,
  athleteId: string,
  name: string,
  trainingSince: string | null,
): Promise<void> {
  try {
    const now = new Date().toISOString();
    const { data: card, error: cardError } = await supabase.from('academy_candidates').select('id, accepted_at').eq('athlete_id', athleteId).maybeSingle();
    // Not read is not "no card": a second one would be opened (caught below).
    if (cardError) throw cardError;
    if (card) {
      await supabase.from('academy_candidates')
        .update({ source: 'existing', accepted_at: (card as { accepted_at?: string | null }).accepted_at ?? now, archived_at: null })
        .eq('id', (card as { id: string }).id);
    } else {
      await supabase.from('academy_candidates').insert({ name: name || '—', source: 'existing', athlete_id: athleteId, accepted_at: now });
    }
    if (trainingSince) {
      const { error } = await supabase.from('athletes').update({ academy_training_since: trainingSince }).eq('id', athleteId);
      if (error && !isMissingColumn(error)) console.warn('academy_training_since not set:', errorCode(error));
    }
  } catch (e) {
    console.warn('move-in card not closed:', errorCode(e));
  }
}

