'use client';

import { useState } from 'react';
import { Footprints } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { useWeekPlan, weekPlanUrl } from '@/lib/week-choice-client';
import { LoadError } from '@/components/ui';
import { cn, memberPackName } from '@/lib/utils';
import { LOGS_WITHIN_DAYS } from '@/lib/academy/no-data';
import { StaffBack } from '@/components/staff/StaffBack';
import { BULK_TEXT_MAX, LAST_RUN_LOOKBACK_DAYS, type NotRunPerson, type NotRunResult } from '@/lib/admin/not-run';
import { dryRunBody, dryRunErrorKey, filterChips, shortDay, splitNotRun, type DryRunResult } from '@/lib/admin/not-run-view';

// ═════════════════════════════════════════════════════════════════════════════
// ניהול ← כלי צוות ← מי עוד לא רץ (task 251): active members with no run this activity
// week (Monday), per pack, each with the last run day; and a message composer whose only
// button is a DRY RUN — who would get it, how (push / inbox only / muted) and the copy as
// it would read. Nothing is sent: the API refuses dryRun:false (#254).
// Staff only (requireStaffCaller); anyone else gets 403 and sees no names.
// ═════════════════════════════════════════════════════════════════════════════

export default function NotRunPage() {
  const t = useTranslations('staffNotRun');
  const th = useTranslations('staffHub');
  const [group, setGroup] = useState('all');
  const weekPlan = useWeekPlan();
  const { data, error, isLoading, mutate } = useApi<NotRunResult>(weekPlanUrl(`/api/admin/not-run${group === 'all' ? '' : `?group=${encodeURIComponent(group)}`}`, weekPlan));
  // The chips come from the unfiltered list, so picking a pack doesn't make the others vanish.
  const { data: everyone } = useApi<NotRunResult>(weekPlanUrl('/api/admin/not-run', weekPlan));
  const split = data && splitNotRun(data);
  const status = (error as { status?: number } | undefined)?.status;

  return (
    <div className="pb-10" dir="rtl">
      <StaffBack />
      <div className="flex items-center gap-3 pb-3">
        <span className="grid h-[44px] w-[44px] place-items-center rounded-[12px] bg-[#FF5315] text-white"><Footprints className="h-6 w-6" aria-hidden /></span>
        <h1 className="text-[28px] font-extrabold tracking-[-0.4px] text-ink-900">{t('title')}</h1>
      </div>

      {error && !data && (
        status === 403 || status === 401
          ? <p role="alert" className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-600">{th('staffOnly')}</p>
          : <LoadError title={th('loadFailed')} onRetry={() => { void mutate(); }} />
      )}
      {(isLoading || weekPlan === null) && !data && <div data-testid="notrun-loading" className="h-48 animate-pulse rounded-[16px] bg-card" />}

      {data && split && (
        <>
          <div role="radiogroup" aria-label={t('packFilter')} className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-3">
            {filterChips(everyone ?? data).map((c) => (
              <button key={c.value} type="button" role="radio" aria-checked={group === c.value} onClick={() => setGroup(c.value)}
                className={cn('min-h-[44px] shrink-0 rounded-full px-3.5 text-[13.5px] font-bold', group === c.value ? 'bg-ink-900 text-white' : 'bg-card text-ink-700')}>
                <bdi>{c.all ? t('all') : c.name ? memberPackName(c.name) : th('noPack')}</bdi> <span className="tabular-nums opacity-70">{c.count}</span>
              </button>
            ))}
          </div>

          {/* "Everyone has run" is said only when it is known about everyone. */}
          {(split.notRun > 0 || split.notConnected.length < split.members || split.members === 0) && (
            <p className="px-1 pb-2 text-[15px] font-bold text-ink-700">
              {split.notRun > 0 ? t('summary', { notRun: split.notRun, members: split.members }) : split.notConnected.length ? t('allConnectedRan') : t('allRan')}
            </p>
          )}

          {split.groups.filter((g) => g.notRun > 0).map((g) => (
            <section key={g.groupId ?? 'none'} className="mb-3">
              <p className="px-1 pb-1.5 text-[12.5px] font-extrabold text-ink-500"><bdi>{g.name ? memberPackName(g.name) : th('noPack')}</bdi> · {t('packLine', { notRun: g.notRun, members: g.members })}</p>
              <ul className="overflow-hidden rounded-[16px] bg-card">
                {g.people.map((p) => <PersonRow key={p.id} person={p} />)}
              </ul>
            </section>
          ))}

          {split.notConnected.length > 0 && (
            <section data-testid="not-connected" className="mb-3">
              <p className="px-1 text-[12.5px] font-extrabold text-ink-500">{t('notConnected')} · <span className="tabular-nums">{split.notConnected.length}</span></p>
              <p className="px-1 pb-1.5 text-[12px] text-ink-400">{t('notConnectedNote', { days: LOGS_WITHIN_DAYS })}</p>
              <ul className="overflow-hidden rounded-[16px] bg-card">
                {split.notConnected.map((p) => <PersonRow key={p.id} person={p} pack={p.pack ? memberPackName(p.pack) : th('noPack')} />)}
              </ul>
            </section>
          )}

          {split.notRun > 0 && <Composer group={group} />}
        </>
      )}
    </div>
  );
}

function PersonRow({ person: p, pack }: { person: NotRunPerson; pack?: string }) {
  const t = useTranslations('staffNotRun');
  const day = shortDay(p.lastRunDate);
  return (
    <li data-person={p.id} className="flex items-center gap-2.5 border-t-[0.5px] border-black/[0.07] px-3 py-2.5 first:border-t-0">
      <b dir="auto" className="min-w-0 flex-1 truncate text-[14px] text-ink-900">{p.name}</b>
      {pack && <small className="shrink-0 text-[12px] text-ink-400"><bdi>{pack}</bdi></small>}
      <small className={cn('shrink-0 text-[12px]', day || pack ? 'text-ink-400' : 'font-bold text-[#C2410C]')}>
        {day ? t('lastRun', { day }) : t('noRun', { days: LAST_RUN_LOOKBACK_DAYS })}
      </small>
    </li>
  );
}

function Composer({ group }: { group: string }) {
  const t = useTranslations('staffNotRun');
  const weekPlan = useWeekPlan();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DryRunResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setErr(null); setResult(null);
    try {
      const res = await fetch(weekPlanUrl('/api/admin/not-run/message', weekPlan === true)!, {
        method: 'POST', headers: await apiHeaders(true), body: JSON.stringify(dryRunBody(text.trim(), group)),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) setErr(t(`err_${dryRunErrorKey(res.status)}`));
      else setResult(body as DryRunResult);
    } catch {
      setErr(t('err_failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="mt-5 rounded-[16px] bg-card p-3.5">
      <label htmlFor="notrun-text" className="block pb-1.5 text-[14px] font-extrabold text-ink-900">{t('composeLabel')}</label>
      <textarea id="notrun-text" value={text} maxLength={BULK_TEXT_MAX} onChange={(e) => setText(e.target.value)} rows={3} dir="auto"
        placeholder={t('placeholder')}
        className="w-full rounded-xl border border-black/10 bg-page px-3 py-2 text-[15px] focus:outline-none focus:ring-2 focus:ring-brand-600" />
      <div className="flex items-center justify-between gap-2 pt-2">
        <small className="text-[12px] tabular-nums text-ink-400">{text.trim().length}/{BULK_TEXT_MAX}</small>
        <button type="button" onClick={run} disabled={busy || !text.trim()}
          className="min-h-[44px] rounded-full bg-brand-600 px-4 text-[14px] font-bold text-white disabled:opacity-40">
          {busy ? t('checking') : t('dryRun')}
        </button>
      </div>
      <p className="pt-1 text-[12px] text-ink-400">{t('dryRunNote')}</p>
      {err && <p role="alert" className="mt-2 rounded-[12px] bg-[#FEF2F2] px-3 py-2 text-[13px] text-[#b91c1c]">{err}</p>}
      {result && (
        <div data-testid="dryrun-result" className="mt-3 space-y-2">
          <div className="rounded-[14px] border border-black/10 bg-page px-3 py-2.5">
            <small className="block text-[11px] font-bold text-ink-400">{t('previewLabel')}</small>
            <b dir="auto" className="block text-[14px] text-ink-900">{result.preview.he.title}</b>
            <span dir="auto" className="block whitespace-pre-wrap text-[13.5px] text-ink-700">{result.preview.he.body}</span>
          </div>
          <p className="text-[13px] font-bold text-ink-700">
            {result.recipients === 0 ? t('resultNone')
              : t('resultSummary', { recipients: result.recipients, push: result.push.length, inbox: result.inboxOnly.length, muted: result.muted.length })}
          </p>
          {([['viaPush', result.push], ['viaInbox', result.inboxOnly], ['viaMuted', result.muted]] as const).map(([key, people]) => people.length > 0 && (
            <p key={key} data-via={key} className="text-[12.5px] text-ink-600"><b>{t(key)}:</b> <bdi>{people.map((p) => p.name).join(', ')}</bdi></p>
          ))}
          <p className="text-[11.5px] tabular-nums text-ink-400">{t('limitLine', { used: result.limit.used, perHour: result.limit.perHour })}</p>
        </div>
      )}
    </section>
  );
}
