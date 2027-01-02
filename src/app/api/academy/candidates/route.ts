import { linkCard } from '@/lib/academy/link-card';
import { NextResponse } from 'next/server';
import { hasStar, STAR_HE } from '@/lib/signup';
import { endChatSession } from '@/lib/stream/end-chat';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isMissingColumn, isMissingTable, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { RETIRED_STAGE_KEYS, STAGES, keysOfStage, type CandidateEvent, type CandidateRow } from '@/lib/academy/funnel';
import { COACH_ID } from '@/lib/constants';
import { isStaffRole } from '@/lib/auth/self-or-staff';
import { canAdmitToAcademy, isAcademyManager } from '@/lib/academy/pairing-server';
import { acceptAction, inviteAction } from '@/lib/academy/admit-server';
import { MOVED_REASON, fromClubAction, placeAction, toClubAction } from '@/lib/academy/place-server';
import { askedLevelOf, staffLevelOf, tracksOf } from '@/lib/academy/place';
import { academyPlaces, type AcademyPlace } from '@/lib/academy/from-request';
import { recommendPlace } from '@/lib/academy/recommend-place';
import { readAcademySettings } from '@/lib/academy/settings-server';
import { ADDRESS_NOTICE } from '@/lib/academy/intake-server';
import { ASKED_ADDRESS, askedAddresses } from '@/lib/academy/asked-address';
import { removedAccountRefusal } from '@/lib/academy/removed-account';
import { clubMatchesFor, readRosterForMatching } from '@/lib/academy/link-server';
import { canTakeTrainees } from '@/lib/academy/coaches';
import { coachIdsByTrainee, hasTraineeCoachesTable } from '@/lib/academy/trainee-coaches';
import { isRosterTrainee } from '@/lib/academy/report';
import { u21ContactSwitch } from '@/lib/u21/contact-server';
import { mayMoveToU21 } from '@/lib/u21/move-server';
import { errorCode } from '@/lib/errors/swallowed';
import { readAllRows } from '@/lib/supabase/paginate';

export const dynamic = 'force-dynamic';

/**
 * The intake funnel.
 *
 *   GET    /api/academy/candidates   → every candidate and every recorded step
 *   POST   /api/academy/candidates   → open a row for somebody who made contact
 *   PATCH  /api/academy/candidates   → record a step, undo one, edit, archive, or link
 *
 * STAFF ONLY, all of it, and this is the strictest table in the academy: it holds strangers'
 * names, phone numbers and emails alongside a coach's private impressions of them. Nobody on
 * the funnel has an account yet, so there is no "self" case to allow — unlike every other
 * academy route, `athleteId` never grants access to anything here.
 *
 * ── Why the board is not computed here ───────────────────────────────────────────────
 *
 * This returns ROWS, and the client calls `buildFunnel` on them. That is deliberate: the
 * board's central number is "how many days has this person been waiting", which is relative
 * to the reader's own today. Computing it server-side would fix it to the server's clock and
 * an Israeli coach opening the board at 00:30 would read yesterday's day count. The module is
 * pure and takes `now` as an argument for exactly this reason.
 *
 * `notRead` (only when there is something in it): the parts that could not be read, out of
 * mails, forms, coachNames, matches, coachLoad. Their fields are empty and mean nothing. The coaches
 * themselves are not one of them: not read, the whole answer is an error, because accepting replaces the set.
 *
 * The cost is that the client gets every event for every candidate. At academy scale that is
 * a dozen live rows and a few events each; the alternative — an endpoint per card — would be
 * more round trips than rows.
 */

const CANDIDATE_COLUMNS =
  'id, name, email, phone, source, goal, athlete_id, archived_at, archived_reason, created_at';

type Db = ReturnType<typeof createServerClient>;

/** One `academy_candidates` row as CANDIDATE_COLUMNS (+ INVITE_COLUMNS when 126 is in) reads it. */
interface CandidateDbRow {
  id: string;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  source?: string | null;
  goal?: string | null;
  athlete_id?: string | null;
  archived_at?: string | null;
  archived_reason?: string | null;
  created_at?: string | null;
  invited_at?: string | null;
  accepted_at?: string | null;
}

interface CandidateEventDbRow {
  candidate_id: string;
  stage?: string | null;
  occurred_at?: string | null;
  recorded_by?: string | null;
  note?: string | null;
}

interface EmailLogDbRow {
  id: string;
  template?: string | null;
  status?: string | null;
  created_at?: string | null;
  error_message?: string | null;
  candidate_id?: string | null;
  athlete_id?: string | null;
}

interface StaffDbRow {
  approved?: boolean | null;
  status?: string | null;
  id: string;
  name?: string | null;
  role?: string | null;
  extra_roles?: string[] | null;
  is_academy?: boolean | null;
  academy_coach_id?: string | null;
}

/** With the two keys an app already installed still sends (funnel RETIRED_STAGE_KEYS). */
const STAGE_KEYS = new Set<string>([...STAGES.map(s => s.key), ...RETIRED_STAGE_KEYS]);

/** Migration 110 is pasted in by hand, so every handler has to survive its absence. */
const NOT_SET_UP = { candidates: [], events: [], tableMissing: true };

function toCandidate(row: CandidateDbRow): CandidateRow {
  return {
    id: String(row.id),
    name: String(row.name || ''),
    goal: row.goal ?? null,
    source: row.source ?? null,
    athleteId: row.athlete_id ? String(row.athlete_id) : null,
    archivedAt: row.archived_at ?? null,
    archivedReason: row.archived_reason ?? null,
    createdAt: String(row.created_at || ''),
    invitedAt: row.invited_at ?? null,
    acceptedAt: row.accepted_at ?? null,
  };
}

function toEvent(row: CandidateEventDbRow): CandidateEvent {
  return {
    candidateId: String(row.candidate_id),
    stage: String(row.stage || ''),
    occurredAt: String(row.occurred_at || ''),
    recordedBy: row.recorded_by ?? null,
    note: row.note ?? null,
  };
}

/**
 * The email and phone are handed back only to staff, and only here.
 *
 * They are not in `CandidateRow` — the pure funnel module has no use for them and a type that
 * carried them would invite them onto the board, where a column of strangers' phone numbers
 * is exactly the screenshot nobody should be able to take. The card asks for them explicitly.
 */
function contactOf(row: CandidateDbRow) {
  return {
    email: row.email ?? null,
    phone: row.phone ?? null,
    invitedAt: row.invited_at ?? null,
    acceptedAt: row.accepted_at ?? null,
  };
}

/** Migration 126's columns. Read when present; the board works without them. */
const INVITE_COLUMNS = ', invited_at, accepted_at';

/**
 * A part of the board that could not be read. The cards stand without it, and the answer names it (`notRead`), so a
 * form that was not read does not look like one nobody filled. A table or a column that is not there yet is not one.
 */
type Part = 'mails' | 'forms' | 'coachNames' | 'matches' | 'coachLoad' | 'packs';
type Unread = (part: Part, error: unknown) => void;

/**
 * Every mail about each card, newest first: the ones tagged with the card itself
 * (invite, form received, accepted), plus those to its linked athlete (an approval
 * from the approvals list). Empty, never an error, before 096 or 126. Not read: `unread` is told.
 */
async function emailsByCandidate(supabase: Db, rows: CandidateDbRow[], unread: Unread) {
  const out: Record<string, Array<{ id: string; template: string; status: string; createdAt: string; error: string | null }>> = {};
  const ids = rows.map(r => String(r.id));
  if (!ids.length) return out;
  const byAthlete = new Map<string, string>();
  for (const r of rows) if (r.athlete_id) byAthlete.set(String(r.athlete_id), String(r.id));

  const cols = 'id, template, status, created_at, error_message, candidate_id, athlete_id';
  const seen = new Set<string>();
  const push = (row: EmailLogDbRow, candidateId: string | undefined) => {
    if (!candidateId || seen.has(row.id)) return;
    seen.add(row.id);
    (out[candidateId] ||= []).push({
      id: String(row.id),
      template: String(row.template || ''),
      status: String(row.status || ''),
      createdAt: String(row.created_at || ''),
      error: row.error_message ?? null,
    });
  };
  const tagged = await supabase.from('email_log').select(cols).in('candidate_id', ids).order('created_at', { ascending: false }).limit(500);
  if (tagged.error && !isSchemaMissing(tagged.error)) unread('mails', tagged.error);
  if (!tagged.error) for (const row of (tagged.data || []) as EmailLogDbRow[]) push(row, String(row.candidate_id));
  if (byAthlete.size) {
    const linked = await supabase
      .from('email_log')
      .select(cols.replace(', candidate_id', ''))
      .in('athlete_id', [...byAthlete.keys()])
      .order('created_at', { ascending: false })
      .limit(500);
    if (linked.error && !isSchemaMissing(linked.error)) unread('mails', linked.error);
    if (!linked.error) for (const row of (linked.data || []) as unknown as EmailLogDbRow[]) push(row, byAthlete.get(String(row.athlete_id)));
  }
  for (const list of Object.values(out)) list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return out;
}

/**
 * What the v3 card shows beyond the board row (academy-form-v3.html, "מה המנהל רואה"):
 * the form's answers, and the coach the trainee was given, by name.
 *
 * The answers are the card's own copy (migration 128), else the linked account's — a card
 * opened by hand and linked later carries none of its own. Before 128 or 077 the card simply
 * has no answers or no coach. What could not be read is told to `unread`. Except the coaches: a read of them
 * that failed throws.
 */
async function cardDetails(supabase: Db, rows: CandidateDbRow[], unread: Unread) {
  const out: Record<string, { intake: Record<string, unknown> | null; coachName: string | null; coachIds: string[]; bandId: string | null; packName?: string | null; track: string | null }> = {};
  const ids = rows.map(r => String(r.id));
  if (!ids.length) return out;
  for (const id of ids) out[id] = { intake: null, coachName: null, coachIds: [], bandId: null, track: null };
  try {
    const { data, error } = await supabase.from('academy_candidates').select('id, intake').in('id', ids);
    if (error && !isSchemaMissing(error)) unread('forms', error);
    if (!error) for (const r of data || []) if (r.intake && typeof r.intake === 'object') out[String(r.id)].intake = r.intake;
  } catch (err) { unread('forms', err); }
  const linked = rows.filter(r => r.athlete_id).map(r => ({ card: String(r.id), athlete: String(r.athlete_id) }));
  if (!linked.length) return out;
  const athleteIds = linked.map(l => l.athlete);
  // The one read here that is not a nicety: the accept sheet starts from these coaches and replaces the whole set.
  const coachSets = await coachIdsByTrainee(supabase, athleteIds, undefined, { orThrow: true });
  // Picked when the card was opened (an existing trainee): the accept sheet starts there. Outside the reads below, so
  // that none of them can leave it empty.
  for (const { card, athlete } of linked) out[card].coachIds = coachSets.get(athlete) ?? [];
  try {
    const { data, error } = await supabase.from('athletes').select('id, academy_intake, academy_band_id, academy_track').in('id', athleteIds);
    if (error && !isSchemaMissing(error)) unread('forms', error);
    const intakeOf = new Map<string, unknown>(((data || []) as Array<{ id: string; academy_intake?: unknown }>).map(a => [String(a.id), a.academy_intake]));
    const bandOf = new Map(((data || []) as Array<{ id: string; academy_band_id?: string | null }>).map(a => [String(a.id), a.academy_band_id ?? null]));
    const trackOf = new Map(((data || []) as Array<{ id: string; academy_track?: string | null }>).map(a => [String(a.id), a.academy_track ?? null]));
    for (const { card, athlete } of linked) {
      out[card].track = trackOf.get(athlete) ?? null;
      out[card].bandId = bandOf.get(athlete) ?? null;
      const fromAthlete = intakeOf.get(athlete);
      if (!out[card].intake && fromAthlete && typeof fromAthlete === 'object') out[card].intake = fromAthlete as Record<string, unknown>;
    }
  } catch (err) { unread('forms', err); }
  try {
    const coachIds = [...new Set([...coachSets.values()].flat())];
    const names = new Map<string, string>();
    if (coachIds.length) {
      const { data: coachRows, error } = await supabase.from('athletes').select('id, name').in('id', coachIds);
      if (error) unread('coachNames', error);
      for (const c of coachRows || []) names.set(String(c.id), String(c.name || ''));
    }
    for (const { card, athlete } of linked) {
      const coachNames = (coachSets.get(athlete) ?? []).map(id => names.get(id)).filter(Boolean);
      out[card].coachName = coachNames.length ? coachNames.join(', ') : null;
    }
  } catch (err) { unread('coachNames', err); }
  const packs = [...new Set(Object.values(out).map((d) => d.bandId).filter((b): b is string => !!b))];
  if (packs.length) try {
    const { data, error } = await supabase.from('academy_bands').select('id, name, active').in('id', packs);
    if (error && !isSchemaMissing(error)) unread('packs', error);
    const names = new Map(((data || []) as Array<{ id: string; name?: string | null; active?: boolean | null }>).filter((b) => b.active !== false).map((b) => [b.id, b.name ?? null]));
    for (const d of Object.values(out)) if (d.bandId) d.packName = names.get(d.bandId) ?? null;
  } catch (err) { unread('packs', err); }
  return out;
}

/** While they wait, the pack staff set ahead is said beside its coach: the accept sheet of an app that knows nothing of packs (up to 64) shows both. */
function withPack(d: { coachName: string | null; packName?: string | null } | undefined, r: CandidateDbRow): string | null {
  if (!d?.coachName) return null;
  return d.packName && !r.accepted_at && !r.archived_at ? `${d.coachName} · ${d.packName}` : d.coachName;
}

// The funnel is the academy manager's (see canAdmitToAcademy): candidates' phone
// numbers, intake answers and call notes, before anyone is anybody's trainee.
async function staffOnly(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return { denied };
  if (!isAcademyManager(caller)) {
    return { denied: NextResponse.json({ error: 'Academy manager access required' }, { status: 403 }) };
  }
  return { caller };
}

export async function GET(request: Request) {
  try {
    const gate = await staffOnly(request);
    if (gate.denied) return gate.denied;

    const supabase = createServerClient();
    const cards = (columns: string) => readAllRows<CandidateDbRow>((from, to) => supabase
      .from('academy_candidates')
      .select(columns)
      .order('created_at', { ascending: true }).order('id').range(from, to));
    let { data: rows, error } = await cards(CANDIDATE_COLUMNS + INVITE_COLUMNS);
    if (error && isMissingColumn(error)) {
      ({ data: rows, error } = await cards(CANDIDATE_COLUMNS));
    }

    if (error) {
      if (isMissingTable(error)) return NextResponse.json(NOT_SET_UP);
      return NextResponse.json({ error: 'Failed to read the funnel' }, { status: 500 });
    }
    const { data: eventRows, error: eventError } = await readAllRows<CandidateEventDbRow>((from, to) => supabase
      .from('academy_candidate_events')
      .select('candidate_id, stage, occurred_at, recorded_by, note')
      .neq('stage', ADDRESS_NOTICE)
      .order('occurred_at', { ascending: true }).order('id').range(from, to));

    if (eventError) {
      if (isMissingTable(eventError)) return NextResponse.json(NOT_SET_UP);
      return NextResponse.json({ error: 'Failed to read the funnel' }, { status: 500 });
    }

    // A card the academy's file opened and nobody has invited yet lives on the import's own
    // board ("מעבר לאפליקציה"), not the funnel: 57 not-yet-invited trainees are not applicants.
    // Unless they sent the sign-up form themselves: the form finds their card by the address, and
    // then they wait for an answer like anybody else (1.1.2027: 9 of the day's first 11 were hidden).
    const sentForm = new Set((eventRows || []).filter((e) => e.stage === 'form').map((e) => e.candidate_id));
    rows = (rows || []).flatMap((r) => (r.source !== 'import' ? [r] : sentForm.has(r.id) ? [{ ...r, source: 'form' }] : []));

    const caller = gate.caller!;
    const canAdmit = canAdmitToAcademy(caller);
    const notRead = new Set<Part>();
    const unread: Unread = (part, err) => { notRead.add(part); console.error(`candidates: ${part} not read:`, errorCode(err)); };
    const emails = await emailsByCandidate(supabase, rows || [], unread).catch((err: unknown) => { unread('mails', err); return {}; });
    const details = await cardDetails(supabase, rows || [], unread);
    const asked = await askedAddresses(supabase, (rows || []) as CandidateDbRow[], eventRows || []);
    // A runner already in the club who came through the form: most often a Strava signup,
    // whose placeholder address the form could never recognise. Only a suggestion.
    const matches = await readRosterForMatching(supabase)
      .then(roster => clubMatchesFor((rows || []) as Array<CandidateDbRow & { name: string }>, roster))
      .catch((err: unknown) => { unread('matches', err); return {} as ReturnType<typeof clubMatchesFor>; });
    // The accept sheet's coach picker ("שיבוץ מאמנים"). Only the manager picks; a
    // coach accepts for themselves, so they get just their own entry. The academy's
    // coaches only — the role, primary or extra (127) — because that is what the
    // accept itself requires; listing every staff account offered admins the
    // accept then refused, and missed a coach who holds the role as an extra one.
    // Each with their load, so the picker can show who has room.
    let coaches: Array<{ id: string; name: string; trainees?: number }> = [];
    let multiCoach: boolean | undefined;
    // The packs the accept sheet offers, each with its own coach. A coach sees their own and the ones that are nobody's. Not read: left out,
    // and the sheet says it, never an academy with no packs.
    let packs: AcademyPlace[] | undefined;
    if (canAdmit) {
      let staffRes: { data: StaffDbRow[] | null; error: { code?: string; message?: string } | null } = await readAllRows<StaffDbRow>((from, to) => supabase.from('athletes').select('id, name, role, extra_roles, is_academy, approved, status, academy_coach_id').eq('coach_id', COACH_ID).order('id').range(from, to));
      const hasExtra = !(staffRes.error && isMissingColumn(staffRes.error));
      if (!hasExtra) staffRes = await readAllRows<StaffDbRow>((from, to) => supabase.from('athletes').select('id, name, role').eq('coach_id', COACH_ID).order('id').range(from, to));
      // An empty choice would say that the academy has no coaches, and accepting replaces a trainee's whole set.
      if (staffRes.error) throw staffRes.error;
      const staff: StaffDbRow[] = staffRes.data || [];
      const isCoach = (a: StaffDbRow) => (hasExtra ? canTakeTrainees(a) : isStaffRole(a.role));
      const load = new Map<string, number>();
      try {
        const sets = await coachIdsByTrainee(supabase, undefined, staff.filter(isRosterTrainee).map(a => ({ id: a.id, academy_coach_id: a.academy_coach_id ?? null })), { orThrow: true });
        for (const ids of sets.values()) for (const c of ids) load.set(c, (load.get(c) ?? 0) + 1);
      } catch (err) { unread('coachLoad', err); }
      coaches = staff
        .filter(isCoach)
        .filter(a => isAcademyManager(caller) || a.id === caller.athleteId)
        .map(a => ({ id: String(a.id), name: String(a.name || ''), ...(notRead.has('coachLoad') ? {} : { trainees: load.get(String(a.id)) ?? 0 }) }))
        .sort((a, b) => a.name.localeCompare(b.name));
      packs = await academyPlaces().then((p) => p.packs.filter((b) => isAcademyManager(caller) || !b.coachId || b.coachId === caller.athleteId))
        .catch((err: unknown) => { unread('packs', err); return undefined; });
      // Not read: left out, which the screens take as "several". "false" would let the manager pick one coach only.
      multiCoach = await hasTraineeCoachesTable(supabase, { orThrow: true })
        .catch((err: unknown) => { console.error('candidates: shared coaches table not read:', errorCode(err)); return undefined; });
    }

    // Where to put whoever still waits, and under whom: for whoever runs the academy, who alone may choose it. Something it rests on was not read: left out.
    let onlineCoachId: string | null | undefined;
    if (isAcademyManager(caller)) onlineCoachId = await readAcademySettings().then((s) => s.onlineCoachId)
      .catch((err: unknown) => { console.error('candidates: settings not read, no recommendation:', errorCode(err)); return undefined; });
    const advice = (r: CandidateDbRow) => {
      if (onlineCoachId === undefined || !packs || notRead.has('forms') || r.accepted_at || r.archived_at) return {};
      const d = details[String(r.id)];
      const track = tracksOf(d?.intake, d?.track);
      return { recommendation: recommendPlace({ intake: d?.intake, track: track.staff ?? track.asked, packs, coaches, onlineCoachId }) };
    };

    // The card may offer a move to the U21 track (POST /api/u21/move).
    const u21Moves = mayMoveToU21(caller) && (await u21ContactSwitch(supabase)) === 'on';
    return NextResponse.json({
      candidates: (rows || []).map(r => ({
        ...toCandidate(r),
        ...contactOf(r),
        ...(asked[String(r.id)] ? { askedEmail: asked[String(r.id)] } : {}),
        emails: (emails as Record<string, unknown[]>)[String(r.id)] || [],
        intake: details[String(r.id)]?.intake ?? null,
        coachName: withPack(details[String(r.id)], r),
        coachIds: details[String(r.id)]?.coachIds ?? [],
        // Asked for, set by staff on the card, and in now: three things (place.ts).
        level: { asked: askedLevelOf(details[String(r.id)]?.intake), staff: staffLevelOf(details[String(r.id)]?.intake) },
        track: tracksOf(details[String(r.id)]?.intake, details[String(r.id)]?.track),
        bandId: details[String(r.id)]?.bandId ?? null,
        linkedFromForm: matches[String(r.id)]?.linkedFromForm ?? false,
        clubMatch: matches[String(r.id)]?.clubMatch ?? null,
        ...advice(r),
      })),
      events: await withRecorderNames(supabase, (eventRows || []).filter(e => e.stage !== ASKED_ADDRESS).map(toEvent)),
      me: { canAdmit, isManager: isAcademyManager(caller), athleteId: caller.athleteId ?? null },
      coaches,
      ...(packs ? { packs } : {}),
      multiCoach,
      ...(u21Moves ? { u21Moves } : {}),
      ...(notRead.size ? { notRead: [...notRead] } : {}),
      // Archiving takes the applicant off the app's two waiting lists too (manage-server archivedApplicants); the app says so.
      rejectLeavesQueue: true,
      // The card can change the track and the level, and move an applicant to the club (place-server).
      canPlace: isAcademyManager(caller),
    });
  } catch (error) {
    console.error('candidates GET error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to read the funnel' }, { status: 500 });
  }
}

/**
 * Open a row for somebody who made contact.
 *
 *   { name, email?, phone?, source?, goal?, formFilled?: boolean }
 *
 * `formFilled` stamps the first step at creation, which is the difference between the two
 * doors: somebody who arrived through the registration form has already done step one and
 * belongs in the characterization column, while an Instagram DM typed in by hand is genuinely
 * waiting for the form. Getting that wrong would park every form applicant in a column
 * nobody needs to act on.
 */
export async function POST(request: Request) {
  try {
    const gate = await staffOnly(request);
    if (gate.denied) return gate.denied;

    const body = await request.json().catch(() => ({}));
    const name = String(body?.name || '').trim();
    if (!name) return NextResponse.json({ error: 'A candidate needs a name' }, { status: 400 });
    if (hasStar(body?.email)) return NextResponse.json({ error: STAR_HE, code: 'invalid-email' }, { status: 400 });

    const supabase = createServerClient();
    const { data, error } = await supabase
      .from('academy_candidates')
      .insert({
        name,
        email: String(body?.email || '').trim().toLowerCase() || null,
        phone: String(body?.phone || '').trim() || null,
        source: String(body?.source || '').trim() || 'instagram',
        goal: String(body?.goal || '').trim() || null,
      })
      .select(CANDIDATE_COLUMNS)
      .single();

    if (error) {
      if (isMissingTable(error)) return NextResponse.json(NOT_SET_UP, { status: 503 });
      return NextResponse.json({ error: 'Failed to add the candidate' }, { status: 500 });
    }

    if (body?.formFilled) {
      // Failure here is swallowed on purpose: the candidate row is the thing that had to be
      // created, and losing the first step leaves them one column to the left — visible, and
      // fixable with one tap — where a 500 would lose the person entirely.
      await supabase.from('academy_candidate_events').insert({
        candidate_id: data.id,
        stage: 'form',
        recorded_by: gate.caller!.email,
      });
    }

    return NextResponse.json({ candidate: { ...toCandidate(data), ...contactOf(data) } });
  } catch {
    return NextResponse.json({ error: 'Failed to add the candidate' }, { status: 500 });
  }
}

/**
 * Move somebody along, or take them off the board.
 *
 *   { id, action: 'step',    stage, occurredAt?, note? }
 *   { id, action: 'unstep',  stage }
 *   { id, action: 'edit',    name?, email?, phone?, goal? }
 *   { id, action: 'archive', reason? }
 *   { id, action: 'restore' }
 *   { id, action: 'place',   track?, level? }           → place-server.ts
 *   { id, action: 'to_club' | 'from_club' }             → place-server.ts
 *   { id, action: 'link',    athleteId }
 *   { id, action: 'unlink' }
 *   { id, action: 'invite',  note?, send?, preview? }   → admit-server.ts
 *   { id, action: 'accept',  coachId?, preview? }       → admit-server.ts
 */
export async function PATCH(request: Request) {
  try {
    const gate = await staffOnly(request);
    if (gate.denied) return gate.denied;

    const body = await request.json().catch(() => ({}));
    const id = String(body?.id || '');
    const action = String(body?.action || '');
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

    const supabase = createServerClient();
    const { data: existing, error: readError } = await supabase
      .from('academy_candidates')
      .select('id')
      .eq('id', id)
      .maybeSingle();

    if (readError) {
      if (isMissingTable(readError)) return NextResponse.json(NOT_SET_UP, { status: 503 });
      return NextResponse.json({ error: 'Failed to read the candidate' }, { status: 500 });
    }
    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const touch = { updated_at: new Date().toISOString() };

    if (action === 'invite' || action === 'accept') {
      // Narrower than the rest of the board: a club coach may keep the funnel's notes,
      // but writing to strangers and letting them in is the academy's own staff.
      if (!canAdmitToAcademy(gate.caller!)) {
        return NextResponse.json({ error: 'Only the academy manager or an academy coach can do this' }, { status: 403 });
      }
      // Awaited, so that a read that threw is answered by the catch below.
      return await (action === 'invite'
        ? inviteAction(id, gate.caller!, body)
        : acceptAction(id, gate.caller!, body));
    }

    if (action === 'place') return await placeAction(id, gate.caller!, body);
    if (action === 'to_club') return await toClubAction(id, gate.caller!);
    if (action === 'from_club') return await fromClubAction(id);

    if (action === 'step') {
      const stage = String(body?.stage || '');
      // The stage list is product and lives in the pure module; the table has no CHECK
      // constraint. So this is the one place an unknown key can be refused, and it must be —
      // the reader ignores keys it does not know, so a typo here would be a step that
      // silently never counts.
      if (!STAGE_KEYS.has(stage)) return NextResponse.json({ error: 'Unknown stage' }, { status: 400 });

      // From 'signup' on, a step is something an ACCEPTED trainee did (launch N15). Stamping
      // them on a card nobody accepted dropped it off the board while the athlete stayed
      // unapproved — the applicant was lost. Before the accepted_at column, no check.
      if (stageNeedsAccept(stage)) {
        const { data: card, error: cardErr } = await supabase.from('academy_candidates').select('accepted_at').eq('id', id).maybeSingle();
        if (!cardErr && card && !(card as { accepted_at?: string | null }).accepted_at) {
          return NextResponse.json(
            { error: 'not_accepted', message: 'צריך לקבל את המועמד לאקדמיה לפני השלב הזה' },
            { status: 409 },
          );
        }
      }

      const occurredAt = String(body?.occurredAt || '').trim();
      const when = occurredAt && Number.isFinite(Date.parse(occurredAt))
        ? new Date(occurredAt).toISOString()
        : new Date().toISOString();

      const { error } = await supabase
        .from('academy_candidate_events')
        .upsert(
          {
            candidate_id: id,
            stage,
            occurred_at: when,
            recorded_by: gate.caller!.email,
            note: String(body?.note || '').trim() || null,
          },
          // The unique index is (candidate_id, stage). An upsert rather than an insert
          // because recording a step twice is a coach correcting the date or adding what was
          // said, not an error to shout about.
          { onConflict: 'candidate_id,stage' },
        );
      if (error) {
        if (isMissingTable(error)) return NextResponse.json(NOT_SET_UP, { status: 503 });
        return NextResponse.json({ error: 'Failed to record the step' }, { status: 500 });
      }
      await supabase.from('academy_candidates').update(touch).eq('id', id);
      return NextResponse.json({ ok: true });
    }

    if (action === 'unstep') {
      const stage = String(body?.stage || '');
      if (!STAGE_KEYS.has(stage)) return NextResponse.json({ error: 'Unknown stage' }, { status: 400 });
      const { error } = await supabase
        .from('academy_candidate_events')
        .delete()
        .eq('candidate_id', id)
        .in('stage', keysOfStage(stage));
      if (error) return NextResponse.json({ error: 'Failed to undo the step' }, { status: 500 });
      await supabase.from('academy_candidates').update(touch).eq('id', id);
      return NextResponse.json({ ok: true });
    }

    if (action === 'edit') {
      const patch: Record<string, unknown> = { ...touch };
      if (body?.name !== undefined) {
        const name = String(body.name || '').trim();
        if (!name) return NextResponse.json({ error: 'A candidate needs a name' }, { status: 400 });
        patch.name = name;
      }
      if (hasStar(body?.email)) return NextResponse.json({ error: STAR_HE, code: 'invalid-email' }, { status: 400 });
      if (body?.email !== undefined) patch.email = String(body.email || '').trim().toLowerCase() || null;
      if (body?.phone !== undefined) patch.phone = String(body.phone || '').trim() || null;
      if (body?.goal !== undefined) patch.goal = String(body.goal || '').trim() || null;

      const { data, error } = await supabase
        .from('academy_candidates')
        .update(patch)
        .eq('id', id)
        .select(CANDIDATE_COLUMNS)
        .single();
      if (error) return NextResponse.json({ error: 'Failed to save the candidate' }, { status: 500 });
      return NextResponse.json({ candidate: { ...toCandidate(data), ...contactOf(data) } });
    }

    if (action === 'archive') {
      const { error } = await supabase
        .from('academy_candidates')
        .update({
          ...touch,
          archived_at: new Date().toISOString(),
          archived_reason: String(body?.reason || '').trim() || null,
        })
        .eq('id', id);
      if (error) return NextResponse.json({ error: 'Failed to archive the candidate' }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    if (action === 'restore') {
      // One that was moved to the club comes back with its account and without the club's request.
      const { data: gone, error: goneError } = await supabase.from('academy_candidates').select('archived_reason').eq('id', id).maybeSingle();
      if (goneError) return NextResponse.json({ error: 'Failed to restore the candidate', code: 'internal' }, { status: 500 });
      if ((gone as { archived_reason?: string | null } | null)?.archived_reason === MOVED_REASON) return await fromClubAction(id);
      // Somebody who said no in March and came back in September. The steps they already did
      // are still theirs — which is the whole reason archiving is not deleting.
      const { error } = await supabase
        .from('academy_candidates')
        .update({ ...touch, archived_at: null, archived_reason: null })
        .eq('id', id);
      if (error) return NextResponse.json({ error: 'Failed to restore the candidate', code: 'internal' }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    /**
     * Join the candidate to the athlete they became.
     *
     * This is the seam between the two doors the same human arrives through: staff open the
     * candidate row, the person registers themselves at `/academy-register`, and nothing else
     * in the product connects the two. The later steps of the funnel — watch, test, analysis, band,
     * first plan — are all facts about an ATHLETE, so without this field none of them can ever
     * be derived from data; they can only be hand-stamped by somebody remembering to.
     *
     * It does NOT record the `signup` step. Linking is strong evidence that signing up
     * happened, and stamping it here would still be a second door into one stage — the failure
     * the tests below guard against, where the same candidate lands in different columns
     * depending on which screen recorded them. The card's `בוצע` button is the one door.
     */
    if (action === 'link') {
      const athleteId = String(body?.athleteId || '');
      if (!athleteId) return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });

      // The athlete has to exist. The foreign key would catch it, but as a 500 — and this
      // read is needed anyway, for the form's answers below.
      const { data: athlete, error: athleteError } = await supabase
        .from('athletes')
        .select('id, email, status, academy_intake')
        .eq('id', athleteId)
        .maybeSingle();
      if (athleteError) return NextResponse.json({ error: 'Failed to read the athlete' }, { status: 500 });
      if (!athlete) return NextResponse.json({ error: 'No such athlete' }, { status: 404 });
      const refused = removedAccountRefusal(athlete);
      if (refused) return refused;

      const linked = await linkCard(supabase, id, athlete, touch);
      // Forking somebody's history in two is worse than refusing the link.
      if (linked.result === 'taken') return NextResponse.json({ error: 'That athlete is already linked to a candidate' }, { status: 409 });
      if (linked.result !== 'linked') return NextResponse.json({ error: 'Failed to link the candidate' }, { status: 500 });
      const { removedDuplicate } = linked;

      // Deliberately NOT `is_academy`. The flag opens the Academy tab and changes the watch's
      // pace targets, so a runner would feel a link made during the intro calls. Accept
      // (admit-server) sets it; until then linking only changes the card.
      return NextResponse.json({ ok: true, removedDuplicate });
    }

    /**
     * Take the link back.
     *
     * A mis-link is the most expensive mistake on this board: one stranger's injuries and the
     * coach's private `fit` verdict sitting on somebody else's account. The partial unique
     * index makes it unfixable without this — the right athlete cannot be linked while the
     * wrong one holds the row.
     *
     * It deliberately does NOT clear `is_academy`. Being an academy trainee is not undone by
     * correcting a clerical error, and clearing it would drop a real trainee out of every
     * academy screen as a side effect of fixing an unrelated mistake. The flag has its own
     * door, in the athlete's own settings.
     */
    if (action === 'unlink') {
      const { error } = await supabase
        .from('academy_candidates')
        .update({ ...touch, athlete_id: null })
        .eq('id', id);
      if (error) return NextResponse.json({ error: 'Failed to unlink the candidate' }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    console.error('candidates PATCH error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to update the candidate' }, { status: 500 });
  }
}

/** The stages an accepted trainee does: 'signup' and every one after it. */
function stageNeedsAccept(stage: string): boolean {
  if (stage === 'standing_order') return true;
  const order = STAGES.map((st) => st.key as string);
  const at = order.indexOf(stage);
  return at >= 0 && at >= order.indexOf('signup');
}

/**
 * A step's "who recorded it" as a NAME (launch N34): the column holds the staff account's
 * email, or 'academy-form' for the form's own step, and the card printed either raw.
 * Best-effort: an address nobody matches is dropped rather than shown.
 */
async function withRecorderNames(supabase: ReturnType<typeof createServerClient>, events: CandidateEvent[]): Promise<CandidateEvent[]> {
  const emails = [...new Set(events.map((e) => e.recordedBy).filter((r): r is string => !!r && r.includes('@')))];
  const names = new Map<string, string>();
  if (emails.length) {
    try {
      const { data } = await supabase.from('athletes').select('email, name').in('email', emails);
      for (const r of (data || []) as Array<{ email: string; name: string | null }>) {
        const first = (r.name || '').trim().split(/\s+/)[0];
        if (r.email && first) names.set(r.email.toLowerCase(), first);
      }
    } catch { /* names are a nicety */ }
  }
  return events.map((e) => {
    const by = e.recordedBy || '';
    if (!by) return e;
    if (!by.includes('@')) return { ...e, recordedBy: by === 'academy-form' ? 'טופס' : by };
    return { ...e, recordedBy: names.get(by.toLowerCase()) ?? null };
  });
}
