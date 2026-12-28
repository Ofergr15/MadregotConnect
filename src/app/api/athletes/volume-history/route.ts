import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { fetchWeekTargets } from '@/lib/plans/week-target-history';
import { cachedAthleteWeeks } from '@/lib/athletes/weekly-volume-cache';
import { fetchVolumeByRunDay } from '@/lib/athletes/volume-by-day';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { israelDateAnchor, SUNDAY_WEEK, weekStartOn } from '@/lib/utils';
import { readWeekStartDay } from '@/lib/athletes/week-pref';
import { COACH_ID } from '@/lib/constants';
import { weekChoiceOf } from '@/lib/week-choice';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET /api/athletes/volume-history?athleteId=…&weeks=12
// GET /api/athletes/volume-history?athleteId=…&granularity=month|year&periods=12
// `week=plan` counts Sunday to Saturday (lib/week-choice.ts), at every granularity; with
// `volume_by_run_day` on, months and years no longer depend on the week at all.
// Training-volume history for an athlete. Default `granularity=week` returns the
// most recent `weeks` weeks, each with `target` — that week's own plan band,
// recomputed from that week's `weekly_plans` row, so the chart can mark the weeks
// that landed on the plan they actually had rather than against today's band.
// `month`/`year` aggregate the underlying weekly rows into calendar buckets (a
// week is bucketed by its own week_start's month/year — the same approximation the
// rest of the app's week-bucketing already uses, not a precise pro-rata split
// across a month boundary). With `volume_by_run_day` on, each run counts in the month
// of its own day instead, and the answer says `countedBy: "day"`. Scoped like /prs and
// /summary: own athlete, staff, or super-user.
//
// This used to read weekly_km_snapshots and called it the durable record. It is
// durable and it is also wrong: its `week_start` anchor changed mid-history and
// the old rows were never re-keyed, so the chart drew overlapping columns and rest
// weeks that never happened — one athlete's steady 175-185 km came out as
// `179.3 72.3 52.2 177.8 0 182.7 174.5 93.3`. Bucketed from the activities now;
// see lib/athletes/weekly-volume.ts. The cost is that editing or deleting an old
// run moves history, which the snapshot table was immune to — worth it to stop
// showing numbers nobody ran.
export async function GET(request: Request) {
  try {
    const supabase = createServerClient();
    const { searchParams } = new URL(request.url);
    const athleteId = searchParams.get('athleteId');
    if (!athleteId) return NextResponse.json({ error: 'athleteId required' }, { status: 400 });
    // From volume-history-on-main 8bf0c1c0 (behaviour only): an unknown granularity is a 400 (it
    // used to fall through to month/year bucketing silently), and counts are whole numbers
    // (weeks=1.5 built an axis whose one week matched no run and read 0 km). Cap stays 53 —
    // the native week views ask for weeks+1.
    const rawGranularity = searchParams.get('granularity') || 'week';
    if (rawGranularity !== 'week' && rawGranularity !== 'month' && rawGranularity !== 'year') {
      return NextResponse.json({ error: 'granularity must be week, month or year' }, { status: 400 });
    }
    const granularity: 'week' | 'month' | 'year' = rawGranularity;
    const weeks = Math.min(Math.max(Math.floor(Number(searchParams.get('weeks'))) || 12, 1), 53);
    const periods = Math.min(
      Math.max(Math.floor(Number(searchParams.get('periods'))) || (granularity === 'year' ? 6 : 12), 1),
      granularity === 'year' ? 10 : 36
    );

    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!mayActFor(caller, athleteId)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

    // Enough weeks to fill `periods` buckets at the requested granularity
    // (~4.3 weeks/month, 52 weeks/year), plus a small buffer.
    // This chart is one athlete's own history, so it is cut on their own week
    // (migration 119). The coach's multi-athlete volume screen deliberately does
    // not do this — see fetchWeeklyVolume.
    const choice = weekChoiceOf(request);
    const startDay = choice.plan ? choice.startDay : await readWeekStartDay(supabase, athleteId);

    const fetchWeeks = granularity === 'week' ? weeks : granularity === 'month' ? periods * 5 + 8 : periods * 53 + 8;
    const byDay = granularity !== 'week' && (await clubSwitchOn('volume_by_run_day', supabase)) ? granularity : null;
    // Per-(athlete, week) cache behind WEEKLY_VOLUME_CACHE (lib/athletes/weekly-volume-cache.ts);
    // off, or before migration 270, it is exactly the fetchWeeklyVolume read it replaced.
    const buckets = byDay ? [] : await cachedAthleteWeeks(supabase, {
      athleteId,
      weeks: fetchWeeks,
      currentWeekStart: weekStartOn(israelDateAnchor(), startDay),
      startDay,
    });

    const round1 = (n: number) => Math.round(n * 10) / 10;
    const weekRows = buckets.map((b) => ({
      weekStart: b.weekStart,
      km: round1(b.meters / 1000),
      runs: b.runs,
      durationSec: b.seconds,
      climbM: Math.round(b.climbM),
    }));

    let series: Array<(typeof weekRows)[number] & { target?: { min: number; max: number } }> = weekRows;
    if (granularity === 'week') {
      // Each week's own target band, so the chart can show whether that week
      // landed on the plan THAT WEEK. Only at week granularity: a month has no
      // target of its own, and summing the bands of whichever weeks happen to
      // have a plan row would invent one.
      // A week key here is the READER's week start; `weekly_plans.week_start_date`
      // is always a Sunday. Those are the same date only for a Sunday-week member,
      // so this asked for Mondays and matched nothing: since the two week
      // conventions re-split on 2026-09-09 the target band has silently not been
      // drawn on this chart at all. Translate to the plan week that covers six of
      // the seven days, then key the answer back onto the column it belongs to.
      const planWeekOf = new Map(
        weekRows.map((w) => [w.weekStart, weekStartOn(new Date(`${w.weekStart}T12:00:00`), SUNDAY_WEEK)]),
      );
      const targets = await fetchWeekTargets(supabase, COACH_ID, [...new Set(planWeekOf.values())], athleteId, { forRunner: caller.athleteId === athleteId });
      series = weekRows.map((w) => {
        const t = targets.get(planWeekOf.get(w.weekStart)!);
        return t ? { ...w, target: { min: t.min, max: t.max } } : w;
      });
    }
    if (byDay) {
      series = await fetchVolumeByRunDay(supabase, { athleteId, granularity: byDay, periods });
    } else if (granularity !== 'week') {
      const bucketLen = granularity === 'year' ? 4 : 7; // 'YYYY' or 'YYYY-MM'
      const buckets = new Map<string, { weekStart: string; km: number; runs: number; durationSec: number; climbM: number }>();
      for (const w of weekRows) {
        const key = w.weekStart.slice(0, bucketLen);
        const b = buckets.get(key) || { weekStart: key, km: 0, runs: 0, durationSec: 0, climbM: 0 };
        b.km = round1(b.km + w.km);
        b.runs += w.runs;
        b.durationSec += w.durationSec;
        b.climbM += w.climbM;
        buckets.set(key, b);
      }
      series = Array.from(buckets.values()).sort((a, b) => a.weekStart.localeCompare(b.weekStart)).slice(-periods);
    }

    // Simple summary: peak period, average of periods that had ≥1 run — cheap
    // context for the chart header.
    const ran = series.filter((s) => s.runs > 0);
    const peakKm = series.reduce((m, s) => (s.km > m ? s.km : m), 0);
    const avgKm = ran.length ? round1(ran.reduce((a, s) => a + s.km, 0) / ran.length) : 0;

    return NextResponse.json({ series, weeksReturned: series.length, peakKm, avgKm, granularity, ...choice.echo, ...(byDay ? { countedBy: 'day' } : {}) });
  } catch (err: any) {
    console.error('volume-history error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}
