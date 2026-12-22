'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useConfirm } from '@/components/ui/ConfirmStrip';
import { NOTE_MAX, type LifecycleAction, type ReasonCode } from '@/lib/lifecycle/reasons';
import {
  actionsFor, dayLabel, errorKeyOf, hidesSection, isAdminCaller, newestFirst, reasonsFor, standOf, takesReason,
  type LifecycleAnswer,
} from '@/lib/lifecycle/ui';

// ═════════════════════════════════════════════════════════════════════════════
// "סטטוס חברות" — member lifecycle slice 1 on the staff views (People card, the athlete
// page's staff panel). LIFECYCLE-SPEC §7, docs/native-contracts/member-lifecycle.md.
//
// Reads GET /api/admin/members/[id]/lifecycle; hidden on 404 (flag member_lifecycle off),
// 503 (migration_pending) and 401/403 — so with the flag off nothing here exists.
// Tenure, the current stand, the history newest first, and the actions: paused / injured /
// returned-from-a-pause for any staff, left / returned-from-left for an admin only (the
// soft-remove gate). Each action: reason picker (lib/lifecycle/reasons.ts codes), an
// optional note, then the in-app ConfirmStrip; nothing runs before the second tap.
// ═════════════════════════════════════════════════════════════════════════════

interface Me { role?: string; roles?: string[]; isSuper?: boolean }

export function MembershipStatusSection({ athleteId, name, onChanged }: { athleteId: string; name: string; onChanged?: () => void }) {
  const t = useTranslations('lifecycle');
  const key = `/api/admin/members/${athleteId}/lifecycle`;
  const { data, error, mutate } = useApi<LifecycleAnswer>(key, { shouldRetryOnError: false });
  const { data: me } = useApi<Me>('/api/auth/me');
  const canAdmin = isAdminCaller(me);
  const [form, setForm] = useState<LifecycleAction | null>(null);
  const [reason, setReason] = useState<ReasonCode | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [reconnect, setReconnect] = useState(false);
  const { ask, confirmUi } = useConfirm();

  const status = (error as { status?: number } | undefined)?.status;
  if (error && hidesSection(status)) return null;
  if (error) return <p className="px-1 text-13 text-accent-red-ink" data-testid="lifecycle-load-error">{t('loadError')}</p>;
  if (!data) return null;

  const stand = standOf(data.state);
  const actions = actionsFor(data.state, canAdmin);
  const events = newestFirst(data.events ?? []);
  const reasonOfStand = stand === 'left' ? data.state.leftReason : stand === 'active' ? null : data.state.availabilityReason;

  const open = (a: LifecycleAction) => { setForm((cur) => (cur === a ? null : a)); setReason(null); setNote(''); setErr(null); setDone(false); };

  const submit = async (a: LifecycleAction) => {
    setBusy(true); setErr(null);
    try {
      const body: Record<string, string> = { action: a };
      if (reason && takesReason(a)) body.reason = reason;
      if (note.trim()) body.note = note.trim().slice(0, NOTE_MAX);
      const res = await fetch(key, { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify(body) });
      const out = await res.json().catch(() => ({})) as { code?: string; error?: string; needsWatchReconnect?: boolean };
      if (!res.ok) { setErr(t(`err.${errorKeyOf(out.code ?? out.error)}` as never)); return; }
      setDone(true); setForm(null); setReconnect(!!out.needsWatchReconnect);
      void mutate();
      onChanged?.();
    } catch {
      setErr(t('err.failed'));
    } finally { setBusy(false); }
  };

  const confirmText = (a: LifecycleAction) =>
    t(`confirm.${a === 'returned' && stand === 'left' ? 'returnedFromLeft' : a}` as 'confirm.left', { name: name || '—' });

  return (
    <section className="mt-5" dir="rtl" data-testid="membership-status" aria-labelledby={`lc-title-${athleteId}`}>
      <p id={`lc-title-${athleteId}`} className="px-1 pb-1.5 text-[13px] font-semibold text-ink-400">{t('title')}</p>
      <div className="space-y-3 rounded-2xl bg-card p-3.5">
        <div>
          {data.tenure && (
            <p className="text-[16px] font-bold text-ink-700" data-testid="lifecycle-tenure">
              {t(data.tenure.endedAt ? 'tenureEnded' : 'tenure', { n: data.tenure.months })}
            </p>
          )}
          <p className="text-[12.5px] text-ink-400">
            {data.tenure && t('since', { date: dayLabel(data.tenure.since) })}
            {data.tenure?.endedAt && <> · {t('endedOn', { date: dayLabel(data.tenure.endedAt) })}</>}
          </p>
          <p className={cn('mt-1 text-[14px] font-semibold', stand === 'active' ? 'text-accent-900' : stand === 'left' ? 'text-accent-red-ink' : 'text-amber-800')} data-testid="lifecycle-stand">
            {t('stateLine', { stand: t(`stand.${stand}`) })}
            {reasonOfStand && t.has(`reason.${reasonOfStand}` as never) && <span className="font-normal text-ink-500"> · {t(`reason.${reasonOfStand}` as never)}</span>}
          </p>
        </div>

        {reconnect && <p role="status" className="rounded-xl bg-brand-600/10 px-3 py-2 text-13 text-brand-600" data-testid="lifecycle-reconnect">{t('reconnect')}</p>}
        {done && !reconnect && <p role="status" className="text-13 font-semibold text-accent-900">{t('done')}</p>}

        {actions.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {actions.map((a) => (
              <button key={a} type="button" disabled={busy} onClick={() => open(a)} aria-pressed={form === a}
                className={cn('min-h-[40px] rounded-pill px-3.5 text-[13.5px] font-semibold disabled:opacity-60',
                  form === a ? 'bg-ink-900 text-white' : a === 'left' ? 'bg-page text-accent-red-ink' : 'bg-page text-brand-600')}>
                {t(`act.${a}`)}
              </button>
            ))}
          </div>
        )}
        {!canAdmin && me && <p className="text-2xs text-ink-400">{t('adminOnly')}</p>}

        {form && (
          <div className="space-y-2.5 rounded-xl bg-page p-3" data-testid="lifecycle-form">
            {takesReason(form) && (
              <fieldset>
                <legend className="mb-1.5 text-13 font-bold text-ink-500">{t('reasonLabel')}</legend>
                <div className="flex flex-wrap gap-1.5" role="radiogroup">
                  {reasonsFor(form).map((r) => (
                    <button key={r} type="button" role="radio" aria-checked={reason === r} onClick={() => setReason((cur) => (cur === r ? null : r))}
                      className={cn('min-h-[36px] rounded-pill px-3 text-13 font-semibold', reason === r ? 'bg-ink-900 text-white' : 'bg-card text-brand-600')}>
                      {t(`reason.${r}`)}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
            <label className="block">
              <span className="mb-1 flex justify-between text-13 font-bold text-ink-500">
                <span>{t('noteLabel')}</span>
                <span className="font-normal text-ink-400">{t('noteCount', { n: note.length, max: NOTE_MAX })}</span>
              </span>
              <textarea value={note} onChange={(e) => setNote(e.target.value.slice(0, NOTE_MAX))} maxLength={NOTE_MAX} rows={2} dir="auto"
                placeholder={t('notePlaceholder')} className="w-full rounded-xl bg-card px-3 py-2 text-[15px] text-ink-700" />
            </label>
            <div className="flex gap-2">
              <button type="button" disabled={busy} onClick={() => ask(confirmText(form), () => void submit(form), t('confirmYes'))}
                className="min-h-[46px] flex-1 rounded-2xl bg-brand-600 text-[15px] font-bold text-white disabled:opacity-60">
                {busy ? t('saving') : t('continue')}
              </button>
              <button type="button" onClick={() => setForm(null)} className="min-h-[46px] flex-1 rounded-2xl bg-card text-[15px] font-bold text-ink-700">{t('cancel')}</button>
            </div>
          </div>
        )}
        {err && <p role="alert" className="text-13 font-bold text-accent-red-ink" data-testid="lifecycle-error">{err}</p>}

        <div>
          <p className="mb-1 text-13 font-bold text-ink-500">{t('historyTitle')}</p>
          {!data.historyAvailable ? (
            <p className="text-13 text-ink-400">{t('historyPending')}</p>
          ) : events.length === 0 ? (
            <p className="text-13 text-ink-400">{t('historyEmpty')}</p>
          ) : (
            <ol className="divide-y divide-page" data-testid="lifecycle-history">
              {events.map((e) => (
                <li key={e.id} className="py-2">
                  <p className="text-[14px] text-ink-700">
                    <b>{t.has(`kind.${e.kind}` as never) ? t(`kind.${e.kind}` as never) : e.kind}</b>
                    {e.reason && t.has(`reason.${e.reason}` as never) && <> · {t(`reason.${e.reason}` as never)}</>}
                    <span className="text-ink-400"> · {dayLabel(e.effectiveOn)}</span>
                  </p>
                  <p className="text-2xs text-ink-400">
                    {e.actorName && <span dir="auto">{t('by', { name: e.actorName })}</span>}
                    {e.backfilled && <>{e.actorName ? ' · ' : ''}{t('backfilled')}</>}
                  </p>
                  {e.note && <p className="mt-0.5 text-13 text-ink-500" dir="auto">{e.note}</p>}
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
      {confirmUi}
    </section>
  );
}
