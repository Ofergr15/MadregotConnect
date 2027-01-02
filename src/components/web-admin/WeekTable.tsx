'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { DAY_HE, STEP_TYPES, rowProblems, type PlanRow, type StepType } from '@/lib/web-admin/plan-table';

/** The rows of a week, for whoever the week is: the one table of the website's planner. It only shows and reports; nothing is saved here. */
export function WeekTable({ rows, readOnly, onePace, onSet, onAdd, onDelete, onFocusRow }: {
  rows: PlanRow[]; readOnly: boolean;
  /** This week has one pace on a line (a pack, a trainee), not the three of the club. */
  onePace?: boolean;
  onSet: (i: number, patch: Partial<PlanRow>) => void; onAdd: (i: number) => void; onDelete: (i: number) => void; onFocusRow: (i: number) => void;
}) {
  const t = useTranslations('webAdmin.week');
  const cell = 'w-full rounded-tile border border-transparent bg-transparent px-2 py-1.5 text-sm text-ink-900 focus:border-brand focus:bg-card focus:outline-none disabled:text-ink-500';
  const bad = 'border-accent-red';
  // The minimum leaves the notes a width of their own, and the row's + and × still on a laptop's screen.
  return (
      <table className="w-full min-w-[62rem] table-fixed border-collapse text-start">
        <colgroup>
          <col className="w-24" /><col className="w-40" /><col className="w-28" /><col className="w-16" />
          <col className="w-24" /><col className={onePace ? 'w-28' : 'w-48'} /><col className="w-20" /><col /><col className="w-20" />
        </colgroup>
        <thead>
          <tr className="border-b border-ink-300 text-xs text-ink-500">
            {(['day', 'name', 'type', 'reps', 'duration', 'pace', 'rest', 'notes'] as const).map((c) => (
              <th key={c} className="px-2 py-2 text-start font-bold">{t(`cols.${c}`)}</th>
            ))}
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const prev = rows[i - 1];
            const startsSession = !prev || prev.day !== r.day || prev.name !== r.name || prev.src !== r.src;
            const probs = rowProblems(r);
            const ro = readOnly || !!r.locked;
            return (
              <tr key={i} onFocus={() => onFocusRow(i)}
                className={cn(startsSession && i > 0 && 'border-t-2 border-page', r.locked && 'bg-page/60')}>
                <td className="px-1 py-0.5">
                  <select aria-label={t('cols.day')} className={cell} disabled={ro} value={r.day} onChange={(e) => onSet(i, { day: Number(e.target.value) })}>
                    {DAY_HE.map((d, n) => <option key={d} value={n}>{d}</option>)}
                  </select>
                </td>
                <td className="px-1 py-0.5"><input aria-label={t('cols.name')} className={cell} disabled={ro} value={r.name} onChange={(e) => onSet(i, { name: e.target.value })} /></td>
                <td className="px-1 py-0.5">
                  <select aria-label={t('cols.type')} className={cell} disabled={ro} value={r.type} onChange={(e) => onSet(i, { type: e.target.value as StepType })}>
                    {STEP_TYPES.map((s) => <option key={s} value={s}>{t(`types.${s}`)}</option>)}
                  </select>
                </td>
                <td className="px-1 py-0.5"><input aria-label={t('cols.reps')} inputMode="numeric" dir="ltr" className={cell} disabled={ro} value={r.reps ?? ''}
                  onChange={(e) => { const n = Number(e.target.value.replace(/\D/g, '')); onSet(i, { reps: n > 1 ? n : null }); }} /></td>
                <td className="px-1 py-0.5"><input aria-label={t('cols.duration')} title={probs.includes('duration') ? t('invalid') : undefined} className={cn(cell, probs.includes('duration') && bad)} disabled={ro} value={r.duration} onChange={(e) => onSet(i, { duration: e.target.value })} /></td>
                <td className="px-1 py-0.5"><input aria-label={t('cols.pace')} dir="ltr" title={probs.includes('pace') ? t('invalid') : undefined} className={cn(cell, 'font-mono', probs.includes('pace') && bad)} disabled={ro} value={r.pace} onChange={(e) => onSet(i, { pace: e.target.value })} /></td>
                <td className="px-1 py-0.5"><input aria-label={t('cols.rest')} title={probs.includes('rest') ? t('invalid') : undefined} className={cn(cell, probs.includes('rest') && bad)} disabled={ro || !r.reps} value={r.rest} onChange={(e) => onSet(i, { rest: e.target.value })} /></td>
                <td className="px-1 py-0.5">
                  {r.locked && startsSession ? <span className="block px-2 text-xs text-ink-500">{t('locked')}</span>
                    : <input aria-label={t('cols.notes')} className={cell} disabled={ro} value={r.notes} onChange={(e) => onSet(i, { notes: e.target.value })} />}
                </td>
                <td className="px-1 py-0.5">
                  <div className="flex justify-end gap-1">
                    {!r.locked && <Button variant="ghost" size="icon-sm" disabled={readOnly} aria-label={t('addRow')} title={t('addRow')} onClick={() => onAdd(i)}>+</Button>}
                    {(!r.locked || startsSession) && <Button variant="ghost" size="icon-sm" disabled={readOnly} aria-label={r.locked ? t('deleteSession') : t('deleteRow')} title={r.locked ? t('deleteSession') : t('deleteRow')} onClick={() => onDelete(i)}>×</Button>}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
  );
}
