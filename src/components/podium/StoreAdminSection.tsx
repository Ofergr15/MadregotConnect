'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ChevronLeft, Download, Plus, ShoppingBag, Store } from 'lucide-react';
import { useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { InsetSection, InsetRow } from '@/components/ui';
import { STORE_OPEN } from '@/lib/nav-items';
import { budgetOf, itemCount, orderTotal, type Approval, type PodiumProduct, type PodiumRound, type RoundState } from '@/lib/podium/model';
import { shekelRound, useTimeLeft, whenIL } from '@/components/podium/parts';
import { CsvDownload } from '@/components/podium/CsvDownload';

type Round = PodiumRound & { state: RoundState };
interface Resp {
  round: Round | null; products: PodiumProduct[]; core: string[];
  orders: Array<{ athleteId: string | null; budget?: number | null; items: Record<string, number>; submittedAt: string | null; approval: Approval }>;
  people: Record<string, { name: string }>; error?: string;
}

// Copy lives in messages/{he,en}.json under `storeAdmin`; a round's state reads `state_<state>`.
type T = ReturnType<typeof useTranslations<'storeAdmin'>>;

const STATE_DOT: Record<RoundState, string> = {
  upcoming: 'bg-ink-300',
  open: 'bg-accent-600',
  locked: 'bg-[#FF5A1F]',
  sent: 'bg-brand-600',
};

/** A number kept left-to-right inside the sentence — `<bdi>` in the messages. */
const bdi = (chunks: React.ReactNode) => <bdi>{chunks}</bdi>;

function Fact({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="flex items-start gap-3 px-3.5 py-2.5"><span className="w-12 shrink-0 pt-0.5 text-2xs font-bold text-ink-400">{k}</span><span className="min-w-0 flex-1">{children}</span></div>;
}

/** Partly open or open to everyone — the badge. */
function reach(r: Round, t: T): { label: string; tone: string } {
  if (r.audience === 'all') return { label: t('reach_all'), tone: 'bg-accent-600 text-white' };
  if (r.audience === 'core') return { label: t('reach_core'), tone: 'bg-[#0c0c0d] text-white' };
  if (r.audience === 'me') return { label: t('reach_me'), tone: 'bg-ink-300 text-ink-900' };
  return { label: r.audience === 'admins' ? t('reach_admins') : t('reach_some', { count: r.audienceIds.length }), tone: 'bg-[#FF5A1F] text-white' };
}

/**
 * Who the round is open to, in words — names when it's a few people. Without the "open"
 * in front: both places that show it already say so ("פתוח ל", "פודיום פתוח").
 */
function audienceLine(r: Round, people: Resp['people'], t: T): string {
  if (r.audience === 'me') return t('audience_me');
  if (r.audience === 'admins') return t('audience_admins');
  if (r.audience === 'core') return t('audience_core');
  if (r.audience === 'all') return t('audience_all');
  const names = r.audienceIds.map((id) => people[id]?.name?.split(' ')[0]).filter(Boolean) as string[];
  return t('audience_some', { count: names.length, names: names.slice(0, 4).join(', '), more: Math.max(0, names.length - 4) });
}

/**
 * חנות, on the admin's ניהול (Ofer 10-26): every store in one section, each with whether it's open
 * and to whom. Today Podium is the only open one; the club store is closed to members (STORE_OPEN).
 * Under Podium: what waits for the admin — approvals, unmatched products, the stage's next step.
 */
export function StoreAdminSection({ header }: { header?: string | null } = {}) {
  const t = useTranslations('storeAdmin');
  const timeLeft = useTimeLeft();
  const { data } = useApi<Resp>('/api/admin/podium');
  const r = data?.round ?? null;
  const sent = (data?.orders ?? []).filter((o) => o.submittedAt);
  // Over the budget (no approval any more, Ofer 10-28): how many, shown so it's seen before ordering.
  const pending = r ? sent.filter((o) => orderTotal(o.items, data?.products ?? []) > budgetOf(r, o)).length : 0;
  const items = sent.reduce((s, o) => s + itemCount(o.items), 0);
  const total = sent.reduce((s, o) => s + orderTotal(o.items, data?.products ?? []), 0);
  const unmatched = (data?.products ?? []).filter((p) => p.price == null && !p.hidden).length;
  const admin = '/dashboard/store/podium/admin';
  const live = r && r.state !== 'sent';
  const todo = [
    pending > 0 && { text: t('todo_overBudget', { count: pending }), href: admin, tone: 'text-[#9A3412]' },
    r?.state === 'locked' && { text: t('todo_locked'), href: admin, tone: 'text-[#9A3412]' },
    r?.state === 'sent' && { text: r.receivedAt ? t('todo_handOut') : t('todo_receive'), href: admin, tone: 'text-brand-700' },
    r?.state === 'open' && r.autoNotify === false && (r.notifiedCount ?? 0) < (data?.core.length ?? 0) && { text: t('todo_notify', { count: (data?.core.length ?? 0) - (r.notifiedCount ?? 0) }), href: admin, tone: 'text-brand-700' },
    unmatched > 0 && { text: t('todo_unmatched', { count: unmatched }), href: `${admin}?tab=catalog`, tone: 'text-ink-600' },
  ].filter(Boolean) as Array<{ text: string; href: string; tone: string }>;

  return (
    <InsetSection header={header === undefined ? t('header') : header ?? undefined}>
      {/* ── פודיום ── */}
      <div className="p-4">
        <Link href={admin} className="flex items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#FF5A1F] text-white"><ShoppingBag className="h-5 w-5" /></span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <b className="text-[15px] text-ink-900">{t('podium')}</b>
              {r ? <span className="flex items-center gap-1 rounded-pill bg-page px-2 py-0.5 text-3xs font-extrabold text-ink-700"><i className={cn('h-1.5 w-1.5 rounded-full', STATE_DOT[r.state])} />{t(`state_${r.state}`)}</span>
                : <span className="rounded-pill bg-page px-2 py-0.5 text-3xs font-extrabold text-ink-400">{t('closed')}</span>}
            </span>
            <span className="block truncate text-2xs text-ink-500">{!data ? '…' : r ? r.title : t('noOpenOrder')}</span>
          </span>
          <ChevronLeft className="h-4 w-4 text-ink-300" />
        </Link>

        {r && (
          <>
            {/* Who, when it opens, when it closes — the three things to know at a glance (Ofer 10-26). */}
            <div className="mt-3 divide-y divide-card overflow-hidden rounded-2xl bg-page">
              <Fact k={t('fact_openTo')}>
                <span className={cn('rounded-pill px-2 py-0.5 text-2xs font-extrabold', reach(r, t).tone)}>{reach(r, t).label}</span>
                <span className="mt-0.5 block text-2xs text-ink-500">{audienceLine(r, data!.people, t)}{r.audience !== 'all' && r.audience !== 'core' ? '' : ` · ${t('people', { count: data!.core.length })}`}</span>
              </Fact>
              <Fact k={t('fact_opens')}>
                <b className="text-13 text-ink-900">{whenIL(r.opensAt)}</b>
                {r.state === 'upcoming' && <span className="block text-2xs text-ink-500">{timeLeft(r.opensAt)}</span>}
              </Fact>
              <Fact k={t('fact_closes')}>
                <b className="text-13 text-ink-900">{whenIL(r.locksAt)}</b>
                <span className="block text-2xs text-ink-500">{r.state === 'open' ? timeLeft(r.locksAt) : r.state === 'upcoming' ? '' : t('closedNoChanges')}</span>
              </Fact>
              <Fact k={t('fact_notify')}>
                <b className="text-13 text-ink-900">{r.autoNotify === false ? t('notify_manual') : t('notify_auto')}</b>
                <span className="block text-2xs text-ink-500">{t.rich('notify_sentTo', { sent: r.notifiedCount ?? 0, total: data!.core.length, bdi })}</span>
              </Fact>
            </div>
            <div className="mt-2 grid grid-cols-4 gap-1.5 text-center">
              {[[`${sent.length}/${data!.core.length}`, t('stat_sent')], [String(items), t('stat_items')], [shekelRound(total), t('stat_estimate')], [String(pending), t('stat_overBudget')]].map(([n, l], i) => (
                <div key={l} className={cn('rounded-xl py-2', i === 3 && pending ? 'bg-[#FFF1EA] text-[#9A3412]' : 'bg-page')}>
                  <b className="block text-[15px] font-black tabular-nums"><bdi dir="ltr">{n}</bdi></b><small className="text-3xs text-ink-500">{l}</small>
                </div>
              ))}
            </div>
          </>
        )}

        {todo.length > 0 && (
          <div className="mt-3 rounded-2xl bg-page p-1">
            <p className="px-2.5 pt-1.5 text-3xs font-extrabold text-ink-400">{t('todo_title')}</p>
            {todo.map((x) => (
              <Link key={x.text} href={x.href} className={cn('flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-13 font-bold', x.tone)}>
                <span>{x.text}</span><ChevronLeft className="h-4 w-4 shrink-0 opacity-50" />
              </Link>
            ))}
          </div>
        )}

        <div className="mt-3 grid grid-cols-2 gap-2">
          {r && live
            ? <Link href={admin} className="rounded-2xl bg-ink-900 py-3 text-center text-13 font-extrabold text-white">{t('manageRound')}</Link>
            : <Link href={admin} className="flex items-center justify-center gap-1 rounded-2xl bg-brand-600 py-3 text-13 font-extrabold text-white">{r ? t('receiveAndHandOut') : <><Plus className="h-4 w-4" />{t('newRound')}</>}</Link>}
          {r && (r.state === 'locked' || r.state === 'sent')
            ? <CsvDownload url={`/api/admin/podium/csv?round=${r.id}&format=xlsx`} className="flex items-center justify-center gap-1 rounded-2xl bg-page py-3 text-13 font-extrabold text-ink-700"><Download className="h-4 w-4" />{t('podiumFile')}</CsvDownload>
            : <Link href={`${admin}?tab=catalog`} className="rounded-2xl bg-page py-3 text-center text-13 font-extrabold text-ink-700">{t('catalog')}</Link>}
        </div>
      </div>

      {/* ── חנות המועדון ── */}
      <Link href="/dashboard/settings?tab=store" className="flex items-center gap-3 border-t border-page px-4 py-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-band-2 text-white"><Store className="h-5 w-5" /></span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2"><b className="text-[15px] text-ink-900">{t('clubStore')}</b>
            <span className="rounded-pill bg-page px-2 py-0.5 text-3xs font-extrabold text-ink-400">{STORE_OPEN ? t('clubStore_open') : t('clubStore_closed')}</span></span>
          <span className="block text-2xs text-ink-500">{t('clubStore_sub')}</span>
        </span>
        <ChevronLeft className="h-4 w-4 text-ink-300" />
      </Link>
    </InsetSection>
  );
}

/**
 * The one "חנות" row on ניהול: how many stores are open and what waits, the stores themselves one
 * level in (/dashboard/manage/store). Same key as the section, so opening it costs nothing.
 */
export function StoreRow() {
  const t = useTranslations('storeAdmin');
  const { data } = useApi<Resp>('/api/admin/podium');
  const r = data?.round ?? null;
  const pending = r ? (data?.orders ?? []).filter((o) => o.submittedAt && orderTotal(o.items, data?.products ?? []) > budgetOf(r, o)).length : 0;
  const open = r && r.state !== 'sent' ? 1 : 0;
  const sub = !data ? t('row_loading')
    : pending ? t('row_overBudget', { count: pending })
    : r ? `${t('row_state', { state: t(`state_${r.state}`) })}${open ? ` · ${audienceLine(r, data.people, t)}` : ''}`
    : t('noOpenOrder');
  return <InsetRow icon={ShoppingBag} iconBg="bg-[#FF5A1F]" label={t('header')} sublabel={sub} href="/dashboard/manage/store" />;
}
