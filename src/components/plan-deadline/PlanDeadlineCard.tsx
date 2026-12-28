'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmSheet } from '@/components/ui';
import { ADMIN_BASE } from '@/components/web-admin/nav';
import { academyTraineeUrl } from '@/lib/academy/deep-links';
import { useApi } from '@/lib/api';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { useFeature } from '@/lib/features/use-feature';
import type { DeadlineCard, MissingTrainee } from '@/lib/plan-builder/deadline';
import { cn } from '@/lib/utils';
import { WIDE } from '@/lib/web-admin/planner-door';

// Item 145 (drawing madregot-plan-deadline), staff's home, Friday and Saturday: whose plan for the coming week is not in yet.
// A coach sees their own, a manager sees by coach. Everything comes from GET /api/plan-builder/deadline; with the switch off
// nothing is asked.

const NAMES = 3;
const TZ = 'Asia/Jerusalem';
const short = (day: string) => { const [, m, d] = day.split('-').map(Number); return `${d}.${m}`; };

export function PlanDeadlineCard({ enabled }: { enabled: boolean }) {
  const on = useFeature('coach_plan_deadline');
  const table = useFeature('web_admin');
  const t = useTranslations('planDeadline');
  const locale = useLocale();
  const { data, mutate } = useApi<{ card: DeadlineCard | null }>(enabled && on ? '/api/plan-builder/deadline' : null, { refreshInterval: 5 * 60_000 });
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<'failed' | 'backFailed' | null>(null);
  const c = data?.card;
  if (!enabled || !on || !c) return null;

  const manager = c.view === 'manager';
  const date = `\u2066${short(c.week)}\u2069`;
  const when = (iso: string) => {
    const at = new Date(iso);
    const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(at.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short' }));
    return { day: t(`day${dow}`), at: at.toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }), message: c.messageApproval ?? 'goes' };
  };
  const names = (list: MissingTrainee[]) => {
    const shown = new Intl.ListFormat(locale, { type: 'unit', style: 'short' }).format(list.slice(0, NAMES).map((m) => (m.lost ? t('nameLost', { name: m.name }) : m.draft ? t('nameDraft', { name: m.name }) : m.name)));
    return t('missing', { names: list.length > NAMES ? t('more', { names: shown, n: list.length - NAMES }) : shown });
  };
  // The week table is where an hour can be chosen, on a computer; the pages before it are for a phone.
  const inTable = table && typeof window !== 'undefined' && window.matchMedia?.(WIDE).matches;
  const clubUrl = inTable ? `${ADMIN_BASE}/workouts?week=${c.week}` : '/dashboard/plan/new?week=1';
  const traineeUrl = (id: string) => (inTable ? `${ADMIN_BASE}/workouts?week=${c.week}&athleteId=${encodeURIComponent(id)}` : academyTraineeUrl(id));

  const clubIn = c.club?.state === 'out' || c.club?.state === 'timed';
  const mine = c.trainees;
  const one = !manager && (!c.club || clubIn) && mine?.missing.length === 1 ? mine.missing[0] : null;
  const enterUrl = c.club && !clubIn ? clubUrl : one ? traineeUrl(one.id) : '/dashboard/academy';
  const rows = manager && c.late ? c.coaches.filter((x) => x.done < x.total) : c.coaches;
  const hours = Math.max(0, Math.floor((Date.parse(c.deadline) - Date.now()) / 3_600_000));

  const setOff = async (off: boolean) => {
    const said = off ? 'failed' : 'backFailed';
    setBusy(true); setFailed(null);
    try {
      const res = await fetch('/api/plan-builder/deadline', { method: 'PUT', headers: await bearerHeaders(true), body: JSON.stringify({ week: c.week, off }) });
      if (!res.ok) setFailed(said);
      await mutate();
    } catch { setFailed(said); } finally { setBusy(false); }
  };

  const link = 'inline-flex min-h-11 items-center text-sm font-bold text-ink-900 underline';
  return (
    <section className="mb-4 rounded-[22px] bg-card p-4" aria-label={t('title', { date })}>
      <span className="inline-block rounded-full bg-page px-2.5 py-1 text-xs font-bold text-ink-700">{t('staffOnly')}</span>
      <h2 className="mt-2 text-lg font-bold text-ink-900">{t('title', { date })}</h2>

      {c.off ? (
        <>
          <p className="mt-2 text-sm text-ink-900">{t('offSaid')}</p>
          <p className="mt-0.5 text-sm text-ink-700">{t('offNote')}</p>
          {c.mayOff && <button type="button" className={link} disabled={busy} onClick={() => void setOff(false)}>{t('back')}</button>}
        </>
      ) : c.done ? (
        <div className="mt-3 rounded-2xl bg-page px-3 py-3">
          <b className="block text-[15px] text-ink-900"><span aria-hidden>✓ </span>{t('allIn')}</b>
          {c.outAt && <span className="mt-1 block text-13 text-ink-700">{t(c.club ? (mine || c.coaches.length ? 'allOutBoth' : 'allOutClub') : 'allOutTrainees', when(c.outAt))}</span>}
        </div>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-2xl bg-[#FFF3DC] px-3 py-2.5 text-sm text-[#7A4B00]">
            <b>{c.late ? t('passed') : t(manager ? 'dueManager' : 'due')}</b>
            {!c.late && <span>{t('left', { hours })}</span>}
            {c.late && manager && rows.length > 0 && <span className="w-full">{t('missingAt', { n: rows.length })}</span>}
            {c.late && <span className="w-full">{t('lateGoes')}</span>}
          </div>
          <ul className="mt-1 divide-y divide-page">
            {c.club && !(manager && c.late && clubIn) && (
              <Row title={t('club')} href={clubIn ? undefined : clubUrl}
                sub={c.club.state === 'timed' && c.club.at ? t('outAt', when(c.club.at)) : c.club.lost ? t('lost') : t(manager ? 'clubCoaches' : 'clubWho')}
                end={c.club.state === 'timed' ? `✓ ${t('timed')}` : c.club.state === 'out' ? `✓ ${t('entered')}` : t(c.club.state === 'draft' ? 'draft' : 'notYet')} />
            )}
            {mine && <Row title={t('mine')} href={mine.missing.length ? '/dashboard/academy' : undefined}
              sub={mine.missing.length ? names(mine.missing) : `✓ ${t('none')}`} end={t('count', { done: mine.done, total: mine.total })} />}
            {rows.map((x) => (
              <Row key={x.id} title={x.name} end={t('count', { done: x.done, total: x.total })}
                sub={x.done === x.total ? `✓ ${t('none')}` : x.missing?.length ? names(x.missing) : t('missingN', { n: x.total - x.done })} />
            ))}
            {c.noCoach > 0 && <Row title={t('noCoach')} sub={t('noCoachSub')} end={t('trainees', { n: c.noCoach })} />}
          </ul>
          {!manager && <Link href={enterUrl} className="mt-3 flex min-h-12 items-center justify-center rounded-full bg-ink-900 px-4 text-[15px] font-bold text-white">{c.club && !clubIn ? t('enterClub') : one ? t('enterOf', { name: one.name }) : t('enter')}</Link>}
          {c.mayOff && <button type="button" className={link} disabled={busy} onClick={() => setAsking(true)}>{t('off')}</button>}
        </>
      )}
      {failed && <p role="alert" className="mt-1 text-13 text-accent-red">{t(failed)}</p>}
      <ConfirmSheet open={asking} onOpenChange={setAsking} title={t('offAsk', { date })} description={t('offText')} confirmLabel={t('offYes')} cancelLabel={t('cancel')} danger={false}
        onConfirm={() => { setAsking(false); void setOff(true); }} />
    </section>
  );
}

function Row({ title, sub, end, href }: { title: string; sub: string; end: string; href?: string }) {
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <b className="block text-[15px] text-ink-900">{title}</b>
        <span className="block text-13 text-ink-700">{sub}</span>
      </span>
      <span className="shrink-0 text-13 font-bold text-ink-900">{end}</span>
    </>
  );
  const cls = cn('flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 py-2.5');
  return <li>{href ? <Link href={href} className={cls}>{body}</Link> : <div className={cls}>{body}</div>}</li>;
}
