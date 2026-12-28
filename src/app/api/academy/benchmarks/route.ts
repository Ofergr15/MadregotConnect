import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { mayActFor, resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { staffAthleteScope } from '@/lib/academy/staff-scope';
import { escapeLike } from '@/lib/db/like';
import { isCalendarDate } from '@/lib/calendar-date';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { gateTest2000, publicResultStatus, RECHECK, TEST_2000 } from '@/lib/records/test2000';
import { testKey } from '@/lib/result-approval/rule';
import { decideHeld, settleLater } from '@/lib/result-approval/tables';

export const dynamic = 'force-dynamic';

const TOP_N = 3; // athlete self-submissions that would rank in the top-N need approval.

// With `club_result_approval` (off) the 2000 m follows the club's rule instead (lib/records/test2000): whoever enters it, a
// result that would be in the top 10 waits, and only an admin decides. Coaches see it neither on the board nor in the queue.
const CHANGED_HE = 'התוצאה השתנתה או שכבר טופלה. אפשר לטעון מחדש ולבדוק.';
const NOT_REJECTED_HE = 'התוצאה לא נדחתה, אין מה להחזיר.';
const RULE_DECIDED_HE = 'התוצאה הזאת נמצאת במסך אישור התוצאות, ושם מחליטים עליה או פותחים אותה מחדש.';
const unavailable = () => NextResponse.json({ error: 'Results are not available right now', code: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });

// Try to link a result to a registered athlete by exact (trimmed) name match.
async function resolveAthleteId(supabase: any, name: string): Promise<string | null> {
  const trimmed = (name || '').trim();
  if (!trimmed) return null;
  const { data, error } = await supabase
    .from('athletes').select('id, name').eq('coach_id', COACH_ID).ilike('name', escapeLike(trimmed));
  if (error) throw error;
  // `%`, `_` and `*` in a typed name are wildcards to the query: the name itself decides.
  return ((data ?? []) as Array<{ id: string; name: string | null }>).find((a) => sameName(a.name, trimmed))?.id ?? null;
}

type Db = ReturnType<typeof createServerClient>;

/** The caller's own row: the only runner a runner may post a result for, under its own name. */
async function ownAthlete(supabase: Db, athleteId: string | null | undefined): Promise<{ id: string; name: string } | null> {
  if (!athleteId) return null;
  const { data, error } = await supabase.from('athletes').select('id, name').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
  if (error) throw error;
  return data?.id && data?.name ? { id: String(data.id), name: String(data.name).trim() } : null;
}

/**
 * Would this time take one of the approved top-N places of the test (another result than `exceptId`),
 * on the board the submitter sees? GET ranks only the rows the viewer may see, so a youth or a test
 * account in the top N must not let a member's time onto their own podium unapproved. A tie with the
 * last place counts as a place.
 */
async function wouldRankTop(supabase: Db, caller: VerifiedCaller, test: string, timeSeconds: number, exceptId?: string): Promise<boolean> {
  const [{ data: top, error }, vis] = await Promise.all([
    supabase
      .from('benchmark_results')
      .select('id, athlete_id, time_seconds, submitted_by')
      .eq('coach_id', COACH_ID).eq('test_name', test).eq('status', 'approved')
      .order('time_seconds', { ascending: true })
      .limit(500),
    callerVisibility(supabase, { athleteId: caller.athleteId, isStaff: caller.isStaff || caller.isSuperUser }),
  ]);
  if (error) throw error;
  // The board that runner sees: a result follows its runner and whoever submitted it, and one with no account is on
  // the club board only (not in a closed world, but their own). Counting a result they don't see would let a time into
  // their top 3 unapproved. With the board's own rule looser than this, the count only asks more often.
  const me = caller.athleteId;
  const submitterSeen = (r: { submitted_by: string | null }) => !r.submitted_by || r.submitted_by === me || vis.sees(String(r.submitted_by));
  const others = ((top || []) as Array<{ id: string; athlete_id: string | null; time_seconds: number; submitted_by: string | null }>)
    .filter((r) => String(r.id) !== exceptId)
    .filter((r) => (r.athlete_id
      ? (r.athlete_id === me || vis.sees(String(r.athlete_id))) && submitterSeen(r)
      : (!!r.submitted_by && r.submitted_by === me) || (!vis.scope && submitterSeen(r))))
    .slice(0, TOP_N);
  if (others.length < TOP_N) return true;
  return timeSeconds <= Number(others[others.length - 1].time_seconds);
}

/** Seconds from the body: a number, or a string of digits, more than 0 and under a day. */
const MAX_SECONDS = 24 * 3600;
function parseSeconds(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 && n < MAX_SECONDS ? n : null;
}

const sameName = (a: string | null | undefined, b: string | null | undefined) =>
  (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();

interface BoardRow { id: string; test_name: string; athlete_id: string | null; athlete_name: string | null; status: string | null }

interface ExistingResult {
  athlete_id: string | null;
  athlete_name: string | null;
  status: string | null;
  submitted_by: string | null;
  submitted_at: string | null;
  time_seconds?: number | null;
  notes?: string | null;
  recorded_on?: string | null;
  test_name?: string | null;
}

/**
 * GET /api/academy/benchmarks?test=&athleteId=&name=&status=
 * status defaults to 'approved' (the club board). Pass status=pending for the admin
 * queue, or status=all. Rank is computed over APPROVED results only.
 *
 * Members only (2026-12-02, docs/security/unauthenticated-writes-2026-12-02.md): the
 * approved board names every runner with their time, notes and athlete id, and was
 * readable with no session at all. Every caller (ProfileBest, AcademyResults, native)
 * is signed in.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const test = searchParams.get('test');
    const athleteId = searchParams.get('athleteId');
    const name = searchParams.get('name');
    const status = searchParams.get('status') || 'approved';

    const verified = await resolveVerifiedCaller(request);
    if (verified.denied) return verified.denied;

    const supabase = createServerClient();

    // 'approved' is the club board: every verified member. Anything else — the pending
    // queue, or 'all' — names people whose result nobody has vetted yet, so it is
    // staff's, plus the athlete asking for their OWN (ProfileBest shows a runner
    // their submission waiting for approval). "Own" is checked against the session:
    // an athleteId equal to the caller's, or a name equal to the caller's own name.
    // The unvetted queue is scoped like every club-wide staff list (launch BL9 / N8d): an
    // academy coach sees their own trainees' results, a manager the academy's.
    let scope: Set<string> | null = null;
    let ownOnly = false;   // a runner reading their own unvetted results: only rows that are theirs
    let ownName: string | null = null;
    if (status !== 'approved') {
      const { caller } = verified;
      if (caller.isStaff && !caller.isSuperUser) scope = await staffAthleteScope(supabase, caller, { orThrow: true });
      if (!caller.isSuperUser && !caller.isStaff) {
        let self = !!caller.athleteId && !!athleteId && athleteId === caller.athleteId;
        if (!self && !athleteId && name && caller.athleteId) {
          const { data: me } = await supabase
            .from('athletes').select('name').eq('id', caller.athleteId).maybeSingle();
          const own = String((me as { name?: string | null } | null)?.name || '').trim().toLowerCase();
          self = !!own && own === name.trim().toLowerCase();
          if (self) ownName = own;
        }
        if (!self) return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
        ownOnly = true;
      }
    }
    let q = supabase
      .from('benchmark_results')
      .select('id, test_name, athlete_name, athlete_id, time_seconds, notes, recorded_on, status, submitted_by, submitted_at')
      .eq('coach_id', COACH_ID)
      .order('time_seconds', { ascending: true });
    if (test) q = q.eq('test_name', test);

    const gateRead = gateTest2000(supabase, { readOnly: !!verified.caller.viewingAsBy });
    let { data, error } = await q;
    // No table yet is an empty board; a board that could not be read is an error, not an empty one.
    if (isMissingTable(error)) return NextResponse.json({ tests: [], results: [] });
    if (error && !isMissingColumn(error)) throw error;
    if (error) {
      // Column `status` may not be migrated yet → retry without it (all treated approved).
      const retry = await supabase
        .from('benchmark_results')
        .select('id, test_name, athlete_name, athlete_id, time_seconds, notes, recorded_on')
        .eq('coach_id', COACH_ID)
        .order('time_seconds', { ascending: true });
      if (retry.error) throw retry.error;
      data = (retry.data || []).map((r: any) => ({ ...r, status: 'approved' }));
    }
    const gate = await gateRead;
    if (gate.mode === 'unknown') return unavailable();
    // Results the rule turned down: an admin reopens them on Ofer's approvals screen, so the staff list of
    // rejected results (with its 'back to approval' button) leaves them out.
    const ruleRejected = new Set<string>();
    if (gate.mode === 'on') {
      settleLater(gate);
      const isAdmin = isAdminCaller(verified.caller);
      const isStaffViewer = verified.caller.isStaff || verified.caller.isSuperUser;
      const isOwn = (r: BoardRow) => (r.athlete_id ? r.athlete_id === verified.caller.athleteId : !!ownName && sameName(r.athlete_name, ownName));
      data = ((data || []) as BoardRow[]).flatMap((r) => {
        const now = r.test_name === TEST_2000 ? gate.statusOf(String(r.id)) : null;
        if (!now) return [r];
        if (now === 'rejected') ruleRejected.add(String(r.id));
        // A rejected result that came back and that the rule doesn't hold waits for a coach: staff see it in the queue.
        const forCoach = now === 'pending' && !gate.heldByRule(String(r.id)) && isStaffViewer;
        return now === 'approved' || isAdmin || isOwn(r) || forCoach ? [{ ...r, status: now }] : [];
      }) as unknown as typeof data;
    }
    // RECHECK leaves the server as what it is to every reader: a pending result.
    data = ((data || []) as BoardRow[]).map((r) => (r.status === RECHECK ? { ...r, status: 'pending' } : r)) as unknown as typeof data;

    // Y6: the club board through the one visibility gate, before the ranks, so an adult's board has no
    // U21 youth (and no gap in the numbers) and a youth's has only themselves. Staff: everyone.
    const vis = await callerVisibility(supabase, { athleteId: verified.caller.athleteId, isStaff: verified.caller.isStaff || verified.caller.isSuperUser });
    // Who may see a result, for anyone but staff (vis sees everyone for staff):
    // - A linked result follows its runner, as everywhere (callerVisibility).
    // - It also follows whoever submitted it: a youth or a test account may type a real member's name,
    //   and the row is then linked to that member, but a hidden person wrote it.
    // - A result with no account (a guest a coach entered) is on the club board, not in a closed world:
    //   a test account or a youth sees only the name-only results they submitted themselves.
    // - A name-only result submitted by someone hidden from the caller is hidden like their own rows.
    // This rests on `vis.scope` being set for a closed-world caller, the fail-closed "only me" answer of
    // a failed roster or youth read included. One exception is older than this board: a failed read of
    // the test-account ids gives the reviewer account `scope: null` on every callerVisibility route.
    // A test with only name-only results drops out of a closed-world caller's `tests` too.
    const me = verified.caller.athleteId;
    const isStaffCaller = verified.caller.isStaff || verified.caller.isSuperUser;
    const submitterSeen = (r: { submitted_by?: string | null }) => !r.submitted_by || r.submitted_by === me || vis.sees(String(r.submitted_by));
    const visible = ((data || []) as any[]).filter((r) => {
      // Also on the caller's own row: a hidden person may have linked a result to them.
      if (r.athlete_id) return (r.athlete_id === me || vis.sees(String(r.athlete_id))) && submitterSeen(r);
      if (r.submitted_by && r.submitted_by === me) return true;
      return !vis.scope && submitterSeen(r);
    });
    // Who submitted a result is the submitter's own business and staff's: nobody else gets that id.
    const rows = isStaffCaller ? visible : visible.map((r) => (r.submitted_by && r.submitted_by !== me ? { ...r, submitted_by: null } : r));

    // Rank within each test over APPROVED results only (pending don't take a slot yet).
    const rankByTest: Record<string, number> = {};
    const ranked = rows.map((r) => {
      let rank: number | null = null;
      if (r.status === 'approved') {
        rankByTest[r.test_name] = (rankByTest[r.test_name] || 0) + 1;
        rank = rankByTest[r.test_name];
      }
      return { ...r, rank };
    });

    let results = ranked;
    // The runner's own that an admin turned down stays with their results, with no place.
    const mine = (r: Pick<BoardRow, 'status' | 'athlete_id'>) => status === 'approved' && r.status === 'rejected' && !!athleteId && r.athlete_id === verified.caller.athleteId;
    if (status !== 'all') results = results.filter((r) => r.status === status || mine(r));
    // Approved rows are the public board; only what is not approved is narrowed.
    if (scope) results = results.filter((r) => r.status === 'approved' || (!!r.athlete_id && scope!.has(r.athlete_id)));
    // Asked by name, a namesake's unvetted row would match too: a runner gets only their own.
    const ownId = verified.caller.athleteId;
    if (ownOnly) results = results.filter((r) => r.status === 'approved' || (!!ownId && (r.athlete_id === ownId || r.submitted_by === ownId)));
    if (status === 'rejected' && !ownOnly) results = results.filter((r) => !ruleRejected.has(String(r.id)));
    if (athleteId) results = results.filter((r) => r.athlete_id === athleteId);
    else if (name) results = results.filter((r) => (r.athlete_name || '').trim().toLowerCase() === name.trim().toLowerCase());

    const tests = Array.from(new Set(ranked.filter(r => r.status === 'approved').map((r) => r.test_name)));
    return NextResponse.json({ tests, results });
  } catch (error: any) {
    console.error('Benchmarks GET error:', error);
    return NextResponse.json(internalErrorBody('Failed to load results'), { status: 500 });
  }
}

/**
 * POST /api/academy/benchmarks
 * Body: { id?, testName, athleteName, timeSeconds, notes?, recordedOn?, athleteId?, submittedBy? }
 * - Coach entry (no submittedBy): status 'approved'.
 * - A plain runner's self-submit (submittedBy set), or their changed time on an edit: 'pending'
 *   if it would take a top-3 place on the board they see (a tie counts), else 'approved'. Staff
 *   entering a runner's time (submittedBy set from a profile) are approved.
 * - athleteName / testName short text, timeSeconds seconds > 0 and < 24 h, notes ≤ 500 characters,
 *   recordedOn a YYYY-MM-DD date, athleteId / submittedBy text: 400 otherwise.
 * - An edit (id) corrects the result and nothing else (R26-03): its runner stays unless the
 *   name is new or staff send an athleteId, its status stays (approving is PATCH), and so
 *   does who submitted it, unless the edit hands the result to another runner. Staff edit the
 *   results they may approve and delete; their own result they correct like every runner does,
 *   which never changes whose it is or the name on the board.
 */
export async function POST(request: Request) {
  try {
    // Identity from the verified session. It used to come from `x-user-email`,
    // so forging one header let anyone post a fake club record under someone
    // else's name, or overwrite an existing one.
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;

    const body = await request.json();
    const { id, testName, athleteName, timeSeconds, notes, recordedOn, athleteId, submittedBy } = body;
    if (typeof athleteName !== 'string' || !athleteName.trim() || timeSeconds == null) {
      return NextResponse.json({ error: 'athleteName and timeSeconds are required' }, { status: 400 });
    }
    if (athleteName.length > 120 || (testName != null && (typeof testName !== 'string' || testName.length > 100))) {
      return NextResponse.json({ error: 'athleteName or testName is not a short text', code: 'bad_request' }, { status: 400 });
    }
    const badText = (v: unknown, max: number) => v != null && v !== '' && (typeof v !== 'string' || v.length > max);
    if (badText(notes, 500) || badText(athleteId, 64) || badText(submittedBy, 64)
      || (recordedOn != null && recordedOn !== '' && !isCalendarDate(recordedOn))) {
      return NextResponse.json({ error: 'notes, recordedOn, athleteId or submittedBy is not valid', code: 'bad_request' }, { status: 400 });
    }
    const seconds = parseSeconds(timeSeconds);
    if (seconds === null) {
      return NextResponse.json({ error: 'timeSeconds must be a positive number of seconds under a day', code: 'bad_request' }, { status: 400 });
    }
    // A runner (no staff role at all): what the approval rules below are about.
    const plainRunner = !caller.isSuperUser && !caller.isStaff;
    let test: string = testName || '2000m';
    const supabase = createServerClient();

    let existing: ExistingResult | null = null;
    let asRunner = false;   // an edit with a runner's rights: the result stays whose it is
    if (id) {
      // Editing an existing result: only staff, or the athlete/original
      // submitter it already belongs to, may overwrite it.
      const { data, error } = await supabase
        .from('benchmark_results')
        .select('athlete_id, athlete_name, status, submitted_by, submitted_at, time_seconds, test_name, notes, recorded_on')
        .eq('id', id)
        .eq('coach_id', COACH_ID)
        .maybeSingle();
      if (error) throw error;
      existing = data as ExistingResult | null;
      const owner = existing?.submitted_by || existing?.athlete_id || null;
      // A runner corrects only a result that is linked to their own account: one they once
      // submitted for someone else, or under a name with no account, is for staff to correct.
      const ownerOk = plainRunner
        ? !!existing?.athlete_id && existing.athlete_id === caller.athleteId
        : !!owner && mayActFor(caller, owner);
      if (!ownerOk && !caller.isSuperUser && !caller.isStaff) {
        return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      }
      if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
      asRunner = plainRunner;
      if (!asRunner) {
        // Only a result inside the caller's scope, as approve and delete (launch BL9 / N8d).
        const refused = await refuseOutOfScope(supabase, caller, String(id));
        asRunner = !!refused && !!owner && owner === caller.athleteId;
        if (refused && !asRunner) return refused;
      }
    } else if (submittedBy) {
      // Self-submission: the submitter must be reporting their own result.
      if (!mayActFor(caller, submittedBy)) {
        return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      }
    } else if (!caller.isSuperUser && !caller.isStaff) {
      // Plain coach entry (no submittedBy): staff only.
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    // Whose result it is. On an edit only staff may move it to another runner, and a runner's
    // own submission is always their own, under the name on their own row.
    const selfSubmit = !id && !!submittedBy && !caller.isSuperUser && !caller.isStaff;
    let linkedId: string | null;
    let boardName: string = athleteName.trim();
    if (selfSubmit) {
      const self = await ownAthlete(supabase, caller.athleteId);
      if (!self) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
      linkedId = self.id;
      boardName = self.name;
    }
    else if (existing && asRunner) linkedId = existing.athlete_id;
    else if (athleteId !== undefined) linkedId = athleteId;
    else if (existing && sameName(existing.athlete_name, athleteName)) linkedId = existing.athlete_id;
    else linkedId = await resolveAthleteId(supabase, athleteName);

    // Decide status.
    let status = 'approved';
    if (submittedBy && !id && plainRunner) {
      // A runner's time that would land in the approved top 3 waits for staff. Staff entering a
      // runner's time from a profile (ProfileBest sends submittedBy) are not asked to approve themselves.
      status = (await wouldRankTop(supabase, caller, test, seconds)) ? 'pending' : 'approved';
    }

    let submission = { submitted_by: submittedBy || null, submitted_at: submittedBy ? new Date().toISOString() : null };
    if (existing) {
      status = existing.status || 'approved';
      // The test a result is for: a runner cannot move theirs to another test's board, and an edit
      // that names no test keeps the one it had.
      test = (asRunner ? existing.test_name : testName || existing.test_name) || test;
      // RECHECK is for the 2000 m only: moved to another test, it is an ordinary pending result.
      if (status === RECHECK && test !== TEST_2000) status = 'pending';
      // A plain runner's changed time that lands in the approved top 3 (a new place there, or a
      // place they already had) waits for approval like a new submission does: the top 3 shows only
      // what staff approved. So does a changed note on a result that holds a top-3 place, since the
      // note shows on the members' board beside it. Staff, academy coaches included, correct without it.
      const noteChanged = (notes || null) !== (existing.notes || null);
      const timeChanged = seconds !== Number(existing.time_seconds);
      if (plainRunner && status === 'approved' && (timeChanged || noteChanged)
        && (await wouldRankTop(supabase, caller, test, seconds, String(id)))) status = 'pending';
      // A rejected result a runner corrects goes back to the queue: staff look at it again. Sent back
      // as it was, it stays rejected (a runner can't put it back in the queue unchanged).
      const dateChanged = (recordedOn || null) !== (existing.recorded_on || null);
      // A 2000 m one comes back as RECHECK: with the approval rule on, a coach looks at it again too (Ofer, 27.12).
      if (asRunner && status === 'rejected' && (timeChanged || noteChanged || dateChanged)) status = test === TEST_2000 ? RECHECK : 'pending';
      // The submitter may correct their own result, so it must not follow the row to another runner.
      // A new name nobody has is another runner too, also when no account was linked before.
      const handedOver = !asRunner && linkedId !== existing.submitted_by
        && (linkedId !== existing.athlete_id || !sameName(existing.athlete_name, athleteName));
      submission = handedOver
        ? { submitted_by: null, submitted_at: null }
        : { submitted_by: existing.submitted_by, submitted_at: existing.submitted_at };
    }

    // A runner's correction keeps the name on the board; a result with none takes their own row's.
    if (asRunner && !existing?.athlete_name?.trim()) {
      const self = await ownAthlete(supabase, caller.athleteId);
      if (self) boardName = self.name;
    }
    const row: Record<string, any> = {
      coach_id: COACH_ID,
      test_name: test,
      athlete_name: (asRunner && existing?.athlete_name) || boardName,
      time_seconds: seconds,
      notes: notes || null,
      recorded_on: recordedOn || null,
      athlete_id: linkedId,
      status,
      ...submission,
    };

    // Read before an edit: what stood there when the switch went on is approved at the time it had then. Before the
    // withdrawal too, so a first-day approval this read writes is withdrawn with the rest.
    const before = test === TEST_2000 && id ? await gateTest2000(supabase) : null;
    // A 2000 m result going back to the queue: an earlier decision of Ofer's rule (an approval of the old note, or one a
    // reject missed) would otherwise keep it on the board approved, and settle would write 'approved' back over it.
    // Before the update: if the update then fails or is refused below, the result waits for an admin (hidden, never approved).
    const waits = (v: string | null | undefined) => v === 'pending' || v === RECHECK;
    // A result that came back and is changed again: an admin's approval was of the time before, so it is asked about anew.
    const changedAgain = existing?.status === RECHECK && (Number(timeSeconds) !== Number(existing.time_seconds)
      || (notes || null) !== (existing.notes || null) || (recordedOn || null) !== (existing.recorded_on || null));
    if (test === TEST_2000 && existing && ((waits(status) && !waits(existing.status)) || changedAgain)) {
      await withdrawRuleDecision(supabase, String(id), caller.athleteId);
    }
    if (id) {
      // The status read above is the one this edit was decided on: a decision that landed since (a reject, an
      // approval) stands, and the edit is refused rather than written over it.
      let upd = supabase.from('benchmark_results').update(row).eq('id', id).eq('coach_id', COACH_ID);
      if (existing?.status) upd = upd.eq('status', existing.status);
      const { data, error } = await upd.select().maybeSingle();
      if (error) throw error;
      if (!data) return NextResponse.json({ error: CHANGED_HE, code: 'changed' }, { status: 400 });
      const now = await afterEntry(supabase, caller, data, before?.seconds.get(String(id)) !== Number(timeSeconds));
      return NextResponse.json({ result: { ...data, status: now ?? publicResultStatus(data.status) }, pending: publicResultStatus(now ?? status) === 'pending' });
    }
    const { data, error } = await supabase.from('benchmark_results').insert(row).select().single();
    if (error) throw error;
    const now = await afterEntry(supabase, caller, data, true);
    return NextResponse.json({ result: now ? { ...data, status: now } : data, pending: (now ?? status) === 'pending' }, { status: 201 });
  } catch (error: any) {
    console.error('Benchmarks POST error:', error);
    return NextResponse.json(internalErrorBody('Failed to save result'), { status: 500 });
  }
}

/**
 * Withdraw what Ofer's rule decided about a 2000 m result staff rejected outside it, so a correction or a restore is asked
 * about again instead of finding an old approval. Approved and waiting only: an admin's "no" stands. Nothing to do
 * before 468 is run. Throws when a decision could not be withdrawn, so nothing goes on as if it had been.
 */
async function withdrawRuleDecision(supabase: ReturnType<typeof createServerClient>, id: string, by: string | null): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const found = await supabase.from('result_approvals').select('id, version, status, seconds')
      .eq('table_key', 'test2000').eq('result_key', testKey(id)).in('status', ['approved', 'waiting']);
    if (found.error) { if (isMissingTable(found.error)) return; throw found.error; }
    const open = (found.data || []) as Array<{ id: string; version: number; status: string; seconds: number }>;
    if (!open.length) return;
    let missed = false;
    for (const d of open) {
      const w = await supabase.from('result_approvals').update({ status: 'withdrawn', version: d.version + 1, updated_at: new Date().toISOString() })
        .eq('id', d.id).eq('version', d.version).select('id');
      if (w.error) throw w.error;
      if (!(w.data || []).length) { missed = true; continue; }   // changed meanwhile: read again
      await supabase.from('result_approval_events').insert({ approval_id: d.id, action: 'withdrawn', seconds: d.seconds, by_athlete: by })
        .then(({ error: e }) => { if (e) console.error('[benchmarks] withdrawal not logged', e.code); });
    }
    if (!missed) return;
  }
  throw new Error('result approval changed while it was withdrawn');
}

/**
 * A 2000 m time was entered or corrected. Under the approval rule: an admin's word about somebody else's time is the approval,
 * the rest is asked about. A slow result that came back from a rejection (RECHECK) is not held by the rule, so an admin's
 * typed correction leaves it waiting for a coach's approve like any staff edit; a held one is approved here. Returns what it counts as now; null when the rule does not cover it, or could not be asked.
 */
async function afterEntry(supabase: ReturnType<typeof createServerClient>, caller: VerifiedCaller, row: BoardRow | null, typed: boolean): Promise<string | null> {
  if (!row || row.test_name !== TEST_2000) return null;
  let gate = await gateTest2000(supabase);
  if (gate.mode !== 'on') return null;
  const id = String(row.id);
  if (typed && gate.heldByRule(id) && gate.statusOf(id) === 'pending' && isAdminCaller(caller) && row.athlete_id !== caller.athleteId
    && (await decideHeld(supabase, gate, testKey(id), 'approve', caller.athleteId))) gate = await gateTest2000(supabase);
  settleLater(gate);
  return gate.mode === 'on' ? gate.statusOf(id) : null;
}

/**
 * PATCH /api/academy/benchmarks — approve or reject a pending result, or restore a rejected one to
 * the queue. Body: { id, action: 'approve' | 'reject' | 'restore', seenSeconds? }. A rejected result
 * is kept (status 'rejected'), off the board.
 * seenSeconds is the time staff were shown; if the result's time changed since, 400 'changed' and
 * nothing is done. A seenSeconds that isn't a time is 400.
 */
export async function PATCH(request: Request) {
  try {
    const { id, action, seenSeconds } = await request.json();
    if (!id || !['approve', 'reject', 'restore'].includes(action)) {
      return NextResponse.json({ error: 'id and action (approve|reject|restore) required' }, { status: 400 });
    }
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    const supabase = createServerClient();
    // Only a result inside the caller's scope (launch BL9 / N8d).
    const refused = await refuseOutOfScope(supabase, caller, String(id));
    if (refused) return refused;
    // The time staff were shown (optional, the web sends it): a runner may still change a pending
    // result, and a decision is about the time that was seen. Changed since → 400, nothing done.
    const seen = seenSeconds == null ? null : parseSeconds(seenSeconds);
    if (seenSeconds != null && seen === null) {
      return NextResponse.json({ error: 'seenSeconds must be a time in seconds', code: 'bad_request' }, { status: 400 });
    }
    const gate = await gateTest2000(supabase);
    if (gate.mode === 'unknown') return unavailable();
    // Under `club_result_approval` a 2000 m result the rule holds is decided by an admin, Ofer's flow: a
    // rejection there is a decision about the result (result_approvals), nothing in this table changes.
    // Everything else (the switch off, another test, a result the rule doesn't hold) goes on below.
    const held = gate.mode === 'on' && gate.heldByRule(String(id)) ? gate.statusOf(String(id)) : null;
    if (held && held !== 'approved') {
      if (!isAdminCaller(caller)) return NextResponse.json({ error: 'Admin access required', code: 'forbidden' }, { status: 403 });
      const { data: row, error } = await supabase.from('benchmark_results').select('athlete_id').eq('id', id).eq('coach_id', COACH_ID).maybeSingle();
      if (error) throw error;
      // Nobody decides about their own result here; the list of waiting results knows whether there is another admin.
      if (row?.athlete_id && row.athlete_id === caller.athleteId) return NextResponse.json({ error: 'Your own result', code: 'own_result' }, { status: 403 });
      // Reopening a result the rule turned down is done on the approvals screen, not here.
      if (action === 'restore') return NextResponse.json({ error: RULE_DECIDED_HE, code: 'not_rejected' }, { status: 400 });
      // The time staff were shown, checked before anything is decided: the same 400 'changed' as below.
      if (seen !== null && gate.seconds.get(String(id)) !== seen) return NextResponse.json({ error: CHANGED_HE, code: 'changed' }, { status: 400 });
      // 400 and not 409: the installed apps show the sentence of a 400, and read every 409 here as a name that is taken.
      if (held === 'rejected' || !(await decideHeld(supabase, gate, testKey(String(id)), action, caller.athleteId))) {
        return NextResponse.json({ error: CHANGED_HE, code: 'changed' }, { status: 400 });
      }
      // Turned down is a decision and not a deletion: the time stays the runner's own.
      if (action === 'reject') return NextResponse.json({ success: true, rejected: true });
    }
    if (action === 'reject') {
      // A rejected result stays stored as 'rejected', so a mistake can be undone ('restore'). It is
      // not on the board, takes no place and counts nowhere: every reader counts 'approved' only, or
      // leaves 'rejected' out. A runner may still send a new result, or correct this one (it goes
      // back to the queue). DELETE still removes a result for good.
      let rej = supabase.from('benchmark_results').update({ status: 'rejected' }).eq('id', id).eq('coach_id', COACH_ID);
      if (seen !== null) rej = rej.eq('time_seconds', seen);
      const { data, error } = await rej.select('id, test_name');
      if (error) throw error;
      if (seen !== null && !(data || []).length) return NextResponse.json({ error: CHANGED_HE, code: 'changed' }, { status: 400 });
      // A 2000 m result may carry an earlier approval from Ofer's rule (the first day approves what stood there). Left as
      // it was, a correction or a restore would find it still approved and put it back on the board with nobody asked.
      // Withdrawn, the rule asks again. Done whatever the switch says; nothing to do before 468 is run.
      // A throw here answers 500 on purpose, although the result is already rejected: the reject did not finish, and a
      // restore or a correction withdraws again before the result can be anybody's to approve.
      if ((data || []).some((r: { test_name?: string }) => r.test_name === TEST_2000)) await withdrawRuleDecision(supabase, String(id), caller.athleteId);
      return NextResponse.json({ success: true, rejected: true });
    }
    if (action === 'restore') {
      // Only a rejected result: checked first, so a restore sent for any other result withdraws nothing.
      const { data: was, error: wasErr } = await supabase.from('benchmark_results').select('id, test_name')
        .eq('id', id).eq('coach_id', COACH_ID).eq('status', 'rejected').maybeSingle();
      if (wasErr) throw wasErr;
      if (!was) return NextResponse.json({ error: NOT_REJECTED_HE, code: 'not_rejected' }, { status: 400 });
      // A missed withdrawal at the reject is caught here, before the result is anybody's to approve again.
      // Safe while the row is still rejected: a rejected result is on none of the rule's tables.
      if (was.test_name === TEST_2000) await withdrawRuleDecision(supabase, String(id), caller.athleteId);
      // Undo a rejection: the result waits for a decision again. Only a rejected result; no seenSeconds
      // check, since the status guard already refuses one the runner has corrected since (now pending).
      // A 2000 m result comes back as RECHECK: with the approval rule on, a coach approves it before it shows (Ofer, 27.12).
      const { data, error } = await supabase.from('benchmark_results').update({ status: was.test_name === TEST_2000 ? RECHECK : 'pending' })
        .eq('id', id).eq('coach_id', COACH_ID).eq('status', 'rejected').select().maybeSingle();
      if (error) throw error;
      if (!data) return NextResponse.json({ error: NOT_REJECTED_HE, code: 'not_rejected' }, { status: 400 });
      return NextResponse.json({ result: { ...data, status: publicResultStatus(data.status) } });
    }
    // A rejected result is not approved straight away: it goes back to the queue first ('restore').
    let upd = supabase.from('benchmark_results').update({ status: 'approved' }).eq('id', id).eq('coach_id', COACH_ID).neq('status', 'rejected');
    if (seen !== null) upd = upd.eq('time_seconds', seen);
    const { data, error } = await upd.select().maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: CHANGED_HE, code: 'changed' }, { status: 400 });
    return NextResponse.json({ result: data });
  } catch (error: any) {
    console.error('Benchmarks PATCH error:', error);
    return NextResponse.json(internalErrorBody('Failed to update result'), { status: 500 });
  }
}

/** DELETE /api/academy/benchmarks?id=xxx */
export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    const supabase = createServerClient();
    // Only a result inside the caller's scope (launch BL9 / N8d).
    const refused = await refuseOutOfScope(supabase, caller, String(id));
    if (refused) return refused;
    const { error } = await supabase.from('benchmark_results').delete().eq('id', id).eq('coach_id', COACH_ID);
    if (error) throw error;
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Benchmarks DELETE error:', error);
    return NextResponse.json(internalErrorBody('Failed to delete result'), { status: 500 });
  }
}

/** 403 unless the result's athlete is the caller's to manage (staff-scope.ts). */
async function refuseOutOfScope(
  supabase: ReturnType<typeof createServerClient>,
  caller: Parameters<typeof staffAthleteScope>[1],
  id: string,
): Promise<Response | null> {
  const scope = await staffAthleteScope(supabase, caller, { orThrow: true });
  if (!scope) return null;
  const { data, error } = await supabase.from('benchmark_results').select('athlete_id').eq('id', id).eq('coach_id', COACH_ID).maybeSingle();
  if (error) throw error;
  const owner = (data as { athlete_id?: string | null } | null)?.athlete_id ?? null;
  if (owner && scope.has(owner)) return null;
  return NextResponse.json({ error: 'Not your trainee' }, { status: 403 });
}
