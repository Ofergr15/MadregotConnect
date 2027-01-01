'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { ParsedWorkout } from '@/lib/ai/types';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { loadFeatures } from '@/lib/features/use-feature';
import { PLAN_FILE_TYPES, PlanFileError, askPlanReader, planFileBody, planFileProblem, reportPlanFile, type PlanFileFailure } from '@/lib/plans/plan-file';
import { withPresetMarks } from '@/lib/plans/preset-marks';
import { Button } from '@/components/ui/button';

// What the old planner had and the table did not (switch `web_plan_table`): the club's week read from a file. The routes are the
// old page's own. Nothing is saved here: what was read fills the table, and the coach saves it as a draft.

/** The reading routes give up after 270 s. Nothing came by then: nothing will. */
const WAIT_MS = 290_000;

/** A read week starts with the "important" marks it calls for, as in the old planner. `before` keeps the coach's own. */
async function marked(workouts: ParsedWorkout[], before: ParsedWorkout[]): Promise<ParsedWorkout[]> {
  if ((await loadFeatures()).important_workout_mark !== true) return workouts;
  const config = await fetch('/api/reminder-config', { headers: await bearerHeaders(false) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return withPresetMarks(workouts, config?.config?.teamDays ?? [], before);
}

interface Props {
  week: string;
  /** One trainee's week: the club's program file is not theirs, and is not offered. */
  trainee?: boolean;
  disabled: boolean;
  /** Asks about what the week holds. The answer is that week, or null = nothing is read. */
  ask: () => Promise<ParsedWorkout[] | null>;
  onReading: (on: boolean) => void;
  /** `file`: the one that was chosen here; null = the program file that the week already has. */
  onRead: (workouts: ParsedWorkout[], file: File | null) => void;
  onFail: (text: string) => void;
}

export function WeekSource({ week, trainee = false, disabled, ask, onReading, onRead, onFail }: Props) {
  const t = useTranslations('webAdmin.week.source');
  const tFile = useTranslations('planner.file');
  const [reading, setReading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const run = useRef<AbortController | null>(null);
  // Another week, or away from the page: what comes of this reading is not for the table that is shown by then.
  useEffect(() => () => run.current?.abort(), [week]);

  const fail = (why: PlanFileFailure, file: File | null, status?: number) => {
    reportPlanFile('week-table', why, file, status);
    onFail(why === 'noProgram' ? t('noProgram') : tFile(why));
  };

  const read = async (file: File | null) => {
    const wrong = file && planFileProblem(file);
    if (wrong) return fail(wrong, file);
    const mine = new AbortController();
    run.current = mine;
    setReading(true);
    onReading(true);
    let late = false, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const before = await ask();
      if (!before || mine.signal.aborted) return;
      const body = file ? { ...await planFileBody(file), week_start_date: week } : { week_start_date: week };
      timer = setTimeout(() => { late = true; mine.abort(); }, WAIT_MS);
      const plan = await askPlanReader(file ? '/api/parse-workout' : '/api/plans/sync-from-program', {
        method: 'POST', headers: await bearerHeaders(true), body: JSON.stringify(body), signal: mine.signal,
      });
      clearTimeout(timer);
      if (mine.signal.aborted) return;
      const workouts = await marked(plan.workouts, before);
      if (!mine.signal.aborted) onRead(workouts, file);
    } catch (e) {
      if (late) fail('slow', file);
      else if (!mine.signal.aborted) fail(e instanceof PlanFileError ? e.why : 'failed', file, e instanceof PlanFileError ? e.status : undefined);
    } finally {
      clearTimeout(timer);
      if (run.current === mine) { run.current = null; setReading(false); onReading(false); }
    }
  };

  if (reading) {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-3 rounded-card bg-card px-6 py-3" role="status">
        <span className="text-sm text-ink-900">{t('reading')}</span>
        <Button variant="secondary" size="sm" onClick={() => run.current?.abort()}>{t('stop')}</Button>
      </div>
    );
  }
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {!trainee && <Button variant="secondary" size="sm" disabled={disabled} onClick={() => void read(null)}>{t('program')}</Button>}
      <Button variant="secondary" size="sm" disabled={disabled} onClick={() => picker.current?.click()}>{t('file')}</Button>
      <input ref={picker} type="file" hidden accept={PLAN_FILE_TYPES.join(',')} aria-label={t('file')}
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void read(f); }} />
    </div>
  );
}
