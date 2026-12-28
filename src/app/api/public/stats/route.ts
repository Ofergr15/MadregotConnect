import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { isRunActivityType } from '@/lib/prs/pr-buckets';
import { createServerClient } from '@/lib/supabase/server';
import { clubHiddenIds } from '@/lib/youth/world';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { hidesPace } from '@/lib/records/board';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { COACH_ID } from '@/lib/constants';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { pendingAthleteIds } from '@/lib/auth/pending-athletes';
import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { isClosedAccount } from '@/lib/attendance/lineup';
import { gateTest2000, TEST_2000 } from '@/lib/records/test2000';
import { settleLater } from '@/lib/result-approval/tables';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Club stats are counted from this date forward (the current season).
const SINCE = '2026-06-01';

// ── Why this is cached ───────────────────────────────────────────────────────
// Measured at 1969 ms, and it is the landing page's only data request — so that
// was two seconds of empty stat cards for every first-time visitor, i.e. the
// club's first impression. The cost is structural: there is no SUM in
// supabase-js, so the route pages through EVERY activity row of the season
// (1000 at a time) and adds them up in JS. A season's worth of rows is not
// getting shorter.
//
// It is also the easiest thing in the app to cache, because none of it is about
// the viewer: four aggregates and a public top-3, on a route that is
// unauthenticated by design. Nobody is watching these numbers for a change, and
// a workout finished five minutes ago showing up five minutes later is not a
// thing anyone can perceive.
//
// Two layers, because they cover different misses. `s-maxage` is the one that
// matters in production — Vercel's CDN answers from the edge and the function
// isn't invoked at all; `stale-while-revalidate` means even the request that
// refreshes it is served instantly from the old copy. The in-process memo below
// covers what the CDN can't: several instances warming at once, and local `next
// start` where there is no CDN.
//
// A real fix for the underlying scan is a Postgres aggregate behind an RPC. That
// needs a migration (applied by hand — see CLAUDE.md), and with this in front of
// it the route now runs a handful of times an hour, so it isn't urgent.
const CDN_CACHE = 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600';
const MEMO_TTL_MS = 300_000;
let memo: { body: Stats; expires: number } | null = null;

interface Stats {
  since: string;
  athletes: number;
  totalKm: number;
  workouts: number;
  totalHours: number;
  topResults: { name: string; timeSeconds: number; test: string }[];
  testDate: string | null;
}

/**
 * GET /api/public/stats — PUBLIC, unauthenticated. Aggregate social-proof numbers
 * for the landing page only. Top-3 test times only, with no names (the board with names is
 * members-only, GET /api/academy/benchmarks). Guarded so an unmigrated DB yields zeros.
 */
type BenchRow = { id: string; athlete_id: string | null; time_seconds: number; test_name: string; status?: string | null; recorded_on: string | null };

export async function GET() {
  if (memo && memo.expires > Date.now()) {
    return NextResponse.json(memo.body, { headers: { 'Cache-Control': CDN_CACHE } });
  }
  const out: Stats = {
    since: SINCE,
    athletes: 0,      // distinct runners with synced activity since SINCE
    totalKm: 0,
    workouts: 0,
    totalHours: 0,
    topResults: [],
    testDate: null,   // recorded_on of the shown test
  };

  let ok = false;
  let podiumFailed = false;
  try {
    const supabase = createServerClient();

    // The two halves have nothing to do with each other, so they wait together
    // rather than one after the other — the totals leg alone is several round
    // trips (one page of activities per 1000 rows).
    const [totals, benchRows, gate] = await Promise.all([
      (async () => {
        // Totals across activities SINCE the season start for the coach's athletes.
        const [{ data: ath, error: athError }, pending] = await Promise.all([
          supabase.from('athletes').select('id').eq('coach_id', COACH_ID),
          pendingAthleteIds(supabase),
        ]);
        // A failed roster read is a failed answer (not memoised), never a club of zero runners.
        if (athError) throw athError;
        // Unapproved runners (#77) don't count toward the club's public totals.
        const ids = (ath || []).map((a: any) => a.id).filter((id: string) => !pending.has(id));
        if (!ids.length) return null;
        // fetchAllRows, not a hand-rolled offset walk: that one had no ORDER BY, so each
        // page could come back in a different order and the walk counted some runs twice
        // and others never; and a page that errored ended the walk quietly, so a partial
        // total was memoised and CDN-cached as if it were the season.
        type Row = { distance: number | null; duration: number | null; athlete_id: string; activity_type: string | null };
        const rows = await fetchAllRows<Row>((from, to) => supabase
          .from('athlete_activities')
          .select('id, distance, duration, athlete_id, activity_type')
          .in('athlete_id', ids)
          .gte('start_time', `${SINCE}T00:00:00Z`)
          .order('id')
          .range(from, to));
        return rows.filter((r) => isRunActivityType(r.activity_type));   // runs only (#82)
      })(),
      // Top-3 approved 2000m (or the first available test), with the test date.
      // A failed read is null: no podium this time, and not cached (below). A missing table is
      // an empty board; no `status` column yet (022) is every result approved, as the members' board reads it.
      (async () => {
        const read = (cols: string) => supabase
          .from('benchmark_results')
          .select(cols)
          .eq('coach_id', COACH_ID)
          .order('time_seconds', { ascending: true })
          .order('id', { ascending: true });   // a tie keeps one order between requests and caches
        let { data, error } = await read('id, athlete_id, time_seconds, test_name, status, recorded_on');
        if (error && isMissingColumn(error, 'status')) ({ data, error } = await read('id, athlete_id, time_seconds, test_name, recorded_on'));
        if (error) return isMissingTable(error) ? [] : null;
        return (data || []) as unknown as BenchRow[];
      })(),
      // `club_result_approval` (Ofer's, off by default): a 2000 m result that waits for an admin, or that an admin turned
      // down, is not on the public page either. Not known which: no podium, and not cached (podiumFailed).
      gateTest2000(supabase),
    ]);
    settleLater(gate);
    const bench = benchRows === null || gate.mode === 'unknown' ? null : gate.mode === 'off' ? benchRows
      : benchRows.map((b) => (b.test_name === TEST_2000 ? { ...b, status: gate.statusOf(String(b.id)) ?? b.status } : b));
    // Who may stand on the public podium: decided before the top 3 are cut (podiumHidden).
    const hidden = bench && bench.length ? await podiumHidden(supabase, bench) : null;
    // Either read failed: the answer is sent without a podium, but neither memoised nor CDN-cached,
    // so one slow read doesn't hide the podium for the next hour.
    podiumFailed = bench === null || (bench.length > 0 && hidden === null);

    if (totals) {
      out.workouts = totals.length;
      out.totalKm = Math.round(totals.reduce((s, r) => s + (Number(r.distance) || 0), 0) / 1000);
      out.totalHours = Math.round(totals.reduce((s, r) => s + (Number(r.duration) || 0), 0) / 3600);
      out.athletes = new Set(totals.map(r => r.athlete_id)).size;
    }

    if (bench && bench.length) {
      const approved = hidden === null ? [] : bench.filter((b) => (b.status ?? 'approved') === 'approved'
        && b.athlete_id && !hidden.has(String(b.athlete_id)));
      const test = approved.find((b) => b.test_name === '2000m')?.test_name || approved[0]?.test_name;
      const forTest = approved.filter((b) => b.test_name === test);
      // Times only: the public page names nobody (the board with names is members-only,
      // GET /api/academy/benchmarks). `name` stays in the shape, empty, for the apps that read it.
      out.topResults = forTest.slice(0, 3).map((b) => ({ name: '', timeSeconds: Number(b.time_seconds), test: b.test_name }));
      out.testDate = forTest.find((b) => b.recorded_on)?.recorded_on || null;
    }
    ok = true;
  } catch (e) {
    console.error('public stats error:', errorCode(e));
  }

  // Only a read that actually completed. The catch above leaves `out` as the
  // all-zeros object, and memoising THAT would keep the landing page showing a
  // club with no runners for five minutes after one blip.
  if (ok && !podiumFailed) memo = { body: out, expires: Date.now() + MEMO_TTL_MS };
  return NextResponse.json(out, {
    headers: { 'Cache-Control': ok && !podiumFailed ? CDN_CACHE : 'no-store' },
  });
}

/**
 * The runners whose result may not stand on the public podium, even with no name: U21 youth, test accounts,
 * anyone who hides their pace (a test time is pace at a coarser grain) and anyone off the boards. A result
 * with no account is left out by the caller, since nobody can say who it is. Any failed read answers null:
 * no podium at all, never a podium that might show one of them.
 */
async function podiumHidden(
  db: ReturnType<typeof createServerClient>,
  bench: Array<{ athlete_id?: string | null }>,
): Promise<Set<string> | null> {
  try {
    const ids = [...new Set(bench.map((b) => b.athlete_id).filter((id): id is string => !!id))];
    const closed = await clubHiddenIds(db, testAccountIds(db, { orThrow: true }));
    const out = new Set(closed);
    if (!ids.length) return out;
    // One read of the club's rows decides the rest, and it fails closed (pendingAthleteIds would fail
    // open): still waiting for approval, removed, disconnected or deleted (the account was closed; its results keep
    // the id), hiding pace, off the boards. A column not pasted yet (195, the opt-out) hides nobody by
    // that rule only, as readRoster reads it: the read is retried without that one column, so the
    // others still hold. Any other error: no podium. A runner who turns one of these on leaves the
    // public podium when the memo and the CDN copy turn over: five minutes, plus one stale visit
    // after that (stale-while-revalidate), which on a quiet hour can be an older copy.
    let cols = ['approved', 'status', 'email', 'default_hidden_fields', 'leaderboard_opt_out'];
    let data: unknown[] | null = null;
    for (;;) {
      const res = await db.from('athletes').select(['id', ...cols].join(', ')).eq('coach_id', COACH_ID);
      const missing = res.error ? cols.find((c) => isMissingColumn(res.error, c)) : undefined;
      if (missing) { cols = cols.filter((c) => c !== missing); continue; }
      if (res.error) throw res.error;
      data = res.data || [];
      break;
    }
    const seen = new Set<string>();
    for (const a of data as Array<{ id: string; approved?: boolean | null; status?: string | null; email?: string | null; default_hidden_fields?: unknown; leaderboard_opt_out?: boolean | null }>) {
      seen.add(a.id);
      if (a.approved === false || isClosedAccount(a.status) || hasDeletedAddress(a)
        || hidesPace(a.default_hidden_fields) || a.leaderboard_opt_out) out.add(a.id);
    }
    // A result whose runner has no club row (deleted, another club): nobody can say they agreed.
    for (const id of ids) if (!seen.has(id)) out.add(id);
    return out;
  } catch (e) {
    console.error('public stats: podium read failed', errorCode(e));
    return null;
  }
}
