'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeftRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { cn, memberPackName, resolveGroup } from '@/lib/utils';
import { EmptyState, LoadError, PartialNote, Spinner } from '@/components/ui';
import { StaffBack } from '@/components/staff/StaffBack';
import type { MoveSummary } from '@/lib/groups/pack-move-api';
import { lackingLines, movableRunners, moveErrorKey, moveRequest, watchLine } from '@/lib/groups/pack-move-view';

// ═════════════════════════════════════════════════════════════════════════════
// ניהול ← כלי צוות ← העברת רץ לדבוקה (task 252) over POST /api/admin/pack-move (#260).
// Two steps, always: "מה ישתנה?" sends a dry run and shows the whole effect — from/to,
// from which day, what happens on the watch, a cancelled Saturday change, whether the
// runner is told — and only then "כן, להעביר" sends the same body for real.
// Staff only (requireStaffCaller); ?athlete=<id> opens with that runner picked.
// ═════════════════════════════════════════════════════════════════════════════

interface RosterRow { id: string; name: string | null; status?: string | null; groupId: string | null }
interface GroupRow { id: string; name: string | null; testOnly?: boolean }

type Phase = { kind: 'idle' } | { kind: 'checking' } | { kind: 'preview'; summary: MoveSummary } | { kind: 'moving'; summary: MoveSummary } | { kind: 'done'; summary: MoveSummary; name: string };

export default function PackMovePage() {
  const t = useTranslations('staffPackMove');
  const th = useTranslations('staffHub');
  const { data: rosterBody, error, mutate } = useApi<{ athletes?: RosterRow[] }>('/api/athletes');
  const roster = rosterBody?.athletes;
  const { data: groupsBody, error: groupsError, mutate: retryGroups } = useApi<{ groups?: GroupRow[] }>('/api/groups');
  const groups = useMemo(() => [...(groupsBody?.groups ?? [])].sort((a, b) => {
    const la = resolveGroup(a.name).index, lb = resolveGroup(b.name).index;
    return (la < 0 ? 99 : la) - (lb < 0 ? 99 : lb) || (a.name ?? '').localeCompare(b.name ?? '', 'he');
  }), [groupsBody]);
  const [q, setQ] = useState('');
  const [athleteId, setAthleteId] = useState<string | null>(null);
  const [to, setTo] = useState<string | null | undefined>(undefined);   // undefined = not chosen; null = no pack
  const [reason, setReason] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { setAthleteId(new URLSearchParams(window.location.search).get('athlete')); }, []);
  const list = roster ?? [];
  const person = list.find((a) => a.id === athleteId) ?? null;
  // Not read is not "no pack": then nothing is said about somebody who has one.
  const packName = (id: string | null) => (id && !groupsBody ? '' : id ? memberPackName(groups.find((g) => g.id === id)?.name) || th('noPack') : th('noPack'));
  const status = (error as { status?: number } | undefined)?.status;

  const reset = (keepPerson = true) => { setPhase({ kind: 'idle' }); setErr(null); if (!keepPerson) { setAthleteId(null); setTo(undefined); setReason(''); } };

  const send = async (dryRun: boolean) => {
    if (!athleteId || to === undefined) return;
    const prev = phase.kind === 'preview' ? phase.summary : null;
    setErr(null);
    setPhase(dryRun || !prev ? { kind: 'checking' } : { kind: 'moving', summary: prev });
    try {
      const res = await fetch('/api/admin/pack-move', { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify(moveRequest(athleteId, to, dryRun, reason)) });
      const body = await res.json().catch(() => null);
      if (!res.ok) { setErr(t(`err_${moveErrorKey(res.status, body)}`)); setPhase(prev ? { kind: 'preview', summary: prev } : { kind: 'idle' }); return; }
      const summary = body as MoveSummary;
      if (dryRun) setPhase({ kind: 'preview', summary });
      else { setPhase({ kind: 'done', summary, name: person?.name ?? '' }); setAthleteId(null); setTo(undefined); setReason(''); void mutate(); }
    } catch {
      setErr(t('err_failed'));
      setPhase(prev ? { kind: 'preview', summary: prev } : { kind: 'idle' });
    }
  };

  if (error && !roster) {
    return (
      <div className="pb-10" dir="rtl">
        <StaffBack />
        {status === 403 || status === 401
          ? <p role="alert" className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-600">{th('staffOnly')}</p>
          : <LoadError title={th('loadFailed')} description="" onRetry={() => { void mutate(); }} />}
      </div>
    );
  }

  const summary = phase.kind === 'preview' || phase.kind === 'moving' ? phase.summary : null;
  const line = summary ? watchLine(summary) : null;
  return (
    <div className="pb-10" dir="rtl">
      <StaffBack />
      <div className="flex items-center gap-3 pb-3">
        <span className="grid h-[44px] w-[44px] place-items-center rounded-[12px] bg-brand-600 text-white"><ArrowLeftRight className="h-6 w-6" aria-hidden /></span>
        <h1 className="text-[28px] font-extrabold tracking-[-0.4px] text-ink-900">{t('title')}</h1>
      </div>

      {phase.kind === 'done' && (
        <div role="status" className="mb-3 rounded-[16px] bg-[#DCFCE7] px-4 py-3 text-[14px] font-bold text-[#15803d]">
          {t('done', { name: phase.name, to: phase.summary.to.id ? memberPackName(phase.summary.to.name) : th('noPack') })}
        </div>
      )}

      <p className="px-1 pb-1.5 text-[12.5px] font-extrabold text-ink-500">{t('whoLabel')}</p>
      {person ? (
        <div className="flex items-center gap-2.5 rounded-[16px] bg-card px-3 py-2.5">
          <b dir="auto" className="min-w-0 flex-1 truncate text-[15px] text-ink-900">{person.name}</b>
          {packName(person.groupId) && <small className="text-[12px] text-ink-400">{t('current')}: <bdi>{packName(person.groupId)}</bdi></small>}
          <button type="button" onClick={() => { setAthleteId(null); setTo(undefined); reset(); }} className="min-h-[44px] px-2 text-[13px] text-brand-600">{t('change')}</button>
        </div>
      ) : !roster ? (
        <div className="flex justify-center py-10"><Spinner /></div>
      ) : movableRunners(list, '').length === 0 ? (
        <EmptyState title={t('emptyTitle')} description={t('emptyHint')}
          action={<Link href="/dashboard/entry-queue" className="inline-flex min-h-[44px] items-center px-3 text-[14px] font-bold text-brand-600">{t('toQueue')}</Link>} />
      ) : (
        <div className="rounded-[16px] bg-card p-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('search')} aria-label={t('search')} dir="auto"
            className="min-h-[44px] w-full rounded-xl bg-page px-3 text-[15px] focus:outline-none focus:ring-2 focus:ring-brand-600" />
          <ul className="max-h-[280px] overflow-y-auto">
            {movableRunners(list, q).slice(0, 40).map((a) => (
              <li key={a.id}>
                <button type="button" data-runner={a.id} onClick={() => { setAthleteId(a.id); setTo(undefined); reset(); }}
                  className="flex min-h-[44px] w-full items-center gap-2 px-2 text-start active:bg-page">
                  <span dir="auto" className="min-w-0 flex-1 truncate text-[14px] text-ink-900">{a.name}</span>
                  <small className="text-[12px] text-ink-400"><bdi>{packName(a.groupId)}</bdi></small>
                </button>
              </li>
            ))}
            {roster && movableRunners(list, q).length === 0 && <li className="px-2 py-3 text-[13px] text-ink-400">{t('noMatch')}</li>}
          </ul>
        </div>
      )}

      {person && (
        <>
          <p className="px-1 pb-1.5 pt-4 text-[12.5px] font-extrabold text-ink-500">{t('toLabel')}</p>
          {groupsError && !groupsBody && <PartialNote onRetry={() => { void retryGroups(); }} text={t('packsUnread')} />}
          <div role="radiogroup" aria-label={t('toLabel')} className="flex flex-wrap gap-1.5">
            {[...groups.filter((g) => !g.testOnly).map((g) => ({ id: g.id as string | null, name: memberPackName(g.name) || g.name || '', hex: resolveGroup(g.name).hex })), { id: null, name: t('noPackOption'), hex: '#9ca3af' }]
              .filter((g) => g.id !== person.groupId)
              .map((g) => (
                <button key={g.id ?? 'none'} type="button" role="radio" aria-checked={to === g.id} onClick={() => { setTo(g.id); reset(); }}
                  className={cn('inline-flex min-h-[44px] items-center gap-2 rounded-full border-2 px-3.5 text-[14px] font-bold', to === g.id ? 'border-ink-900 bg-ink-900 text-white' : 'border-transparent bg-card text-ink-700')}>
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: g.hex }} aria-hidden /><bdi>{g.name}</bdi>
                </button>
              ))}
          </div>

          <label htmlFor="move-reason" className="block px-1 pb-1.5 pt-4 text-[12.5px] font-extrabold text-ink-500">{t('reasonLabel')}</label>
          <input id="move-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} dir="auto"
            className="min-h-[44px] w-full rounded-xl bg-card px-3 text-[15px] focus:outline-none focus:ring-2 focus:ring-brand-600" />

          {!summary && (
            <button type="button" onClick={() => send(true)} disabled={to === undefined || phase.kind === 'checking'}
              className="mt-4 min-h-[48px] w-full rounded-full bg-brand-600 text-[15px] font-bold text-white disabled:opacity-40">
              {phase.kind === 'checking' ? t('checking') : t('check')}
            </button>
          )}
        </>
      )}

      {err && <p role="alert" className="mt-3 rounded-[12px] bg-[#FEF2F2] px-3 py-2 text-[13px] text-[#b91c1c]">{err}</p>}

      {summary && line && (
        <section data-testid="move-summary" className="mt-4 rounded-[16px] border-[1.5px] border-brand-600/30 bg-card p-3.5">
          <p className="text-[12.5px] font-extrabold text-ink-500">{t('summaryTitle')}</p>
          <p className="pt-1 text-[16px] font-extrabold text-ink-900">
            {t('fromTo', { from: summary.from.id ? memberPackName(summary.from.name) : th('noPack'), to: summary.to.id ? memberPackName(summary.to.name) : th('noPack') })}
          </p>
          <ul className="mt-2 space-y-1.5 text-[13.5px] leading-snug text-ink-700">
            <li>{t('fromDate', { date: summary.fromDate.split('-').reverse().slice(0, 2).map(Number).join('.') })}</li>
            <li data-watch={summary.watch.reason}>⌚ {t(line.key, { days: line.days.map((d) => t(`day_${d}`)).join(', ') })}</li>
            {lackingLines(summary).map((l) => <li key={l.key}>{t(l.key, { days: l.days.map((d) => t(`day_${d}`)).join(', ') })}</li>)}
            {summary.cancelsPending && <li className="font-bold text-[#C2410C]">{t('cancelsPending', { name: memberPackName(summary.cancelsPending.name) || th('noPack') })}</li>}
            <li>{summary.notifiesRunner ? t('notifies') : t('noNotify')}</li>
          </ul>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => send(false)} disabled={phase.kind === 'moving'}
              className="min-h-[48px] flex-1 rounded-full bg-band-3-ink text-[15px] font-bold text-white disabled:opacity-50">
              {phase.kind === 'moving' ? t('moving') : t('confirm')}
            </button>
            <button type="button" onClick={() => reset()} className="min-h-[48px] rounded-full bg-page px-5 text-[15px] font-bold text-ink-700">{t('cancel')}</button>
          </div>
        </section>
      )}
    </div>
  );
}
