import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { mayActFor, resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { staffAthleteScope } from '@/lib/academy/staff-scope';
import { escapeLike } from '@/lib/db/like';
import { internalErrorBody } from '@/lib/api-error';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { errorCode } from '@/lib/errors/swallowed';
import { isAdminCaller } from '@/lib/auth/require-admin';
import { gateTest2000, TEST_2000 } from '@/lib/records/test2000';
import { testKey } from '@/lib/result-approval/rule';
import { decideHeld, settleLater } from '@/lib/result-approval/tables';

export const dynamic = 'force-dynamic';

const TOP_N = 3; // athlete self-submissions that would rank in the top-N need approval.

// With `club_result_approval` (off) the 2000 m follows the club's rule instead (lib/records/test2000): whoever enters it, a
// result that would be in the top 10 waits, and only an admin decides. Coaches see it neither on the board nor in the queue.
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

const sameName = (a: string | null | undefined, b: string | null | undefined) =>
  (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();

interface BoardRow { id: string; test_name: string; athlete_id: string | null; athlete_name: string | null; status: string | null }

interface ExistingResult {
  athlete_id: string | null;
  athlete_name: string | null;
  status: string | null;
  submitted_by: string | null;
  submitted_at: string | null;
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
    if (gate.mode === 'on') {
      settleLater(gate);
      const isAdmin = isAdminCaller(verified.caller);
      const isOwn = (r: BoardRow) => (r.athlete_id ? r.athlete_id === verified.caller.athleteId : !!ownName && sameName(r.athlete_name, ownName));
      data = ((data || []) as BoardRow[]).flatMap((r) => {
        const now = r.test_name === TEST_2000 ? gate.statusOf(String(r.id)) : null;
        if (!now) return [r];
        return now === 'approved' || isAdmin || isOwn(r) ? [{ ...r, status: now }] : [];
      }) as unknown as typeof data;
    }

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
    if (athleteId) results = results.filter((r) => r.athlete_id === athleteId);
    else if (name) results = results.filter((r) => (r.athlete_name || '').trim().toLowerCase() === name.trim().toLowerCase());

    const tests = Array.from(new Set(ranked.filter(r => r.status === 'approved').map((r) => r.test_name)));
    return NextResponse.json({ tests, results });
  } catch (error: any) {
    console.error('Benchmarks GET error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to load results'), { status: 500 });
  }
}

/**
 * POST /api/academy/benchmarks
 * Body: { id?, testName, athleteName, timeSeconds, notes?, recordedOn?, athleteId?, submittedBy? }
 * - Coach entry (no submittedBy): status 'approved'.
 * - Athlete self-submit (submittedBy set): 'pending' if it would rank in the top-3
 *   of that test, else 'approved'.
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
    if (!athleteName || timeSeconds == null) {
      return NextResponse.json({ error: 'athleteName and timeSeconds are required' }, { status: 400 });
    }
    const test = testName || '2000m';
    const supabase = createServerClient();

    let existing: ExistingResult | null = null;
    let asRunner = false;   // an edit with a runner's rights: the result stays whose it is
    if (id) {
      // Editing an existing result: only staff, or the athlete/original
      // submitter it already belongs to, may overwrite it.
      const { data, error } = await supabase
        .from('benchmark_results')
        .select('athlete_id, athlete_name, status, submitted_by, submitted_at')
        .eq('id', id)
        .eq('coach_id', COACH_ID)
        .maybeSingle();
      if (error) throw error;
      existing = data as ExistingResult | null;
      const owner = existing?.submitted_by || existing?.athlete_id || null;
      const ownerOk = !!owner && mayActFor(caller, owner);
      if (!ownerOk && !caller.isSuperUser && !caller.isStaff) {
        return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      }
      if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
      asRunner = !caller.isSuperUser && !caller.isStaff;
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

    // Whose result it is. On an edit only staff may move it to another runner.
    let linkedId: string | null;
    if (existing && asRunner) linkedId = existing.athlete_id;
    else if (athleteId !== undefined) linkedId = athleteId;
    else if (existing && sameName(existing.athlete_name, athleteName)) linkedId = existing.athlete_id;
    else linkedId = await resolveAthleteId(supabase, athleteName);

    // Decide status.
    let status = 'approved';
    if (submittedBy && !id) {
      // Would this time land in the current approved top-3?
      const { data: top } = await supabase
        .from('benchmark_results')
        .select('time_seconds')
        .eq('coach_id', COACH_ID).eq('test_name', test).eq('status', 'approved')
        .order('time_seconds', { ascending: true })
        .limit(TOP_N);
      const slowestTop = (top || []).length ? (top as any[])[top!.length - 1].time_seconds : null;
      const wouldRankTop = (top || []).length < TOP_N || (slowestTop != null && timeSeconds < slowestTop);
      status = wouldRankTop ? 'pending' : 'approved';
    }

    let submission = { submitted_by: submittedBy || null, submitted_at: submittedBy ? new Date().toISOString() : null };
    if (existing) {
      status = existing.status || 'approved';
      // The submitter may correct their own result, so it must not follow the row to another runner.
      // A new name nobody has is another runner too, also when no account was linked before.
      const handedOver = !asRunner && linkedId !== existing.submitted_by
        && (linkedId !== existing.athlete_id || !sameName(existing.athlete_name, athleteName));
      submission = handedOver
        ? { submitted_by: null, submitted_at: null }
        : { submitted_by: existing.submitted_by, submitted_at: existing.submitted_at };
    }

    const row: Record<string, any> = {
      coach_id: COACH_ID,
      test_name: test,
      athlete_name: (asRunner && existing?.athlete_name) || athleteName.trim(),
      time_seconds: timeSeconds,
      notes: notes || null,
      recorded_on: recordedOn || null,
      athlete_id: linkedId,
      status,
      ...submission,
    };

    // Read before an edit: what stood there when the switch went on is approved at the time it had then.
    const before = test === TEST_2000 && id ? await gateTest2000(supabase) : null;
    if (id) {
      const { data, error } = await supabase
        .from('benchmark_results').update(row).eq('id', id).eq('coach_id', COACH_ID).select().single();
      if (error) throw error;
      const now = await afterEntry(supabase, caller, data, before?.seconds.get(String(id)) !== Number(timeSeconds));
      return NextResponse.json({ result: now ? { ...data, status: now } : data, pending: (now ?? status) === 'pending' });
    }
    const { data, error } = await supabase.from('benchmark_results').insert(row).select().single();
    if (error) throw error;
    const now = await afterEntry(supabase, caller, data, true);
    return NextResponse.json({ result: now ? { ...data, status: now } : data, pending: (now ?? status) === 'pending' }, { status: 201 });
  } catch (error: any) {
    console.error('Benchmarks POST error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to save result'), { status: 500 });
  }
}

/**
 * A 2000 m time was entered or corrected. Under the approval rule: an admin's word about somebody else's time is the approval,
 * the rest is asked about. Returns what it counts as now; null when the rule does not cover it, or could not be asked.
 */
async function afterEntry(supabase: ReturnType<typeof createServerClient>, caller: VerifiedCaller, row: BoardRow | null, typed: boolean): Promise<string | null> {
  if (!row || row.test_name !== TEST_2000) return null;
  let gate = await gateTest2000(supabase);
  if (gate.mode !== 'on') return null;
  const id = String(row.id);
  if (typed && gate.statusOf(id) === 'pending' && isAdminCaller(caller) && row.athlete_id !== caller.athleteId
    && (await decideHeld(supabase, gate, testKey(id), 'approve', caller.athleteId))) gate = await gateTest2000(supabase);
  settleLater(gate);
  return gate.mode === 'on' ? gate.statusOf(id) : null;
}

/** PATCH /api/academy/benchmarks — approve/reject a pending result. Body: { id, action }. */
export async function PATCH(request: Request) {
  try {
    const { id, action } = await request.json();
    if (!id || !['approve', 'reject'].includes(action)) {
      return NextResponse.json({ error: 'id and action (approve|reject) required' }, { status: 400 });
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
    const gate = await gateTest2000(supabase);
    if (gate.mode === 'unknown') return unavailable();
    const held = gate.mode === 'on' ? gate.statusOf(String(id)) : null;
    if (held && held !== 'approved') {
      if (!isAdminCaller(caller)) return NextResponse.json({ error: 'Admin access required', code: 'forbidden' }, { status: 403 });
      const { data: row, error } = await supabase.from('benchmark_results').select('athlete_id').eq('id', id).eq('coach_id', COACH_ID).maybeSingle();
      if (error) throw error;
      // Nobody decides about their own result here; the list of waiting results knows whether there is another admin.
      if (row?.athlete_id && row.athlete_id === caller.athleteId) return NextResponse.json({ error: 'Your own result', code: 'own_result' }, { status: 403 });
      // 400 and not 409: the installed apps show the sentence of a 400, and read every 409 here as a name that is taken.
      if (held === 'rejected' || !(await decideHeld(supabase, gate, testKey(String(id)), action, caller.athleteId))) {
        return NextResponse.json({ error: 'התוצאה השתנתה או שכבר טופלה. אפשר לטעון מחדש ולבדוק.', code: 'changed' }, { status: 400 });
      }
      // Turned down is a decision and not a deletion: the time stays the runner's own.
      if (action === 'reject') return NextResponse.json({ success: true, rejected: true });
    }
    if (action === 'reject') {
      const { error } = await supabase.from('benchmark_results').delete().eq('id', id).eq('coach_id', COACH_ID);
      if (error) throw error;
      return NextResponse.json({ success: true, rejected: true });
    }
    const { data, error } = await supabase
      .from('benchmark_results').update({ status: 'approved' }).eq('id', id).eq('coach_id', COACH_ID).select().single();
    if (error) throw error;
    return NextResponse.json({ result: data });
  } catch (error: any) {
    console.error('Benchmarks PATCH error:', errorCode(error));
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
    console.error('Benchmarks DELETE error:', errorCode(error));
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
