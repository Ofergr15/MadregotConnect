'use client';

// "אימון חשוב" (items 159 and 161): one switch per workout of the week, on the workout itself (`important`). It replaces the
// quality days card while `important_workout_mark` is on. What it starts does not happen here: the question after the run and
// the staff's summary read the mark (lib/plans/marked-workout.ts).

import { useTranslations } from 'next-intl';
import type { ParsedWorkout } from '@/lib/ai/types';
import { isMarkedWorkout, markChosen, presetMark } from '@/lib/plans/marked-workout';
import { isTogether } from '@/lib/plans/preset-marks';
import { sessionHeadline } from '@/lib/plans/session-summary';
import type { StepUnits } from '@/lib/plans/step-display';
import { cn } from '@/lib/utils';

/** An edit from a screen that does not know the mark keeps the one the workout had; a workout that is new gets its starting one,
 *  but not in a week without marks: one mark, on or off, would make the marks decide that whole week's quality days. */
export function keepMark(before: ParsedWorkout[], index: number, workout: ParsedWorkout, teamDays: number[]): ParsedWorkout {
  if (markChosen(workout)) return workout;
  const was = before[index];
  if (was) return markChosen(was) ? { ...workout, important: was.important } : workout;
  if (before.length && !before.some(markChosen)) return workout;
  const all = [...before, workout];
  return { ...workout, important: presetMark(workout, { together: isTogether(all, all.length - 1, teamDays) }) };
}

export function ImportantWorkouts({ workouts, teamDays, units, onMark }: {
  workouts: ParsedWorkout[]; teamDays: number[]; units: StepUnits; onMark: (index: number, workout: ParsedWorkout) => void;
}) {
  const t = useTranslations('importantWorkouts');
  const rows = workouts.map((w, i) => ({ w, i })).filter(({ w }) => w.steps?.length > 0).sort((a, b) => a.w.dayOfWeek - b.w.dayOfWeek);
  if (!rows.length) return null;
  return (
    <section data-testid="important-workouts" className="mb-4 rounded-card bg-card p-4">
      <h2 className="text-[18px] font-extrabold text-ink-900">{t('title')}</h2>
      <p className="text-[13px] text-ink-700">{t('intro')}</p>
      <ul className="mt-3">
        {rows.map(({ w, i }) => {
          const on = isMarkedWorkout(w);
          const name = w.workoutName || w.name;
          const what = sessionHeadline(w.steps, units);
          const day = t(`day.${w.dayOfWeek}`);
          return (
            <li key={i} className="grid min-h-[64px] grid-cols-[54px_1fr_auto_52px] items-center gap-2.5 border-t border-[#ECECEF]">
              <span className="text-[13px] font-bold text-ink-700">{day}</span>
              <span className="min-w-0">
                <b className="font-bold block leading-tight text-ink-900" dir="auto">{name}</b>
                <small className="block text-[12.5px] text-ink-700">{what && <bdi>{what}</bdi>}{isTogether(workouts, i, teamDays) && <>{what && ' · '}<b className="font-bold text-ink-900">{t('together')}</b></>}</small>
              </span>
              <span aria-hidden className="text-[12.5px] text-ink-700">{t('mark')}</span>
              <button type="button" role="switch" aria-checked={on} aria-label={`${t('mark')}: ${day}, ${name}`} onClick={() => onMark(i, { ...w, important: !on })} className="flex min-h-[44px] items-center">
                <span className={cn('flex h-8 w-[52px] rounded-full p-[3px]', on ? 'justify-end bg-brand-600' : 'bg-[#8d8f9a]')}><i className="h-[26px] w-[26px] rounded-full bg-white" /></span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
