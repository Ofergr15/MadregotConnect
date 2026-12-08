'use client';

// Staff: one runner's race workout, written here and sent to their Garmin in one go
// (POST /api/staff/personal-workout). Replaces the hand-pasted add_personal_workout SQL +
// console push used for NYC and Valencia. Behind the `personal_race_workout` flag.

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { useFeature } from '@/lib/features/use-feature';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { addDaysToDateStr, israelToday } from '@/lib/utils';

interface StepRow { km: string; open: boolean; notes: string }
type Result = { ok: true; onGarmin: boolean; push: string; error?: string } | { ok: false; error: string };

const emptyStep = (): StepRow => ({ km: '', open: false, notes: '' });

export default function PersonalWorkoutPage() {
  const t = useTranslations('personalWorkout');
  const on = useFeature('personal_race_workout');
  const { data } = useApi<{ athletes: { id: string; name: string }[] }>(on ? '/api/athletes' : null);
  const athletes = useMemo(() => [...(data?.athletes || [])].sort((a, b) => a.name.localeCompare(b.name, 'he')), [data]);

  const [athleteId, setAthleteId] = useState('');
  const [date, setDate] = useState(addDaysToDateStr(israelToday(), 1));
  const [name, setName] = useState('');
  const [steps, setSteps] = useState<StepRow[]>([emptyStep(), { km: '', open: true, notes: '' }]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  if (!on) return <p className="p-6 text-center text-sm text-ink-400">{t('closed')}</p>;

  const set = (i: number, patch: Partial<StepRow>) => setSteps((s) => s.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const totalKm = steps.reduce((t, s) => t + (s.open ? 0 : Number(s.km) || 0), 0);
  const valid = !!athleteId && !!date && !!name.trim() && steps.length > 0 && steps.every((s) => s.open || Number(s.km) > 0);

  const submit = async () => {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch('/api/staff/personal-workout', {
        method: 'POST',
        headers: { ...(await bearerHeaders()), 'content-type': 'application/json' },
        body: JSON.stringify({
          athleteId, date,
          workout: {
            name: name.trim(),
            steps: steps.map((s) => (s.open
              ? { durationType: 'open', notes: s.notes || undefined }
              : { durationType: 'distance', durationValue: Math.round(Number(s.km) * 1000), notes: s.notes || undefined })),
          },
        }),
      });
      const body = await res.json().catch(() => ({}));
      setResult(res.ok ? { ok: true, onGarmin: !!body.onGarmin, push: body.push, error: body.error } : { ok: false, error: body.error || String(res.status) });
    } catch (e) {
      setResult({ ok: false, error: e instanceof Error ? e.message : 'failed' });
    } finally {
      setBusy(false);
    }
  };

  const field = 'h-11 w-full rounded-xl bg-card px-3 text-sm text-ink-900 shadow-[0_0_0_0.5px_rgba(60,60,67,0.2)]';
  return (
    <div dir="rtl" className="mx-auto max-w-lg space-y-4 p-4">
      <h1 className="text-xl font-bold text-ink-900">{t('title')}</h1>
      <p className="text-sm text-ink-500">{t('intro')}</p>

      <label className="block text-sm font-bold text-ink-700">{t('runner')}
        <select className={field} value={athleteId} onChange={(e) => setAthleteId(e.target.value)}>
          <option value="">{t('choose')}</option>
          {athletes.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      <label className="block text-sm font-bold text-ink-700">{t('date')}
        <input type="date" className={field} value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      <label className="block text-sm font-bold text-ink-700">{t('name')}
        <input className={field} value={name} maxLength={60} placeholder={t('namePlaceholder')} onChange={(e) => setName(e.target.value)} />
      </label>

      <div className="space-y-2">
        <div className="flex items-baseline justify-between text-sm font-bold text-ink-700">
          <span>{t('steps')}</span><span className="text-ink-400">{t('total', { km: Math.round(totalKm * 100) / 100 })}</span>
        </div>
        {steps.map((s, i) => (
          <div key={i} className="space-y-1.5 rounded-xl bg-page/60 p-2">
            <div className="flex items-center gap-2">
              <span className="w-6 text-center text-xs font-bold text-ink-400">{i + 1}</span>
              <input className={`${field} w-24`} inputMode="decimal" disabled={s.open} placeholder={t('km')} value={s.open ? '' : s.km} onChange={(e) => set(i, { km: e.target.value })} />
              <label className="flex items-center gap-1 text-xs text-ink-500">
                <input type="checkbox" checked={s.open} onChange={(e) => set(i, { open: e.target.checked })} /> {t('open')}
              </label>
              <button type="button" aria-label={t('remove')} className="ms-auto h-9 px-2 text-xs text-accent-red" onClick={() => setSteps((x) => x.filter((_, j) => j !== i))}>{t('remove')}</button>
            </div>
            <input className={field} maxLength={200} placeholder={t('notePlaceholder')} value={s.notes} onChange={(e) => set(i, { notes: e.target.value })} />
          </div>
        ))}
        <button type="button" className="h-10 w-full rounded-xl text-sm font-bold text-brand-600" onClick={() => setSteps((x) => [...x, emptyStep()])}>{t('addStep')}</button>
      </div>

      <button type="button" disabled={!valid || busy} onClick={submit} className="h-12 w-full rounded-pill bg-brand-600 text-sm font-bold text-white disabled:opacity-50">
        {busy ? t('saving') : t('save')}
      </button>

      {result && (
        <p role="status" className={`rounded-xl p-3 text-sm font-bold ${result.ok && result.onGarmin ? 'bg-brand-600/10 text-brand-600' : 'bg-accent-red/10 text-accent-red'}`}>
          {result.ok
            ? result.onGarmin
              ? t('onGarmin')
              : t('notConfirmed', { detail: `${result.push}${result.error ? `: ${result.error}` : ''}` })
            : t('error', { error: result.error })}
        </p>
      )}
    </div>
  );
}
