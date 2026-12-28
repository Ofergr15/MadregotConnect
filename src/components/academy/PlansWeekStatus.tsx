'use client';

import { useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { WatchNotes, type WatchNoteSource } from '@/components/WatchNotes';
import { useApi, apiHeaders } from '@/lib/api';
import { gotNoAnswer } from '@/lib/no-answer';
import { cn } from '@/lib/utils';
import { SizedImg } from '@/components/SizedImg';
import { SaveFailed, LoadError } from '@/components/ui';
import type { DispatchReport } from '@/lib/academy/dispatch';
import {
  buildPlanWeekStatus,
  resendErrorText,
  type DispatchRosterEntry,
  type WeekStatusExtras,
  type WeekStatusRow,
} from '@/lib/academy/week-status';
import { initialsOf, type AcademyMember, type AcademyMembersResponse } from './types';
import { scoped } from '@/lib/academy/client-scope';

// ── תוכניות → השבוע: did this week reach the watches? ─────────────────────────
//
// Mockup v5, phone 4. Three tiles — sent (Garmin took it: whether it is on the watch itself is not known), sent and did not go, no plan yet —
// and under them ONLY the people who need something, each with the one button that
// fixes it: "לשלוח שוב" (POST /api/academy/dispatch/resend, the trainee's own saved
// plan) or "לבנות" (the shell opens the composer on them). Everything else stays off
// the screen: a list of fourteen names where twelve need nothing is how the two who do
// get missed. The folding is `buildPlanWeekStatus` (lib/academy/week-status.ts, tested).

type DispatchResponse = DispatchReport & { weekStart?: string; roster?: DispatchRosterEntry[] };

/**
 * "לשלוח שוב" for one trainee and week. Shared with the watches screen so both
 * buttons are one behaviour. `onSent` refetches whatever the caller is showing.
 */
export function ResendButton({
  athleteId,
  weekStart,
  onSent,
  onSending,
  className,
}: {
  athleteId: string;
  /** The week the row was read for. Give the button a key with the person and the week: what it says is about both. */
  weekStart: string;
  onSent?: () => void;
  /** A send left, and its answer came (or did not). */
  onSending?: (on: boolean) => void;
  className?: string;
}) {
  const t = useTranslations('plansWeekStatus');
  const tDoubt = useTranslations('publish'); // the one "no answer" sentence
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'unclear' | { error: string }>('idle');
  const [said, setSaid] = useState<WatchNoteSource[]>([]);
  const send = async () => {
    setState('busy');
    onSending?.(true);
    try {
      const res = await fetch('/api/academy/dispatch/resend', {
        method: 'POST',
        headers: await apiHeaders(true),
        body: JSON.stringify({ athleteId, weekStart }),
      }).catch(() => null);
      const body = await res?.json().catch(() => null);
      if (!res || gotNoAnswer(res, body)) { setState('unclear'); return; }
      if (!res.ok) {
        setState({ error: body?.blame === 'reconnect' ? t('garminNotConnected') : resendErrorText(body?.error, body?.message) });
        return;
      }
      setSaid(body ? [body] : []);
      setState('sent');
      onSent?.();
    } catch {
      setState({ error: resendErrorText(null) });
    } finally {
      onSending?.(false);
    }
  };

  if (state === 'sent') {
    return (
      <span className="inline-flex shrink-0 flex-col items-end">
        <span className={cn('inline-flex min-h-[44px] shrink-0 items-center gap-1 px-2 text-xs font-extrabold text-accent-900', className)}>
          <Check className="h-4 w-4" />{t('sent')}
        </span>
        <WatchNotes results={said} className="max-w-[190px] text-end text-xs text-ink-700" />
      </span>
    );
  }
  const error = typeof state === 'object' ? state.error : null;
  const button = (
    <button
      type="button"
      onClick={() => void send()}
      disabled={state === 'busy'}
      className={cn(
        'min-h-[44px] shrink-0 rounded-xl px-3 text-xs font-extrabold disabled:opacity-60',
        error ? 'bg-accent-red/10 text-accent-red-ink' : 'bg-brand-600/10 text-brand-600',
        className,
      )}
    >
      {state === 'busy' ? t('sending') : error ? t('resendRetry', { error }) : t('resend')}
    </button>
  );
  if (state !== 'unclear') return button;
  return <span className="flex max-w-[190px] shrink-0 flex-col items-end gap-1">{button}<SaveFailed text={tDoubt('noAnswer')} /></span>;
}

export function BuildButton({ onClick, className }: { onClick: () => void; className?: string }) {
  const t = useTranslations('plansWeekStatus');
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn('min-h-[44px] shrink-0 rounded-xl bg-brand-600 px-3.5 text-xs font-extrabold text-white', className)}
    >
      {t('build')}
    </button>
  );
}

const TILES = [
  { key: 'delivered', labelKey: 'tileDelivered', tone: 'bg-accent-600/10 text-accent-900' },
  { key: 'undelivered', labelKey: 'tileUndelivered', tone: 'bg-accent-red/10 text-accent-red-ink' },
  { key: 'noPlan', labelKey: 'tileNoPlan', tone: 'bg-page text-ink-500' },
] as const;

/** The pure view, for the preview and for any caller that already holds the data. */
export function PlansWeekStatusView({
  roster,
  report,
  members,
  weekStart,
  onBuild,
  onChanged,
  onSending,
}: {
  roster: DispatchRosterEntry[];
  report: Pick<DispatchReport, 'rows'> | null;
  members?: AcademyMember[];
  weekStart: string;
  onBuild: (athleteId: string) => void;
  onChanged?: () => void;
  onSending?: (on: boolean) => void;
}) {
  const t = useTranslations('plansWeekStatus');
  const byId = useMemo(() => new Map((members ?? []).map((m) => [m.athleteId, m])), [members]);
  const status = useMemo(() => {
    const extras = new Map<string, WeekStatusExtras>();
    for (const m of members ?? []) extras.set(m.athleteId, { academyJoinedOn: m.academyJoinedOn, hasBand: !!m.band });
    return buildPlanWeekStatus(roster, report, { weekStart, extras });
  }, [roster, report, members, weekStart]);

  const values = { delivered: status.delivered, undelivered: status.undelivered, noPlan: status.noPlan };

  return (
    <div className="space-y-2.5" dir="rtl">
      <div className="rounded-card bg-card px-3.5 py-3">
        <div className="flex items-baseline justify-between">
          <h3 className="text-[15px] font-extrabold text-ink-900">{t('title')}</h3>
          <span className="text-xs font-bold text-ink-400">
            {status.total === 1
              ? t('oneTrainee')
              : t.rich('trainees', { count: status.total, n: (chunks) => <bdi dir="ltr">{chunks}</bdi> })}
          </span>
        </div>
        <div className="mt-2.5 grid grid-cols-3 gap-1.5">
          {TILES.map((tile) => (
            <div key={tile.key} className={cn('rounded-2xl px-1.5 py-2.5 text-center', tile.tone)}>
              <b className="block text-[22px] font-black leading-none tabular-nums"><bdi dir="ltr">{values[tile.key]}</bdi></b>
              <span className="mt-1 block text-xs font-bold leading-tight">{t(tile.labelKey)}</span>
            </div>
          ))}
        </div>
      </div>

      {status.needs.length > 0 ? (
        <div className="overflow-hidden rounded-card bg-card divide-y divide-page">
          {status.needs.map((row) => (
            <NeedRow
              key={`${row.weekStart} ${row.athleteId}`}
              row={row}
              member={byId.get(row.athleteId)}
              onBuild={onBuild}
              onChanged={onChanged}
              onSending={onSending}
            />
          ))}
        </div>
      ) : status.total > (status.monitorOnly?.length ?? 0) ? (
        <div className="rounded-card bg-card px-3.5 py-3">
          <p className="text-sm font-semibold text-accent-900">{t('allDelivered')}</p>
        </div>
      ) : null}
      {status.monitorOnly && <p className="px-1 text-xs text-ink-500">{t('monitorOnly', { names: status.monitorOnly.join(', ') })}</p>}
    </div>
  );
}

function NeedRow({
  row,
  member,
  onBuild,
  onChanged,
  onSending,
}: {
  row: WeekStatusRow;
  member?: AcademyMember;
  onBuild: (athleteId: string) => void;
  onChanged?: () => void;
  onSending?: (on: boolean) => void;
}) {
  const failed = row.kind === 'undelivered';
  return (
    <div className="flex min-h-[56px] items-center gap-2.5 px-3 py-1.5">
      <span className="relative shrink-0">
        {member?.avatarUrl ? (
          <SizedImg src={member.avatarUrl} px={36} alt="" className="h-9 w-9 rounded-full object-cover" />
        ) : (
          <span className="grid h-9 w-9 place-items-center rounded-full bg-brand-600/15 text-xs font-extrabold text-brand-600">
            {initialsOf(row.name)}
          </span>
        )}
        {failed && <span className="absolute -bottom-px -left-px h-3 w-3 rounded-full bg-accent-red ring-2 ring-card" aria-hidden />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-extrabold text-ink-900" dir="auto">{row.name}</span>
        <span className="block text-xs leading-snug text-ink-400">{row.reason}</span>
      </span>
      {row.kind === 'no_plan'
        ? <BuildButton onClick={() => onBuild(row.athleteId)} />
        : row.canResend
          ? <ResendButton athleteId={row.athleteId} weekStart={row.weekStart} onSent={onChanged} onSending={onSending} />
          : null}
    </div>
  );
}

/** The fetching wrapper. Staff-only (the dispatch route scopes a coach to their own trainees). */
export function PlansWeekStatus({
  weekStart,
  onBuild,
  members: membersProp,
  onSending,
}: {
  weekStart: string;
  onBuild: (athleteId: string) => void;
  onSending?: (on: boolean) => void;
  /** The shell's members payload, when it already holds it; fetched otherwise. */
  members?: AcademyMember[];
}) {
  const { data, error, mutate } = useApi<DispatchResponse>(scoped(`/api/academy/dispatch?weekStart=${encodeURIComponent(weekStart)}`), { keepPreviousData: false });
  const { data: membersData } = useApi<AcademyMembersResponse>(
    membersProp ? null : scoped(`/api/academy/members?weekStart=${encodeURIComponent(weekStart)}`),
  );
  const members = membersProp ?? membersData?.members;
  const t = useTranslations('plansWeekStatus');

  // A failed refresh keeps the list, and the resend that may be running in it.
  if (error && !data) return <LoadError title={t('loadError')} onRetry={() => { void mutate(); }} />;
  // The answer of another week is not this week's list: its buttons would be about people and days nobody sees.
  if (!data || (data.weekStart && data.weekStart !== weekStart)) return <div className="h-[132px] animate-pulse rounded-card bg-card/60" aria-busy />;
  return (
    <PlansWeekStatusView
      roster={data.roster ?? []}
      report={data}
      members={members}
      weekStart={weekStart}
      onBuild={onBuild}
      onChanged={() => { void mutate(); }}
      onSending={onSending}
    />
  );
}
