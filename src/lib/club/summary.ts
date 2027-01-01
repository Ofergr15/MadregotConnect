/**
 * Club v2 (Q-210): "how is the club doing this week, pack by pack?" — one payload
 * for the three tabs (ביצוע · בריאות · אנשים) of design/screens-19-12/5-club-v2.
 *
 * Two week anchors, on purpose (CLAUDE.md): adherence, attendance, pain and "new"
 * are PLAN weeks (Sunday); km is the ACTIVITY week (Monday) and comes from
 * fetchWeeklyVolume, never weekly_km_snapshots. With `startDay` Sunday (`week=plan`)
 * the km are the plan week's too.
 *
 * Exposure (owner, 2026-12-18): pain-report reporter names are built only for a
 * staff viewer. A runner's payload carries counts; `painReports.reporters` is
 * null. The same staff-only rule covers the attendance "missed" names (the
 * staff drill-down sheet in the mock).
 */
import type { createServerClient } from '@/lib/supabase/server';
import { newestMarks, packDay } from '@/lib/attendance/newest-mark';
import { COACH_ID } from '@/lib/constants';
import {
  activityLocalDateStr, activityWeekStart, addDaysToDateStr, israelDateAnchor, israelToday,
  MONDAY_WEEK, planWeekStartOf, resolveGroup, shiftWeekStart, weekStartOn, type WeekStartDay,
} from '@/lib/utils';
import type { ActualActivity } from '@/lib/academy/adherence';
import { loadShownPacks } from '@/lib/academy/book-server';
import { keptCopies, twinIds } from '@/lib/academy/twins';
import { runnerWeekReader } from '@/lib/academy/pack-week';
import { loadPackMoves } from '@/lib/groups/pack-moves';
import { runsOnceOn } from '@/lib/club/runs-once';
import { filterQualifyingRuns, PR_RUN_TYPES, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { lateOf, readWorkoutTies, tallyAthleteWeek, tiesFor } from '@/lib/club/pack-week';
import { fetchWeeklyVolume } from '@/lib/athletes/weekly-volume';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { publishedByWeek, type ClubWeekRow } from '@/lib/plans/published-week';
import { countedMembers } from '@/lib/packs/counted';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isRunType } from '@/lib/activities/sport';

type Db = ReturnType<typeof createServerClient>;

/** Plan weeks of adherence/pain history before the current one. */
export const HISTORY_WEEKS = 8;

/** An aggregate over this many people or fewer is not given: with the viewer's own run known, it names the others. */
export const MIN_GROUP = 2;

export interface ClubViewer {
  isStaff: boolean;
  /** Asked for the extra staff counts (`counts=1`). Changes nothing for a runner. */
  counts?: boolean;
  /** The verified caller's own athlete id (never a query value). Absent = no `mine` block. */
  athleteId?: string | null;
  /** Whose pain this staff viewer may be named (lib/feedback/pain-server painEyes). Absent = nobody's. */
  painEyes?: (athleteIds: string[]) => Promise<(id: string) => boolean>;
}

export interface PackRef { id: string; name: string; index: number; color: string }

export interface ClubSummary {
  planWeek: string;
  activityWeek: string;
  viewerIsStaff: boolean;
  packs: PackRef[];
  adherence: {
    /** Plan weeks (Sunday), oldest first, current last (HISTORY_WEEKS + 1 entries). */
    weeks: string[];
    /** Member-weighted mean of the pack percentages per week; null = nothing planned yet. */
    club: Array<number | null>;
    byPack: Array<{ packId: string; pct: Array<number | null> }>;
    /** STAFF ONLY and only with `counts` (2027-01-01): the workouts behind the percentages, academy members left out. null = not read. Counts, no names. */
    parts?: Array<{ packId: string; planned: Array<number | null>; done: Array<number | null> }>;
  };
  km: {
    /** [previous, current] activity weeks (Monday, like the watch). */
    weeks: [string, string];
    club: { current: number; previous: number };
    byPack: Array<{ packId: string; current: number; previous: number }>;
    /** Academy members' share of the club km this week (R-fields 30.12). Aggregate: no names. Null while 2 or fewer members are academy: a total of one or two people is theirs (MIN_GROUP). */
    academy: { current: number; previous: number; members: number; active: number } | null;
  };
  /**
   * The VIEWER's own pack and own day, nothing about anybody else (no names, no faces).
   * Null when the caller has no athlete row in the club. `rank` is by this week's pack km
   * (same numbers as `km.byPack`), ties share a place.
   */
  mine: {
    packId: string; packName: string; rank: number; packsRanked: number;
    ranToday: boolean; packRanToday: number | null; packSize: number;
  } | null;
  attendance: {
    sessions: Array<{
      date: string;
      byPack: Array<{
        packId: string; present: number; marked: number;
        /** Staff only: who was marked absent. Null for a runner. */
        missed: Array<{ athleteId: string; name: string | null }> | null;
      }>;
    }>;
  };
  painReports: {
    total: number;
    byPack: Array<{ packId: string; count: number }>;
    byArea: Array<{ area: string; count: number }>;
    /** Report counts per plan week, aligned with adherence.weeks. */
    history: number[];
    /** STAFF ONLY and only with `counts` (2026-12-31): how many of each week's reports are academy members'. Counts, no names. */
    historyAcademy?: number[];
    /** STAFF ONLY and only with `counts` (2026-12-31): the reports of all these weeks by area, the most reported first. */
    areasAllWeeks?: Array<{ area: string; count: number }>;
    /** This week's reports on an area the same runner reported in an earlier week. */
    recurring: number;
    /**
     * STAFF ONLY (2026-12-18), and only the runners whose pain that viewer may see: `total` can be
     * higher than this list. Newest first. Null for every other caller.
     */
    reporters: Array<{
      reportId: string; athleteId: string; name: string | null; avatarUrl: string | null;
      packId: string | null; area: string; createdAt: string;
    }> | null;
  };
  members: {
    total: number; active: number; new: number;
    byPack: Array<{ packId: string; total: number; active: number; new: number }>;
  };
}

interface AthleteRow { id: string; name: string | null; avatar_url: string | null; group_id: string | null; created_at: string | null; approved: boolean | null; is_academy?: boolean | null }
interface ActRow {
  id: string; athlete_id: string; start_time: string; distance: number | null; duration: number | null;
  moving_duration: number | null; average_pace: number | null; average_hr: number | null; activity_type: string | null; source: string | null;
}
interface PainRow { id: string; athlete_id: string; area: string; created_at: string; status: string }
interface AttRow { pack_id: string; session_date: string; athlete_id: string; status: string }

const pct = (n: number, d: number) => (d > 0 ? Math.round((100 * n) / d) : null);

export async function loadClubSummary(db: Db, viewer: ClubViewer, now: Date = new Date(), startDay: WeekStartDay = MONDAY_WEEK): Promise<ClubSummary> {
  const today = israelToday(now);
  const planWeek = planWeekStartOf(today);
  const activityWeek = weekStartOn(israelDateAnchor(now), startDay);
  const weeks = Array.from({ length: HISTORY_WEEKS + 1 }, (_, i) => shiftWeekStart(planWeek, i - HISTORY_WEEKS));
  const from = weeks[0];
  const to = addDaysToDateStr(planWeek, 6);

  const athleteQuery = (cols: string) => db.from('athletes').select(cols).eq('coach_id', COACH_ID).eq('status', 'active');
  const [athRes0, groupsRes, plansRes] = await Promise.all([
    athleteQuery('id, name, avatar_url, group_id, created_at, approved, is_academy'),
    db.from('groups').select('id, name'),
    db.from('weekly_plans').select('id, week_start_date, athlete_id, status, parsed_workouts, created_at')
      .eq('coach_id', COACH_ID).in('week_start_date', weeks).is('athlete_id', null)
      .order('created_at', { ascending: false }),
  ]);
  // A database without `is_academy` still answers: the academy split is then zero.
  const athRes = athRes0.error && isMissingColumn(athRes0.error) ? await athleteQuery('id, name, avatar_url, group_id, created_at, approved') : athRes0;
  if (athRes.error) throw athRes.error;
  const athletes = ((athRes.data || []) as unknown as AthleteRow[]).filter((a) => a.approved !== false);
  const ids = athletes.map((a) => a.id);

  const packs: PackRef[] = ((groupsRes.data || []) as Array<{ id: string; name: string }>)
    .filter((g) => athletes.some((a) => a.group_id === g.id))
    .map((g) => { const r = resolveGroup(g.name); return { id: g.id, name: r.displayName, index: r.index, color: r.hex }; })
    .sort((a, b) => a.index - b.index);
  const packOf = new Map(athletes.map((a) => [a.id, a.group_id]));
  // Staff see the latest row of each week, a draft too; a runner the published weeks only. Not read: that week has no percentage.
  if (plansRes.error) noteSwallowed('club.summary.plans', plansRes.error);
  const planRows = (plansRes.data || []) as ClubWeekRow[];
  const planByWeek = viewer.isStaff ? new Map<string, { parsed_workouts: unknown; firstPackOnly?: true }>() : await publishedByWeek(db, planRows, 'club.summary.plan');
  if (viewer.isStaff) for (const p of planRows) if (!planByWeek.has(p.week_start_date)) planByWeek.set(p.week_start_date, p);

  const [acts, volume, painRows, attRows, shownPacks, moves, newest, runsOnce] = await Promise.all([
    ids.length ? fetchAllRows<ActRow>((a, b) => db.from('athlete_activities')
      .select('id, athlete_id, start_time, distance, duration, moving_duration, average_pace, average_hr, activity_type, source')
      .in('athlete_id', ids).gte('start_time', `${from}T00:00:00Z`).lte('start_time', `${to}T23:59:59Z`)
      .order('id').range(a, b)) : Promise.resolve([] as ActRow[]),
    fetchWeeklyVolume(db, { athleteIds: ids, weeks: 2, currentWeekStart: activityWeek, startDay }),
    ids.length ? fetchAllRows<PainRow>((a, b) => db.from('pain_reports')
      .select('id, athlete_id, area, created_at, status')
      .in('athlete_id', ids).gte('created_at', `${addDaysToDateStr(from, -1)}T00:00:00Z`).neq('status', 'withdrawn')
      .order('id').range(a, b)).catch(() => [] as PainRow[]) : Promise.resolve([] as PainRow[]),
    fetchAllRows<AttRow>((a, b) => db.from('pack_attendance')
      .select('pack_id, session_date, athlete_id, status')
      .gte('session_date', planWeek).lte('session_date', to)
      .order('session_date').range(a, b)).catch(() => [] as AttRow[]),
    loadShownPacks(db),
    loadPackMoves(db, ids),
    newestMarks(db, planWeek, to),
    runsOnceOn(db),
  ]);

  // ── Adherence, per plan week (Sunday) ──────────────────────────────────────
  // A run and its Strava copy are one run, and one workout (as in the pack's week).
  const copies = keptCopies(acts);
  const late = await lateOf(db, acts, copies);
  const actsBy = new Map<string, ActualActivity[]>();
  for (const r of acts) {
    if (copies.has(r.id)) continue;
    const list = actsBy.get(r.athlete_id) || [];
    list.push({
      id: r.id, date: activityLocalDateStr(r.start_time), distance: Number(r.distance) || 0,
      duration: Number(r.duration) || 0, movingDuration: r.moving_duration != null ? Number(r.moving_duration) : null,
      averagePace: r.average_pace != null ? Number(r.average_pace) : null,
      averageHr: r.average_hr != null ? Number(r.average_hr) : null, activityType: r.activity_type ?? undefined,
    });
    actsBy.set(r.athlete_id, list);
  }
  // The sessions of the pack they were in that day, as the roster and the pack's week read them.
  const clubWeek = runnerWeekReader(shownPacks, moves);
  const tiesOf = await readWorkoutTies(db, planRows, ids, copies, late);
  const tally = new Map<string, Array<{ planned: number; done: number; unread?: true }>>();
  for (const p of packs) tally.set(p.id, weeks.map(() => ({ planned: 0, done: 0 })));
  // The same tally without the academy's members: they are counted in /api/academy/trends, and nobody is counted twice.
  const packOnly = new Map<string, Array<{ planned: number; done: number }>>(packs.map((p) => [p.id, weeks.map(() => ({ planned: 0, done: 0 }))]));
  for (const a of athletes) {
    const t = a.group_id ? tally.get(a.group_id) : undefined;
    if (!t) continue;
    const joined = a.created_at ? String(a.created_at).slice(0, 10) : null;
    weeks.forEach((week, i) => {
      const plan = planByWeek.get(week);
      if (!plan) return;
      // One definition with the pack week aggregate (lib/club/pack-week): sessions before
      // they joined aren't theirs to miss; today's and later aren't missed yet.
      const adh = tallyAthleteWeek({
        workouts: clubWeek(plan.parsed_workouts, a, week).workouts, week, today, joined, acts: actsBy.get(a.id) || [], ...tiesFor(tiesOf, a.id, week), late,
      });
      if (adh.unread) t[i].unread = true;
      t[i].planned += adh.plannedCount;
      t[i].done += adh.completedCount;
      if (a.is_academy) return;
      const only = packOnly.get(a.group_id!)![i];
      only.planned += adh.plannedCount;
      only.done += adh.completedCount;
    });
  }
  const sizeOf = new Map(packs.map((p) => [p.id, athletes.filter((a) => a.group_id === p.id).length]));
  const adherenceByPack = packs.map((p) => ({ packId: p.id, pct: tally.get(p.id)!.map((w) => (w.unread ? null : pct(w.done, w.planned))) }));
  const club = weeks.map((week, i) => {
    // Only pack 1's sessions are known: its percentage is not the club's.
    if (planByWeek.get(week)?.firstPackOnly) return null;
    let num = 0; let den = 0;
    for (const p of adherenceByPack) {
      const v = p.pct[i];
      if (v == null) continue;
      const n = sizeOf.get(p.packId) || 0;
      num += v * n; den += n;
    }
    return den ? Math.round(num / den) : null;
  });

  // ── Km, per activity week (Monday; the plan week's Sunday with `week=plan`) ──
  // `club_runs_once`: the weekly sums hold every recording, so the second one of a run is taken off again.
  if (runsOnce) {
    // Only what the database summed (migration 206: no type, or one of the listed): a run it left out is not taken off.
    const counted = filterQualifyingRuns(acts as unknown as Array<ActRow & RunActivityRow>).filter((r) => !r.activity_type || PR_RUN_TYPES.includes(r.activity_type));
    const second = twinIds(counted);
    for (const r of counted) {
      if (!second.has(r.id)) continue;
      const bucket = volume.byAthlete.get(r.athlete_id)?.[volume.weeks.indexOf(activityWeekStart(r.start_time, startDay))];
      if (bucket) { bucket.meters = Math.max(0, bucket.meters - Number(r.distance)); bucket.runs = Math.max(0, bucket.runs - 1); }
    }
  }
  const kmByPack = packs.map((p) => {
    let current = 0; let previous = 0;
    for (const a of athletes) {
      if (a.group_id !== p.id) continue;
      const b = volume.byAthlete.get(a.id) || [];
      previous += b[0]?.meters || 0;
      current += b[1]?.meters || 0;
    }
    return { packId: p.id, current: Math.round(current / 1000), previous: Math.round(previous / 1000) };
  });

  // ── Attendance, this plan week ─────────────────────────────────────────────
  const byId = new Map(athletes.map((a) => [a.id, a]));
  // The stored registers; from the first day of lib/attendance/newest-mark on, by the newest mark, a coach's too.
  // A pack with no register that day stays out: the coach's one mark alone would read as "0 of 1".
  const packMarks = (date: string, packId: string) => {
    const stored = attRows.filter((r) => r.session_date === date && r.pack_id === packId);
    return stored.length ? packDay(newest?.days.get(date), stored, packId, (id) => packOf.get(id) === packId) : [];
  };
  const dates = [...new Set(attRows.map((r) => r.session_date))].sort();
  const sessions = dates.map((date) => ({
    date,
    byPack: packs.map((p) => {
      const rows = packMarks(date, p.id);
      return {
        packId: p.id,
        present: rows.filter((r) => r.status === 'present').length,
        marked: rows.length,
        missed: viewer.isStaff
          ? rows.filter((r) => r.status === 'absent').map((r) => ({ athleteId: r.athlete_id, name: byId.get(r.athlete_id)?.name ?? null }))
          : null,
      };
    }),
  }));

  // ── Pain reports, bucketed by the Israel date they were sent ───────────────
  const weekIndex = (iso: string) => weeks.indexOf(planWeekStartOf(israelToday(new Date(iso))));
  const history = weeks.map(() => 0);
  const historyAcademy = weeks.map(() => 0);
  const areasAll = new Map<string, number>();
  const thisWeek: PainRow[] = [];
  const earlier: PainRow[] = [];
  for (const r of painRows) {
    const i = weekIndex(r.created_at);
    if (i < 0) continue;
    history[i] += 1;
    if (byId.get(r.athlete_id)?.is_academy === true) historyAcademy[i] += 1;
    areasAll.set(r.area, (areasAll.get(r.area) || 0) + 1);
    (i === weeks.length - 1 ? thisWeek : earlier).push(r);
  }
  const areaCounts = new Map<string, number>();
  for (const r of thisWeek) areaCounts.set(r.area, (areaCounts.get(r.area) || 0) + 1);
  const recurring = thisWeek.filter((r) => earlier.some((o) => o.athlete_id === r.athlete_id && o.area === r.area)).length;
  const sees = viewer.isStaff && viewer.painEyes ? await viewer.painEyes(thisWeek.map((r) => r.athlete_id)) : () => false;
  const reporters = viewer.isStaff
    ? thisWeek.filter((r) => sees(r.athlete_id)).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((r) => ({
      reportId: r.id, athleteId: r.athlete_id, name: byId.get(r.athlete_id)?.name ?? null,
      avatarUrl: byId.get(r.athlete_id)?.avatar_url ?? null, packId: packOf.get(r.athlete_id) ?? null,
      area: r.area, createdAt: r.created_at,
    }))
    : null;

  // ── Members ────────────────────────────────────────────────────────────────
  const activeIds = new Set(athletes.filter((a) => (volume.byAthlete.get(a.id)?.[1]?.runs || 0) > 0).map((a) => a.id));
  const isNew = (a: AthleteRow) => !!a.created_at && String(a.created_at).slice(0, 10) >= planWeek;
  const countedIds = await countedMembers(db).then((c) => c && new Set(c.map((m) => m.id)));
  const counted = countedIds ? athletes.filter((a) => countedIds.has(a.id)) : athletes;
  const membersByPack = packs.map((p) => {
    const m = counted.filter((a) => a.group_id === p.id);
    return { packId: p.id, total: m.length, active: m.filter((a) => activeIds.has(a.id)).length, new: m.filter(isNew).length };
  });

  // ── The academy's share of the km, aggregate only ──────────────────────────
  const academyIds = athletes.filter((a) => a.is_academy === true);
  let acadCur = 0; let acadPrev = 0;
  for (const a of academyIds) {
    const b = volume.byAthlete.get(a.id) || [];
    acadPrev += b[0]?.meters || 0;
    acadCur += b[1]?.meters || 0;
  }
  const academy = academyIds.length <= MIN_GROUP ? null : {
    current: Math.round(acadCur / 1000), previous: Math.round(acadPrev / 1000),
    members: academyIds.length, active: academyIds.filter((a) => activeIds.has(a.id)).length,
  };

  // ── The viewer's own pack and day (counts only) ────────────────────────────
  const me = viewer.athleteId ? byId.get(viewer.athleteId) : undefined;
  let mine: ClubSummary['mine'] = null;
  if (me?.group_id) {
    const myPack = packs.find((p) => p.id === me.group_id);
    if (myPack) {
      const myKm = kmByPack.find((k) => k.packId === myPack.id)?.current ?? 0;
      const ranToday = new Set<string>();
      for (const r of acts) {
        if (copies.has(r.id) || !isRunType(r.activity_type) || !(Number(r.distance) > 0)) continue;
        if (activityLocalDateStr(r.start_time) === today) ranToday.add(r.athlete_id);
      }
      const members = athletes.filter((a) => a.group_id === myPack.id);
      mine = {
        packId: myPack.id, packName: myPack.name,
        rank: 1 + kmByPack.filter((k) => k.current > myKm).length, packsRanked: kmByPack.length,
        ranToday: ranToday.has(me.id), packRanToday: members.length <= MIN_GROUP ? null : members.filter((a) => ranToday.has(a.id)).length, packSize: members.length,
      };
    }
  }

  return {
    planWeek,
    activityWeek,
    viewerIsStaff: viewer.isStaff,
    packs,
    adherence: {
      weeks, club, byPack: adherenceByPack,
      ...(viewer.isStaff && viewer.counts ? {
        parts: packs.map((p) => {
          const read = (i: number) => !tally.get(p.id)![i].unread && !planByWeek.get(weeks[i])?.firstPackOnly;
          return { packId: p.id, planned: packOnly.get(p.id)!.map((w, i) => (read(i) ? w.planned : null)), done: packOnly.get(p.id)!.map((w, i) => (read(i) ? w.done : null)) };
        }),
      } : {}),
    },
    km: {
      weeks: [volume.weeks[0], volume.weeks[1]] as [string, string],
      club: { current: kmByPack.reduce((s, p) => s + p.current, 0), previous: kmByPack.reduce((s, p) => s + p.previous, 0) },
      byPack: kmByPack,
      academy,
    },
    mine,
    attendance: { sessions },
    painReports: {
      total: thisWeek.length,
      byPack: packs.map((p) => ({ packId: p.id, count: thisWeek.filter((r) => packOf.get(r.athlete_id) === p.id).length })),
      byArea: [...areaCounts].map(([area, count]) => ({ area, count })).sort((a, b) => b.count - a.count),
      history,
      ...(viewer.isStaff && viewer.counts ? {
        historyAcademy,
        areasAllWeeks: [...areasAll].map(([area, count]) => ({ area, count })).sort((a, b) => b.count - a.count),
      } : {}),
      recurring,
      reporters,
    },
    members: { total: counted.length, active: counted.filter((a) => activeIds.has(a.id)).length, new: counted.filter(isNew).length, byPack: membersByPack },
  };
}
