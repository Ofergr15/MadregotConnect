import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { activityWeekStart, activityLocalDateStr, computeWeekStreak, israelDateAnchor, toISODate, weekStartOn } from '@/lib/utils';
import { readWeekStartDay } from '@/lib/athletes/week-pref';
import { fetchAllRows } from '@/lib/supabase/paginate';

export const dynamic = 'force-dynamic';

// GET /api/athletes/summary?athleteId=…
// Momentum + all-time stats for the athlete, derived from run history (no new
// capture):
//  - weekStreak: consecutive activity-weeks (Sunday-based) with ≥1 run,
//    counting back from the current or previous week.
//  - thisWeek / lastWeek: km + runs, for a "this week vs last" recap.
//  - biggestWeek: the athlete's peak weekly volume ever (Sunday-based), so the
//    dashboard can celebrate "your biggest week: 62 ק״מ".
//  - longestStreak: the longest run of consecutive active weeks ever (not just
//    the current one) — for the Statistics screen's consistency card.
//  - activeWeeksRatio: how many of the last (up to) 52 weeks had ≥1 run,
//    denominator capped to weeks-since-first-activity so a newer athlete isn't
//    penalized for weeks before they joined.
// Scoped auth identical to /prs: own athlete, staff, or super-user.
const RUN_TYPES = ['running', 'trail_running', 'treadmill_running', 'track_running', 'virtual_run'];

interface ActivityRow {
  activity_type: string | null;
  start_time: string;
  distance: number;
  duration: number | null;
}

export async function GET(request: Request) {
  try {
    const supabase = createServerClient();
    const { searchParams } = new URL(request.url);
    const athleteId = searchParams.get('athleteId');
    if (!athleteId) return NextResponse.json({ error: 'athleteId required', code: 'bad_request' }, { status: 400 });

    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!mayActFor(caller, athleteId)) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });

    // The week preference needs only the athlete, so it is read alongside the runs.
    const startDayRead = readWeekStartDay(supabase, athleteId);
    startDayRead.catch(() => {});

    // Paged. Every number below is an ALL-TIME one — total km, total hours,
    // biggest week ever, longest streak ever — and an unpaginated select quietly
    // stops at PostgREST's 1000-row ceiling, so on a high-volume athlete all of
    // them described only the last year or so. Measured on the club's heaviest
    // athlete: 8,749 km instead of 33,062, and a longest streak of 75 weeks
    // instead of 158. This card sits directly above the personal-records card on
    // the Statistics screen, so both were wrong for the same reason. See
    // lib/supabase/paginate.ts.
    const acts = await fetchAllRows<ActivityRow>((from, to) =>
      supabase
        .from('athlete_activities')
        .select('activity_type, start_time, distance, duration')
        .eq('athlete_id', athleteId)
        .order('start_time', { ascending: false })
        .order('id')
        .range(from, to),
    );

    const runs = acts.filter(
      (a) => a.distance > 0 && (!a.activity_type || RUN_TYPES.includes(a.activity_type))
    );

    // All-time total km/hours + this-calendar-month run count (dashboard/stats).
    const now = new Date();
    // Israel's calendar day, NOT the server's UTC one: between 00:00 and 03:00
    // Israel a raw `new Date()` still reads as yesterday, so "this week" and
    // "this month" would both be a period behind — and on a Sunday or the 1st
    // of a month, off by a whole week/month.
    const today = israelDateAnchor(now);
    // The month boundary as a DATE STRING, compared against each activity's own
    // local date. `new Date(r.start_time).getTime()` read the wall clock stored in
    // that column as UTC and shifted it, so a run late on the last evening of a
    // month counted into the next one — the same mistake the week bucketing below
    // uses `activityWeekStart` to avoid.
    const monthStartKey = toISODate(new Date(today.getFullYear(), today.getMonth(), 1));
    let totalKm = 0;
    let totalDurationSec = 0;
    let thisMonthRuns = 0;
    for (const r of runs) {
      totalKm += r.distance / 1000;
      totalDurationSec += r.duration || 0;
      if (activityLocalDateStr(r.start_time) >= monthStartKey) thisMonthRuns += 1;
    }

    // TOTALS are bucketed on the member's own week (athletes.week_start_day,
    // migration 119); the STREAK below is not, and deliberately — see there.
    const startDay = await startDayRead;

    const byWeek = new Map<string, { km: number; runs: number }>();
    for (const r of runs) {
      const wk = activityWeekStart(r.start_time, startDay);
      const b = byWeek.get(wk) || { km: 0, runs: 0 };
      b.km += r.distance / 1000;
      b.runs += 1;
      byWeek.set(wk, b);
    }

    const thisWeekKey = weekStartOn(today, startDay);
    const lastWeekKey = weekStartOn(new Date(today.getTime() - 7 * 86400_000), startDay);
    const round1 = (n: number) => Math.round(n * 10) / 10;
    const thisWeek = { km: round1(byWeek.get(thisWeekKey)?.km || 0), runs: byWeek.get(thisWeekKey)?.runs || 0 };
    const lastWeek = { km: round1(byWeek.get(lastWeekKey)?.km || 0), runs: byWeek.get(lastWeekKey)?.runs || 0 };

    // Biggest week ever: the highest weekly volume across all activity-weeks.
    // Null when there's no run history so the card can hide.
    let biggestWeek: { weekStart: string; km: number; runs: number } | null = null;
    for (const [wk, b] of byWeek) {
      if (!biggestWeek || b.km > biggestWeek.km) {
        biggestWeek = { weekStart: wk, km: round1(b.km), runs: b.runs };
      }
    }

    // Week streak: consecutive activity-weeks with ≥1 run — see computeWeekStreak
    // in lib/utils (shared with the streak leaderboard so the math stays in sync).
    //
    // MONDAY-anchored even for a Sunday-week member, and re-bucketed here to make
    // that explicit. The streak is a RANKED metric: the same number is printed on
    // this card and in the streak leaderboard, and a profile that claims 9 while
    // the table that ranks it says 8 is a bug report waiting to happen. The week
    // preference moves totals, not standings.
    const mondayWeeks = new Set(runs.map((r) => activityWeekStart(r.start_time)));
    const streak = computeWeekStreak(mondayWeeks, now);

    // Longest streak ever: walk all active weeks in chronological order,
    // extending a run while consecutive weeks are exactly 7 days apart.
    // Off `mondayWeeks`, for the same reason the current streak is: one streak
    // number per athlete, whatever window their totals are drawn on.
    const sortedWeekTimes = Array.from(mondayWeeks)
      .map((wk) => new Date(`${wk}T12:00:00Z`).getTime())
      .sort((a, b) => a - b);
    let longestStreak = 0;
    let run = 0;
    for (let i = 0; i < sortedWeekTimes.length; i++) {
      if (i > 0 && sortedWeekTimes[i] - sortedWeekTimes[i - 1] === 7 * 86400_000) run += 1;
      else run = 1;
      if (run > longestStreak) longestStreak = run;
    }

    // Active-weeks ratio over the trailing 52 weeks, denominator capped to
    // weeks-since-first-activity so a newer athlete isn't penalized for weeks
    // before they joined.
    let activeWeeksRatio: { active: number; total: number } | null = null;
    if (sortedWeekTimes.length > 0) {
      const weeksSinceFirst = Math.min(52, Math.floor((now.getTime() - sortedWeekTimes[0]) / (7 * 86400_000)) + 1);
      let active = 0;
      const cursor = new Date(weekStartOn(today, startDay));
      for (let i = 0; i < weeksSinceFirst; i++) {
        const key = cursor.toISOString().split('T')[0];
        if (byWeek.has(key)) active += 1;
        cursor.setUTCDate(cursor.getUTCDate() - 7);
      }
      activeWeeksRatio = { active, total: weeksSinceFirst };
    }

    return NextResponse.json({
      weekStreak: streak,
      longestStreak,
      activeWeeksRatio,
      thisWeek,
      lastWeek,
      biggestWeek,
      totalRuns: runs.length,
      totalKm: Math.round(totalKm),
      totalHours: Math.round((totalDurationSec / 3600) * 10) / 10,
      thisMonthRuns,
    });
  } catch (err: any) {
    console.error('summary error:', err);
    return NextResponse.json({ error: 'Failed', code: 'internal' }, { status: 500 });
  }
}
