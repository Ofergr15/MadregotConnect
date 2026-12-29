import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { requireTraineeAccess } from '@/lib/academy/pairing-server';
import { loadSeniorSeed, loadTrainees, loadTraineeWeeks } from '@/lib/academy/book-server';
import { markBandPriced, resolveThreshold } from '@/lib/academy/day-send';
import { notifyMissedWeek } from '@/lib/academy/loop-notify';
import { MISSED_OPTIONS, adjustInWeek, copyWeek, type MissedOption } from '@/lib/academy/coach-tools';
import {
  daysFrom, loadDecisions, loadTestBasis, recordDecision, writeWeek,
} from '@/lib/academy/coach-tools-server';
import { partsFreed } from '@/lib/plan-builder/server';
import { noClubWeekIds } from '@/lib/plans/scope-server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { isCalendarDate } from '@/lib/calendar-date';
import { PACE_GROUPS_UNCLEAR_ANSWER, PaceGroupsUnclearError } from '@/lib/plans/pace-group';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/** `error` is the word every installed app already has a sentence for; to any other one it says "try again". `reason` is the exact one. */
const NO_DAYS_LEFT = { error: 'nothing-to-build', reason: 'no-days-left', detail: 'No day of that week is left to change' };


/**
 * POST /api/academy/missed-week { athleteId, weekStart, option } — "לעדכן את השבוע הבא" on
 * the missed-workouts screen (mockup phone 3). `weekStart` is the MISSED week; the change
 * lands on the week after it.
 *
 *   light    the same workouts at 70% of the volume, fast reps run easy (next week's own
 *            workouts; if next week is still empty, the missed week's)
 *   planned  nothing changes — recorded, so the suggestion goes away
 *   repeat   next week = the missed week again, at the trainee's paces today
 *   talk     nothing changes; the client opens the thread
 *
 * A workout of the missed week takes no part number that next week already used for another one (lib/plan-builder/copied-parts).
 *
 * Next week taken from the club's goes by the packs' marathon goals: packs that are not clear answer 400
 * (pace-groups-unclear) before anything is written.
 *
 * Only days from tomorrow on are rewritten: a session already past is history. With no such day left, or nothing on the
 * days that are left, "light" and "repeat" write nothing and tell nobody: 409 (NO_DAYS_LEFT / nothing-to-build). The rewritten
 * days go to the watch when the trainee has one. A 500 with code `save-failed` = nothing was changed;
 * without it, the week may have been. WHO: the manager or one of their coaches.
 */
export async function POST(request: Request) {
  /** The week is being written: a failure after this is not called "not saved". */
  let writing = false;
  try {
    const body = await request.json().catch(() => ({}));
    const athleteId = typeof body?.athleteId === 'string' ? body.athleteId.trim() : '';
    const weekStart = typeof body?.weekStart === 'string' && isCalendarDate(body.weekStart) ? planWeekStartOf(body.weekStart) : '';
    const option = body?.option as MissedOption;
    if (!athleteId || !weekStart || !MISSED_OPTIONS.includes(option)) {
      return NextResponse.json({ error: 'athleteId, weekStart and option are required' }, { status: 400 });
    }
    const { denied, caller } = await requireTraineeAccess(request, athleteId);
    if (denied) return denied;

    const supabase = createServerClient();
    const today = israelToday();
    const targetWeek = addDaysToDateStr(weekStart, 7);
    // These two rewrite next week whole, priced by what is read here: a failed read stops them
    // before anything is saved or sent. The other two write no week, and read as before.
    const rewrites = option === 'light' || option === 'repeat';
    // From TOMORROW on (launch N31): today and the days before it are what the trainee has
    // already run or is running — the screen used to rewrite them with no notice.
    const open = new Set(daysFrom(targetWeek, addDaysToDateStr(today, 1)));
    if (rewrites && !open.size) return NextResponse.json(NO_DAYS_LEFT, { status: 409 });
    const read = { orThrow: rewrites };
    const [basis, decisions, target, missed, trainees] = await Promise.all([
      loadTestBasis(supabase, [athleteId], read),
      loadDecisions(supabase, [athleteId], read),
      loadTraineeWeeks(supabase, [athleteId], targetWeek, { ...read, skipTakenBack: true }),
      loadTraineeWeeks(supabase, [athleteId], weekStart, read),
      loadTrainees(supabase, [athleteId], read),
    ]);
    const b = basis[athleteId];
    // The test, else the band's own pace (day-send.ts) — the rule every academy path prices by.
    const priced = resolveThreshold(b?.thresholdSec, trainees[0]?.bandThresholdSec, b?.source);
    const T = priced.sec;
    const adjust = adjustInWeek(decisions.rows, b?.testDate ?? null, targetWeek);

    let changed: ParsedWorkout[] | null = null;
    let from: ParsedWorkout[] = [];
    if (rewrites) {
      // No row of their own for that week: they follow the senior week, which is what the
      // untouched days keep (as day-plan seeds it, BL7) — not nothing. An academy-only trainee and a
      // youth follow no club week (R2-06): next week is then built from the one they missed.
      const missedWorkouts = missed[athleteId]?.workouts ?? [];
      // "repeat" builds on the missed week, and keeps next week's only on days already past: with none
      // of those the club's week is not read, and its packs are not asked about.
      const usesNext = option === 'light' || (missedWorkouts.length > 0 && open.size < 7);
      const targetWorkouts = target[athleteId]?.planId
        ? target[athleteId].workouts
        : usesNext && !(await noClubWeekIds(supabase, [athleteId])).has(athleteId)
          ? await loadSeniorSeed(supabase, athleteId, targetWeek, T, { ...read, clearPacks: true })
          : [];
      from = targetWorkouts;
      const base = option === 'repeat' || !targetWorkouts.length ? missedWorkouts : targetWorkouts;
      // Also when neither week has anything on the days that are left: saving would change nothing.
      if (!base.length || ![...base, ...targetWorkouts].some(w => open.has(w.dayOfWeek))) {
        return NextResponse.json({ error: 'nothing-to-build', detail: 'Neither week has workouts on the days that are left' }, { status: 409 });
      }
      const built = markBandPriced(copyWeek({
        workouts: base.filter(w => open.has(w.dayOfWeek)),
        sourceThresholdSec: T,
        targetThresholdSec: T,
        targetAdjust: adjust,
        sameTrainee: true,
        mode: option === 'light' ? 'light' : 'same',
      }), priced.basis);
      const next = base === missedWorkouts ? (await partsFreed(supabase, targetWeek, { workouts: built }, athleteId))?.workouts ?? built : built;
      // The days already past keep what they had; every open day is the new version.
      changed = [...targetWorkouts.filter(w => !open.has(w.dayOfWeek)), ...next].sort((a, b2) => a.dayOfWeek - b2.dayOfWeek);
    }

    let result: Awaited<ReturnType<typeof writeWeek>> | null = null;
    if (changed) {
      writing = true;
      result = await writeWeek(supabase, {
        athleteId,
        weekStart: targetWeek,
        workouts: changed,
        from,
        pushDays: changed.filter(w => open.has(w.dayOfWeek)).map(w => w.dayOfWeek),
        enteredBy: caller.athleteId ?? null,
        takenBackIsEmpty: { hadWeek: !!target[athleteId]?.planId },
      }, { cleanDayOnce: true });
      if (result.status === 'failed' && result.stage === 'save') {
        // No answer to the save: the 500 below, without the code. The app then looks at the week, and does not say that nothing changed. A second "light" would cut it again.
        if (result.unclear) throw new Error('the save got no answer');
        return NextResponse.json({ error: 'save-failed', code: 'save-failed', detail: result.detail }, { status: 500 });
      }
      // The trainee is told their plan moved (launch BL8), on the first day that changed.
      const firstOpen = [...open].sort((a, b2) => a - b2)[0];
      await notifyMissedWeek({
        athleteId, actorId: caller.athleteId,
        date: firstOpen != null ? addDaysToDateStr(targetWeek, firstOpen) : null,
      });
    }
    const stored = await recordDecision(supabase, {
      athleteId, coachId: caller.athleteId, kind: 'missed', action: option,
      basisTestDate: b?.testDate ?? null, weekStart,
      evidence: { targetWeek, workouts: changed?.length ?? null },
    });
    return NextResponse.json({
      ok: true, stored, option, targetWeek,
      ...(priced.basis === 'band' ? { paceBasis: 'band' as const } : {}),
      status: result?.status ?? 'unchanged',
      ...(result?.monitorOnly ? { monitorOnly: true } : {}),
      workouts: changed?.length ?? null,
      openThread: option === 'talk',
      // Days left as they are on the watch (lib/watch/old-stays).
      ...(result?.oldStays ? { oldStays: true, code: result.code, message: result.message, days: result.days, unclearDays: result.unclearDays } : {}),
    });
  } catch (error) {
    // Thrown while the club's week was read, before the first write.
    if (error instanceof PaceGroupsUnclearError) return NextResponse.json(PACE_GROUPS_UNCLEAR_ANSWER, { status: 400 });
    console.error('missed-week error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to update the week', ...(writing ? {} : { code: 'save-failed' }) }, { status: 500 });
  }
}
