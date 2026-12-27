'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ParsedWorkout } from '@/lib/ai/types';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { COACH_ID } from '@/lib/constants';
import { loadFeatures } from '@/lib/features/use-feature';
import { withPresetMarks } from '@/lib/plans/preset-marks';
import { oldPlannerFor } from '@/lib/web-admin/planner-door';
import { Button } from '@/components/ui/button';

// What the old planner had and the table did not (switch `web_plan_table`): the club's week read from a file. The routes are the
// old page's own. Nothing is saved here: what was read fills the table, and the coach saves it as a draft.

const FILES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
/** The platform takes a body of 4.5 MB, and a file grows by a third on its way. */
const MAX_BYTES = 3_300_000;

const base64 = (file: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(file);
});

/** A read week starts with the "important" marks it calls for, as in the old planner. `before` keeps the coach's own. */
async function marked(workouts: ParsedWorkout[], before: ParsedWorkout[]): Promise<ParsedWorkout[]> {
  if ((await loadFeatures()).important_workout_mark !== true) return workouts;
  const config = await fetch('/api/reminder-config', { headers: await bearerHeaders(false) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return withPresetMarks(workouts, config?.config?.teamDays ?? [], before);
}

interface Props {
  week: string;
  disabled: boolean;
  /** Asks about what the week holds. The answer is that week, or null = nothing is read. */
  ask: () => Promise<ParsedWorkout[] | null>;
  onReading: (on: boolean) => void;
  /** `file`: the one that was chosen here; null = the program file that the week already has. */
  onRead: (workouts: ParsedWorkout[], file: File | null) => void;
  onFail: (text: string) => void;
}

export function WeekSource({ week, disabled, ask, onReading, onRead, onFail }: Props) {
  const t = useTranslations('webAdmin.week.source');
  const [reading, setReading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const run = useRef<AbortController | null>(null);
  // Another week, or away from the page: what comes of this reading is not for the table that is shown by then.
  useEffect(() => () => run.current?.abort(), [week]);

  const why = (status: number, code?: string) => {
    if (code === 'no_program') return t('noProgram');
    if (code === 'empty_parse') return t('empty');
    if (code === 'insufficient_credits') return t('credits');
    return status === 504 ? t('slow') : status === 413 ? t('tooLarge') : t('failed');
  };

  const read = async (file: File | null) => {
    if (file && !FILES.includes(file.type)) return onFail(t('badType'));
    if (file && file.size > MAX_BYTES) return onFail(t('tooLarge'));
    const mine = new AbortController();
    run.current = mine;
    setReading(true);
    onReading(true);
    try {
      const before = await ask();
      if (!before || mine.signal.aborted) return;
      const body = file ? { image: await base64(file), imageMediaType: file.type } : { week_start_date: week };
      const res = await fetch(file ? '/api/parse-workout' : '/api/plans/sync-from-program', {
        method: 'POST', headers: await bearerHeaders(true), body: JSON.stringify(body), signal: mine.signal,
      });
      const json = await res.json().catch(() => null) as { workouts?: ParsedWorkout[]; code?: string } | null;
      if (mine.signal.aborted) return;
      if (!res.ok || !Array.isArray(json?.workouts)) return onFail(why(res.status, json?.code));
      if (!json.workouts.length) return onFail(t('empty'));
      const workouts = await marked(json.workouts, before);
      if (!mine.signal.aborted) onRead(workouts, file);
    } catch {
      if (!mine.signal.aborted) onFail(t('failed'));
    } finally {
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
      <Button variant="secondary" size="sm" disabled={disabled} onClick={() => void read(null)}>{t('program')}</Button>
      <Button variant="secondary" size="sm" disabled={disabled} onClick={() => picker.current?.click()}>{t('file')}</Button>
      <input ref={picker} type="file" hidden accept={FILES.join(',')} aria-label={t('file')}
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void read(f); }} />
    </div>
  );
}

/** The old planner keeps its drafts where the table doesn't look. A week that is empty here may have one: it is named, with the way to it. */
export function OldDraftNote({ week }: { week: string }) {
  const t = useTranslations('webAdmin.week');
  const [there, setThere] = useState(false);
  useEffect(() => {
    let alive = true;
    setThere(false);
    void (async () => {
      const res = await fetch(`/api/plans?coach_id=${COACH_ID}&week_start_date=${week}`, { headers: await bearerHeaders(false) }).catch(() => null);
      const json = (res?.ok ? await res.json().catch(() => null) : null) as { plans?: Array<{ week_start_date?: string; status?: string }> } | null;
      if (alive) setThere(!!json?.plans?.some((p) => p.week_start_date === week && p.status === 'draft'));
    })();
    return () => { alive = false; };
  }, [week]);
  if (!there) return null;
  return (
    <p role="note" className="mt-3 flex flex-wrap items-center gap-x-3 rounded-tile bg-card px-4 py-2 text-sm text-ink-900">
      {t('oldDraft')}
      <Link href={oldPlannerFor(week)} className="inline-flex min-h-11 items-center font-bold text-brand underline">{t('oldDraftOpen')}</Link>
    </p>
  );
}
