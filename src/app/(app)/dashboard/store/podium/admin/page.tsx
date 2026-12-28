'use client';

import { Suspense, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { Bell, ChevronRight, Download, Footprints, Gift, Hourglass, Link2, Eye, EyeOff, Lock, LockOpen, Nut, Package, Plus, RefreshCw, Search, ShoppingCart, TriangleAlert, Users, type LucideIcon } from 'lucide-react';
import { useApi, apiHeaders } from '@/lib/api';
import { textMatches } from '@/lib/search/match';
import { cn } from '@/lib/utils';
import { LoadError, Sheet, SkeletonCard, SegmentedControl } from '@/components/ui';
import {
  AUDIENCES, DEFAULT_BUDGET, budgetOf, englishName, hebrewName, itemCount, orderTotal, overBy, roundTotals,
  type Approval, type Audience, type PodiumProduct, type PodiumRound, type RoundState,
} from '@/lib/podium/model';
import { ProductImage, ProductLine, shekelRound, whenIL } from '@/components/podium/parts';
import { DistributePanel, ReceivePanel } from '@/components/podium/ReceivePanels';
import { CsvDownload } from '@/components/podium/CsvDownload';
import { usableAvatarUrl } from '@/lib/avatar-url';
import { SizedImg } from '@/components/SizedImg';
import { InlineIcon } from '@/components/ui/InlineIcon';
import { useConfirm } from '@/components/ui/ConfirmStrip';

type Round = PodiumRound & { state: RoundState };
/** athleteId null = a group order ("אקסטרות", migration 175), named by its label. */
interface Order { id: string; athleteId: string | null; label?: string | null; budget?: number | null; items: Record<string, number>; submittedAt: string | null; approval: Approval; updatedAt: string; updatedBy?: string | null; deliveredAt?: string | null }
interface Resp { rounds: Round[]; round: Round | null; products: PodiumProduct[]; orders: Order[]; core: string[]; people: Record<string, { name: string; avatarUrl: string | null; isCore?: boolean; isStaff?: boolean }>; canCredit?: boolean; fillers?: string[]; error?: string; message?: string }

const STATE: Record<RoundState, { icon: LucideIcon; tone: string }> = {
  upcoming: { icon: Hourglass, tone: 'bg-page text-ink-500' },
  open: { icon: LockOpen, tone: 'bg-accent-600/10 text-accent-900' },
  locked: { icon: Lock, tone: 'bg-[#FFF1EA] text-[#9A3412]' },
  sent: { icon: Package, tone: 'bg-page text-ink-700' },
};

/** A round's day and hour in the reader's language. */
function useWhen() {
  const locale = useLocale();
  return (iso: string) => whenIL(iso, locale === 'he' ? 'he-IL' : 'en-GB');
}

/** The admin side of הזמנת פודיום (lib/podium): the round, every order, the summary, the file, the catalog. */
export default function PodiumAdminPage() {
  return <Suspense fallback={null}><PodiumAdmin /></Suspense>;
}

function PodiumAdmin() {
  const params = useSearchParams();
  const [roundId, setRoundId] = useState<string | null>(null);
  const key = `/api/admin/podium${roundId ? `?round=${roundId}` : ''}`;
  const { data, error, mutate, isLoading } = useApi<Resp>(key);
  const { ask, confirmUi } = useConfirm();
  const td = useTranslations('podiumAdmin');
  const tc = useTranslations('common');
  const tt = useTranslations('podiumCard');
  const tr = useTranslations('podiumManage');
  const when = useWhen();
  const stateLabel = useStateLabel();
  const [tab, setTab] = useState<'people' | 'products' | 'catalog' | 'receive' | 'split' | null>(() => (params?.get('tab') === 'catalog' ? 'catalog' : null));
  const [edit, setEdit] = useState<string | null>(params?.get('order') ?? null);
  const [roundForm, setRoundForm] = useState<Partial<Round> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [showOrder, setShowOrder] = useState(false);
  const [groupForm, setGroupForm] = useState<{ id?: string; label: string; budget: string } | null>(null);

  const products = useMemo(() => data?.products ?? [], [data]);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const round = data?.round ?? null;
  const orders = useMemo(() => data?.orders ?? [], [data]);
  const sent = orders.filter((o) => o.submittedAt);
  const totals = useMemo(() => roundTotals(orders), [orders]);
  const sum = sent.reduce((s, o) => s + orderTotal(o.items, byId), 0);
  // Over the budget: no approval any more (Ofer 10-28) — shown, clearly, so the admin knows before ordering.
  // Each against its own budget: a person's credit, a group order's own, else the round's (migration 175).
  const budgetFor = (o: Order) => (round ? budgetOf(round, o) : DEFAULT_BUDGET);
  const overList = round ? sent.map((o) => ({ o, t: orderTotal(o.items, byId), b: budgetFor(o) })).filter((x) => x.t > x.b).sort((a, b) => b.t - b.b - (a.t - a.b)) : [];
  const overSum = overList.reduce((a, x) => a + (x.t - x.b), 0);
  const ordered = new Set(orders.map((o) => o.athleteId));
  const notOrdered = (data?.core ?? []).filter((id) => !ordered.has(id));
  const name = (id: string) => data?.people[id]?.name ?? tr('runner');
  const orderName = (o: { athleteId: string | null; label?: string | null }) => (o.athleteId ? name(o.athleteId) : o.label || tr('groupOrder'));
  const groups = orders.filter((o) => !o.athleteId);
  const orderQuestion = (o: Pick<Order, 'athleteId' | 'label' | 'deliveredAt'>) => (o.athleteId ? td(o.deliveredAt ? 'deleteDeliveredOrder' : 'deleteOrder', { name: name(o.athleteId) }) : td(o.deliveredAt ? 'deleteDeliveredGroupOrder' : 'deleteGroupOrder', { name: o.label || '' }));
  // "Not sent" clears only that mark: what arrived and what was handed out may still be recorded.
  const hasRecord = round?.state === 'sent' || !!round?.receivedAt || orders.some((o) => o.deliveredAt);
  // How many orders the round should end with (Ofer, 10-29: "17 — the core's and the group ones").
  const expected = round?.expectedCount ?? (data?.core.length ?? 0) + groups.length;
  // Once sent, the screen opens on receiving (or the split, when receiving is done).
  const view = tab ?? (round?.state === 'sent' ? (round.receivedAt ? 'split' : 'receive') : 'people');

  const post = async (url: string, body: unknown, method = 'POST') => {
    const r = await fetch(url, { method, headers: await apiHeaders(true), body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message ?? tr('wrong'));
    return j;
  };
  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label); setNote(null);
    try { await fn(); await mutate(); } catch (e) { setNote((e as Error).message); } finally { setBusy(null); }
  };

  if (isLoading && !data) return <div className="space-y-3 pt-12">{Array.from({ length: 4 }, (_, i) => <SkeletonCard key={i} className="h-24" />)}</div>;
  // Not read is not "no round": without this the page offered to open a new round over one that exists.
  if (error && !data) return <LoadError onRetry={() => { void mutate(); }} />;
  if (data?.error) return <p className="pt-16 text-center text-sm text-ink-500">{data.message ?? tr('unavailable')}</p>;

  return (
    <div className="space-y-3 pb-16">
      {confirmUi}
      <div className="pt-1">
        <Link href="/dashboard/manage/store" className="mb-1 inline-flex items-center gap-0.5 text-13 font-bold text-brand-600"><ChevronRight className="h-4 w-4" />{tr('store')}</Link>
        <div className="flex items-end justify-between gap-2">
          <h1 className="text-[26px] font-black leading-tight tracking-tight text-ink-900">{tr('title')}</h1>
          <button type="button" onClick={() => setRoundForm({ title: '', budget: DEFAULT_BUDGET })} className="flex items-center gap-1 rounded-pill bg-brand-600 px-3 py-2 text-13 font-bold text-white"><Plus className="h-4 w-4" />{tr('newRound')}</button>
        </div>
      </div>

      {(data?.rounds.length ?? 0) > 1 && (
        <select value={round?.id ?? ''} onChange={(e) => setRoundId(e.target.value)} className="w-full rounded-xl bg-card px-3 py-2.5 text-sm font-bold ring-1 ring-black/5">
          {data!.rounds.map((r) => <option key={r.id} value={r.id}>{r.title} · {tr(`state_${r.state}`)}</option>)}
        </select>
      )}

      {!round ? (
        <div className="rounded-card bg-card p-6 text-center text-sm text-ink-500">{tr('noRound')}</div>
      ) : (
        <>
          <div className="rounded-card bg-card p-4 ring-1 ring-black/[0.04]">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-extrabold text-ink-900">{round.title}</h2>
                <span className="mb-1 inline-flex rounded-pill bg-page px-2 py-0.5 text-3xs font-extrabold text-ink-500">{tt(`audience.${round.audience}`)}{round.audience === 'people' ? ` · ${round.audienceIds.length}` : ''}</span>
                <p className="text-xs text-ink-500">{tr.rich('opensClosesBudget', { opens: when(round.opensAt), closes: when(round.locksAt), budget: shekelRound(round.budget), br: () => <br />, bdi: (c) => <bdi>{c}</bdi> })}</p>
              </div>
              <button type="button" onClick={() => setRoundForm(round)} className="text-13 font-bold text-brand-600">{tr('edit')}</button>
            </div>
            <div className={cn('mt-3 rounded-xl px-3 py-2 text-13 font-bold', STATE[round.state].tone)}><InlineIcon icon={STATE[round.state].icon} /> {stateLabel(round)}</div>
            {round.state !== 'sent' && round.state !== 'locked' && (
              <Reach round={round} people={data?.people ?? {}} audience={data?.core ?? []} busy={!!busy}
                onWiden={(audience, notify) => act('reach', async () => {
                  await post('/api/admin/podium', { action: 'update', id: round.id, title: round.title, opensAt: round.opensAt, locksAt: round.locksAt, budget: round.budget,
                    audience, audienceIds: round.audienceIds, autoNotify: notify === 'auto' ? true : notify === 'none' ? false : round.autoNotify !== false, notifyTitle: round.notifyTitle ?? '', notifyBody: round.notifyBody ?? '' });
                  if (notify === 'now' && round.state === 'open') {
                    const j = await post('/api/admin/podium', { action: 'notify', id: round.id });
                    setNote(`${audience === 'all' ? tr('openedAll') : tr('openedCore')} · ${tr('notifiedN', { n: j.sent })}`);
                  } else setNote(audience === 'all' ? tr('openedAll') : tr('openedCore'));
                })} />
            )}
            <div className="mt-3 grid grid-cols-4 gap-2 text-center">
              <Kpi n={`${sent.length}/${expected}`} l={tr('kSent')} warn={round.state !== 'open' && round.state !== 'upcoming' && sent.length < expected} />
              <Kpi n={String([...totals.values()].reduce((a, b) => a + b, 0))} l={tr('kItems')} />
              <Kpi n={shekelRound(sum)} l={tr('kEstimate')} />
              <Kpi n={String(overList.length)} l={tr('kOver')} warn={overList.length > 0} />
            </div>
            <button type="button" onClick={() => setShowOrder(true)} className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-2xl bg-page py-3 text-sm font-extrabold text-ink-700"><Eye className="h-4 w-4" />{tr('viewOrder')}</button>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <CsvDownload url={`/api/admin/podium/csv?round=${round.id}&format=xlsx`} className="flex items-center justify-center gap-1.5 rounded-2xl bg-ink-900 py-3 text-sm font-extrabold text-white"><Download className="h-4 w-4" />{tr('file')}</CsvDownload>
              {round.state === 'sent'
                ? <button type="button" disabled={!!busy} onClick={() => void act('unsent', () => post('/api/admin/podium', { action: 'unsent', id: round.id }))} className="rounded-2xl bg-page py-3 text-sm font-extrabold text-ink-700">{tr('undoSent')}</button>
                : <button type="button" disabled={!!busy || round.state !== 'locked'} onClick={() => ask(tr('markSentAsk'), () => void act('sent', () => post('/api/admin/podium', { action: 'sent', id: round.id })), tr('markSentYes'))} className="rounded-2xl bg-page py-3 text-sm font-extrabold text-ink-700 disabled:opacity-40"><InlineIcon icon={Package} /> {tr('state_sent')}</button>}
            </div>
            {/* 🔔 the "it's open" notification: automatic or by hand, how many had it, send now (Ofer 10-26). */}
            <div className="mt-3 rounded-2xl bg-page p-3">
              <div className="flex items-center justify-between gap-2">
                <b className="text-13 text-ink-900"><InlineIcon icon={Bell} /> {tr('openAlert')}</b>
                <span className="text-2xs font-bold text-ink-500">{round.autoNotify === false ? tr('manualOnly') : tr('autoAtOpen')}</span>
              </div>
              <p className="mt-0.5 text-2xs text-ink-500">{tr(`goes_${round.audience === 'core' || round.audience === 'me' || round.audience === 'admins' ? round.audience : 'other'}`)} · {tr.rich('sentToOf', { n: round.notifiedCount ?? 0, total: data?.core.length ?? 0, bdi: (c) => <bdi>{c}</bdi> })}{round.state === 'upcoming' ? ` · ${round.autoNotify === false ? tr('notAlone') : tr('goesAt', { when: when(round.opensAt) })}` : ''}</p>
              {round.state === 'open' && (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button type="button" disabled={!!busy || (round.notifiedCount ?? 0) >= (data?.core.length ?? 0)}
                    onClick={() => void act('notify', async () => { const j = await post('/api/admin/podium', { action: 'notify', id: round.id }); setNote(j.sent ? tr('sentToN', { n: j.sent }) : tr('allGotIt')); })}
                    className="rounded-xl bg-brand-600 py-2.5 text-xs font-extrabold text-white disabled:opacity-40">{tr('sendNow')}{(data?.core.length ?? 0) - (round.notifiedCount ?? 0) > 0 ? ` · ${tr('nNotYet', { n: (data?.core.length ?? 0) - (round.notifiedCount ?? 0) })}` : ''}</button>
                  <button type="button" disabled={!!busy}
                    onClick={() => ask(tr('againAsk'), () => void act('notify', async () => { const j = await post('/api/admin/podium', { action: 'notify', id: round.id, again: true }); setNote(tr('sentAgainN', { n: j.sent })); }), tr('againYes'))}
                    className="rounded-xl bg-card py-2.5 text-xs font-extrabold text-ink-700 ring-1 ring-black/5">{tr('againAll')}</button>
                </div>
              )}
            </div>
            {round.state === 'open' && <p className="mt-2 text-2xs text-ink-400">{tr('afterClose')}</p>}
          </div>

          <OrdersSetup round={round} data={data!} groups={groups} sentCount={sent.length} expected={expected} busy={!!busy} byId={byId}
            onExpected={(n) => act('expected', () => post('/api/admin/podium', { action: 'expected', id: round.id, expectedCount: n }))}
            onCredit={(id, amount) => act('credit', () => post('/api/admin/podium', { action: 'budgets', id: round.id, budgets: { [id]: amount } }))}
            onGroup={(g) => setGroupForm(g ? { id: g.id, label: g.label ?? '', budget: g.budget != null ? String(g.budget) : '' } : { label: '', budget: '' })}
            onOpen={(id) => setEdit(id)}
            onFiller={(athleteId, on) => act('filler', () => post('/api/admin/access', { athleteId, podiumForOthers: on }, 'PUT'))} />

          {overList.length > 0 && (
            <div className="rounded-card bg-[#FFF1EA] p-3.5">
              <div className="flex items-baseline justify-between">
                <p className="text-13 font-extrabold text-[#9A3412]"><InlineIcon icon={TriangleAlert} /> {tr.rich('overTitle', { n: overList.length, bdi: (c) => <bdi>{c}</bdi> })}</p>
                <span className="text-2xs font-bold text-[#9A3412]">{tr.rich('overSum', { sum: shekelRound(overSum), ltr: (c) => <bdi dir="ltr">{c}</bdi> })}</span>
              </div>
              <p className="mb-1.5 text-2xs text-[#9A3412]/80">{tr('overSub')}</p>
              {overList.map(({ o, t }) => (
                <button key={o.id} type="button" onClick={() => setEdit(o.id)} className="flex w-full items-center gap-2 border-t border-white/70 py-2 text-start">
                  <span className="min-w-0 flex-1 truncate text-13 text-ink-900">{!o.athleteId && <><InlineIcon icon={Users} label={tr('groupOrder')} /> </>}<b>{orderName(o)}</b></span>
                  <span className="text-13 tabular-nums"><bdi dir="ltr">{shekelRound(t)}</bdi></span>
                  <span className="rounded-pill bg-[#FF5A1F] px-2 py-0.5 text-3xs font-extrabold text-white">+<bdi dir="ltr">{shekelRound(t - budgetFor(o))}</bdi></span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {note && <p className="rounded-xl bg-red-50 px-3 py-2 text-13 font-bold text-red-700">{note}</p>}

      {/* After "נשלח לפודיום": receiving the goods and the split (lib/podium/receive) come first. */}
      {round?.state === 'sent' && (
        <SegmentedControl<'receive' | 'split'> value={view === 'split' ? 'split' : 'receive'} onChange={setTab}
          options={[{ value: 'receive', label: tr('receive'), icon: Package }, { value: 'split', label: tr('split'), icon: Gift }]} />
      )}
      {round?.state === 'sent' && view === 'receive' && <ReceivePanel round={round} products={products} onDone={() => setTab('split')} />}
      {round?.state === 'sent' && view === 'split' && <DistributePanel round={round} products={products} orders={orders} names={orderName} />}

      <SegmentedControl<'people' | 'products' | 'catalog'> value={view === 'people' || view === 'products' || view === 'catalog' ? view : ('' as 'people')} onChange={setTab}
        options={[{ value: 'people', label: tr('byRunner') }, { value: 'products', label: tr('byProduct') }, { value: 'catalog', label: tr('catalog') }]} />

      {view === 'people' && round && (
        <div className="rounded-card bg-card px-4 py-1 ring-1 ring-black/[0.04]">
          {round.state === 'open' && (
            <Link href="/dashboard/store/podium" className="flex items-center justify-center gap-1.5 border-b border-page py-3 text-13 font-extrabold text-brand-600"><InlineIcon icon={ShoppingCart} />{tr('orderFor')}</Link>
          )}
          {[...orders].sort((a, b) => Number(!!b.submittedAt) - Number(!!a.submittedAt) || orderName(a).localeCompare(orderName(b), 'he')).map((o) => (
            <button key={o.id} type="button" onClick={() => setEdit(o.id)} className="flex w-full items-center gap-3 border-b border-page py-3 text-start last:border-0">
              {o.athleteId ? <Avatar url={data?.people[o.athleteId]?.avatarUrl} name={name(o.athleteId)} /> : <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-page text-base"><InlineIcon icon={Users} label={tr('groupOrder')} /></span>}
              <span className="min-w-0 flex-1">
                <b className="block truncate text-sm text-ink-900">{orderName(o)}</b>
                <span className="text-2xs text-ink-400">{tr.rich('items', { n: itemCount(o.items), bdi: (c) => <bdi>{c}</bdi> })} · <bdi>{shekelRound(orderTotal(o.items, byId))}</bdi>{budgetFor(o) !== round.budget ? <> · {tr.rich('budgetIs', { budget: shekelRound(budgetFor(o)), bdi: (c) => <bdi>{c}</bdi> })}</> : null}{o.updatedBy && o.athleteId && o.updatedBy !== o.athleteId ? <> · {tr('filledBy', { name: name(o.updatedBy).split(' ')[0] })}</> : null}</span>
              </span>
              <Chip o={o} over={orderTotal(o.items, byId) - budgetFor(o)} />
              <ChevronRight className="h-4 w-4 rotate-180 text-ink-300" />
            </button>
          ))}
          {orders.length === 0 && <p className="py-6 text-center text-13 text-ink-400">{tr('noOrders')}</p>}
          {notOrdered.length > 0 && (
            <details className="border-t border-page py-3">
              <summary className="cursor-pointer text-13 font-bold text-ink-500">{tr.rich('notOrdered', { n: notOrdered.length, bdi: (c) => <bdi>{c}</bdi> })}</summary>
              <p className="mt-2 text-13 leading-relaxed text-ink-500">{notOrdered.map(name).join(' · ')}</p>
            </details>
          )}
        </div>
      )}

      {view === 'products' && round && (
        <div className="rounded-card bg-card px-4 py-1 ring-1 ring-black/[0.04]">
          {[...totals.entries()].sort((a, b) => b[1] - a[1]).map(([id, n]) => {
            const p = byId.get(id); if (!p) return null;
            const who = sent.filter((o) => o.items[id] && o.approval !== 'rejected').map((o) => `${o.athleteId ? name(o.athleteId).split(' ')[0] : orderName(o)} ${o.items[id]}`);
            return (
              <details key={id} className="border-b border-page last:border-0">
                <summary className="list-none"><ProductLine p={p} qty={n} /></summary>
                <p className="pb-3 text-2xs leading-relaxed text-ink-500">{who.join(' · ')}</p>
              </details>
            );
          })}
          {totals.size === 0 && <p className="py-6 text-center text-13 text-ink-400">{tr('noneSent')}</p>}
        </div>
      )}

      {view === 'catalog' && <Catalog products={products} busy={busy} act={act} post={post} />}

      <Sheet open={!!edit} onOpenChange={(o) => { if (!o) setEdit(null); }} title={edit ? orderName(orders.find((o) => o.id === edit) ?? { athleteId: '' }) : ''}>
        {edit && round && orders.find((o) => o.id === edit) && (
          <OrderEditor key={edit} order={orders.find((o) => o.id === edit)!} round={round} budget={budgetFor(orders.find((o) => o.id === edit)!)} products={products}
            onSave={(items) => act('save', () => post(`/api/admin/podium/orders/${edit}`, { items }, 'PATCH')).then(() => setEdit(null))}
            onDelete={() => ask(orderQuestion(orders.find((o) => o.id === edit)!), () => void act('del', () => post(`/api/admin/podium/orders/${edit}`, {}, 'DELETE')).then(() => setEdit(null)), td('deleteYes'))}
            busy={!!busy} />
        )}
      </Sheet>

      <Sheet open={showOrder} onOpenChange={setShowOrder} title={round ? tr('orderTitle', { title: round.title }) : ''}>
        {showOrder && round && <OrderSummary roundId={round.id} totals={totals} products={products} orders={sent.length} onClose={() => setShowOrder(false)} />}
      </Sheet>

      <Sheet open={!!groupForm} onOpenChange={(o) => { if (!o) setGroupForm(null); }} title={groupForm?.id ? tr('groupOrder') : tr('newGroupOrder')}>
        {groupForm && round && (
          <div className="space-y-3 pb-2">
            <label className="block text-13 font-bold text-ink-700">{tr('name')}
              <input value={groupForm.label} onChange={(e) => setGroupForm({ ...groupForm, label: e.target.value })} placeholder={tr('groupExample')} className="mt-1 w-full rounded-xl bg-page px-3 py-2.5 text-sm font-normal outline-none" />
            </label>
            {data?.canCredit && (
              <label className="block text-13 font-bold text-ink-700">{tr('budget')}
                <input value={groupForm.budget} onChange={(e) => setGroupForm({ ...groupForm, budget: e.target.value.replace(/[^\d.]/g, '') })} inputMode="decimal" placeholder={tr('likeAll', { budget: round.budget })} className="mt-1 w-full rounded-xl bg-page px-3 py-2.5 text-sm font-normal outline-none" />
              </label>
            )}
            <div className="flex gap-2">
              <button type="button" disabled={!!busy || !groupForm.label.trim()} className="flex-1 rounded-2xl bg-brand-600 py-3.5 font-extrabold text-white disabled:opacity-50"
                onClick={() => void act('group', () => post('/api/admin/podium', groupForm.id
                  ? { action: 'groupUpdate', orderId: groupForm.id, label: groupForm.label, ...(data?.canCredit ? { groupBudget: groupForm.budget || null } : {}) }
                  : { action: 'group', id: round.id, label: groupForm.label, groupBudget: groupForm.budget || null })).then(() => setGroupForm(null))}>
                {groupForm.id ? tc('save') : tr('add')}
              </button>
              {groupForm.id && (
                <button type="button" disabled={!!busy} className="rounded-2xl bg-page px-4 font-extrabold text-red-600"
                  onClick={() => ask(orderQuestion(groups.find((o) => o.id === groupForm.id) ?? { athleteId: null, label: groupForm.label }), () => void act('delg', () => post(`/api/admin/podium/orders/${groupForm.id}`, {}, 'DELETE')).then(() => setGroupForm(null)), td('deleteYes'))}>{tc('delete')}</button>
              )}
            </div>
          </div>
        )}
      </Sheet>

      <Sheet open={!!roundForm} onOpenChange={(o) => { if (!o) setRoundForm(null); }} title={roundForm?.id ? tr('editRound') : tr('newRound')}>
        {roundForm && <RoundForm init={roundForm} busy={!!busy} people={data?.people ?? {}} onCancel={() => setRoundForm(null)}
          onSave={(r) => act('round', async () => { const j = await post('/api/admin/podium', { action: roundForm.id ? 'update' : 'create', id: roundForm.id, ...r }); if (j.id) setRoundId(j.id); }).then(() => setRoundForm(null))}
          onDelete={roundForm.id ? () => ask(td(hasRecord ? 'deleteSentRound' : 'deleteRound', { count: orders.length }), () => void act('delr', () => post('/api/admin/podium', { action: 'delete', id: roundForm.id })).then(() => { setRoundForm(null); setRoundId(null); }), td('deleteYes')) : undefined} />}
      </Sheet>
    </div>
  );
}

/** "פתוח" means little alone: say to whom (Ofer 10-26). */
function useStateLabel() {
  const tr = useTranslations('podiumManage');
  const when = useWhen();
  return (r: Round): string => {
    if (r.state !== 'open' && r.state !== 'upcoming') return tr(`state_${r.state}`);
    const n = r.audienceIds.length;
    return r.state === 'open' ? tr(`openTo_${r.audience}`, { n }) : `${tr(`opensTo_${r.audience}`, { n })} · ${when(r.opensAt)}`;
  };
}

/**
 * "למי זה פתוח" — the round's reach, and the way to widen it: to the core or to everyone, with
 * what will happen spelled out before it does (who is added, whether they're notified, when).
 */
function Reach({ round, people, audience, busy, onWiden }: {
  round: Round; people: Resp['people']; audience: string[]; busy: boolean;
  onWiden: (to: 'core' | 'all', notify: 'now' | 'auto' | 'none') => void;
}) {
  const tr = useTranslations('podiumManage');
  const when = useWhen();
  const [to, setTo] = useState<'core' | 'all' | null>(null);
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string[]>([]);
  const sendOne = async (id: string) => {
    setSendingTo(id);
    const r = await fetch('/api/admin/podium', { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ action: 'notify', id: round.id, athleteIds: [id] }) }).catch(() => null);
    if (r?.ok) setSentTo((s) => [...s, id]); else alert((await r?.json().catch(() => ({})))?.message ?? tr('notSent'));
    setSendingTo(null);
  };
  const [notify, setNotify] = useState<'now' | 'auto' | 'none'>('now');
  const all = Object.entries(people);
  const now = new Set(audience);
  const target = (k: 'core' | 'all') => all.filter(([, m]) => (k === 'all' ? true : m.isCore)).map(([id]) => id);
  const added = (k: 'core' | 'all') => target(k).filter((id) => !now.has(id)).length;
  const names = audience.map((id) => people[id]?.name).filter(Boolean) as string[];
  const options = (['core'] as Array<'core' | 'all'>).filter((k) => round.audience !== k && round.audience !== 'all');
  const open = round.state === 'open';
  return (
    <div className="mt-3 rounded-2xl bg-page p-3">
      <div className="flex items-center justify-between gap-2">
        <b className="text-13 text-ink-900">{tr('whoOpen')}</b>
        <span className="text-2xs font-bold text-ink-500">{tr.rich('people', { n: audience.length, bdi: (c) => <bdi>{c}</bdi> })}</span>
      </div>
      <p className="mt-1 text-13 leading-relaxed text-ink-700">{round.audience === 'core' ? tr('allCore') : round.audience === 'all' ? tr('wholeClub') : tr.rich('people', { n: names.length, bdi: (c) => <bdi>{c}</bdi> })}</p>
      {/* Each person: had "it's open"? and 🔔 to send it to them alone (Ofer 10-27). */}
      <details className="mt-1.5 rounded-xl bg-card" open={audience.length <= 6}>
        <summary className="cursor-pointer px-3 py-2 text-2xs font-bold text-ink-500">{tr.rich('onList', { n: audience.filter((id) => round.notifiedIds?.includes(id)).length, bdi: (c) => <bdi>{c}</bdi> })}</summary>
        <div className="max-h-72 overflow-y-auto px-3 pb-2">
          {[...audience].sort((x, y) => Number(!!round.notifiedIds?.includes(x)) - Number(!!round.notifiedIds?.includes(y)) || (people[x]?.name ?? '').localeCompare(people[y]?.name ?? '', 'he')).map((id) => {
            const had = !!round.notifiedIds?.includes(id);
            return (
              <div key={id} className="flex items-center gap-2 border-t border-page py-2 first:border-0">
                <span className="min-w-0 flex-1 truncate text-13 text-ink-900">{people[id]?.name ?? tr('runner')}</span>
                <span className={cn('text-3xs font-bold', had ? 'text-accent-900' : 'text-ink-400')}>{had ? tr('got') : tr('notGot')}</span>
                {open && <button type="button" disabled={busy || sendingTo === id} onClick={() => void sendOne(id)}
                  className="rounded-lg bg-brand-600/10 px-2.5 py-1 text-2xs font-extrabold text-brand-700 disabled:opacity-40">{sendingTo === id ? '…' : sentTo.includes(id) ? tr('sentOne') : <><InlineIcon icon={Bell} /> {tr('sendOne')}</>}</button>}
              </div>
            );
          })}
        </div>
      </details>
      {options.length > 0 && (
        <div className="mt-2 grid grid-cols-2 gap-2">
          {options.map((k) => (
            <button key={k} type="button" disabled={busy} onClick={() => { setTo(k); setNotify(open ? 'now' : 'auto'); }}
              className={cn('rounded-xl py-2.5 text-xs font-extrabold', k === 'all' ? 'bg-accent-600 text-white' : 'bg-[#0c0c0d] text-white', options.length === 1 && 'col-span-2')}>
              {k === 'all' ? <><InlineIcon icon={Footprints} /> {tr('openAll')}</> : <><InlineIcon icon={Nut} /> {tr('openCore')}</>} · +<bdi>{added(k)}</bdi>
            </button>
          ))}
        </div>
      )}
      <Sheet open={!!to} onOpenChange={(v) => { if (!v) setTo(null); }} title={to === 'all' ? tr('openAllAsk') : tr('openCoreAsk')}>
        {to && (
          <div className="space-y-3 pb-2">
            <div className="rounded-2xl bg-page p-3.5 text-13 leading-relaxed text-ink-700">
              <b className="block text-ink-900">{tr('whatHappens')}</b>
              • {tr.rich('happens1', { n: added(to), total: target(to).length, bdi: (c) => <bdi>{c}</bdi> })}<br />
              • {tr('happens2')}<br />
              • {tr.rich('happens3', { budget: shekelRound(round.budget), when: when(round.locksAt), ltr: (c) => <bdi dir="ltr">{c}</bdi> })}
            </div>
            <div>
              <b className="mb-1.5 block text-13 text-ink-900">{tr('alertNew')}</b>
              {([
                ...(open ? [['now', tr('sendNow'), tr('willGet', { n: added(to), title: round.notifyTitle?.trim() || tr('alertTitle', { title: round.title }) })]] : []),
                ['auto', open ? tr('auto') : tr('autoAtOpen'), open ? tr('autoSoon') : tr('autoAt', { when: when(round.opensAt) })],
                ['none', tr('noAlert'), tr('noAlertSub')],
              ] as Array<['now' | 'auto' | 'none', string, string]>).map(([k, l, h]) => (
                <label key={k} className={cn('mb-1.5 flex items-start gap-2.5 rounded-xl p-3 ring-1', notify === k ? 'bg-brand-600/5 ring-brand-600' : 'bg-card ring-black/5')}>
                  <input type="radio" name="reach-notify" className="mt-0.5 h-4 w-4 accent-brand-600" checked={notify === k} onChange={() => setNotify(k)} />
                  <span><b className="block text-13 text-ink-900">{l}</b><small className="text-2xs text-ink-500">{h}</small></span>
                </label>
              ))}
            </div>
            <button type="button" disabled={busy} onClick={() => { onWiden(to, notify); setTo(null); }}
              className="w-full rounded-2xl bg-brand-600 py-3.5 font-extrabold text-white disabled:opacity-50">{to === 'all' ? tr('openAll') : tr('openCore')}</button>
          </div>
        )}
      </Sheet>
    </div>
  );
}

/**
 * The round's orders beyond "each core runner orders for themself" (Ofer, 10-29): how many there
 * should be in all, personal credit (the admin's alone), and the group orders ("אקסטרות").
 */
function OrdersSetup({ round, data, groups, sentCount, expected, busy, byId, onExpected, onCredit, onGroup, onOpen, onFiller }: {
  round: Round; data: Resp; groups: Order[]; sentCount: number; expected: number; busy: boolean; byId: Map<string, PodiumProduct>;
  onExpected: (n: number | null) => void; onCredit: (athleteId: string, amount: number | null) => void;
  onGroup: (g: Order | null) => void; onOpen: (orderId: string) => void; onFiller: (athleteId: string, on: boolean) => void;
}) {
  const tc = useTranslations('common');
  const tr = useTranslations('podiumManage');
  const [filler, setFiller] = useState('');
  const [count, setCount] = useState(round.expectedCount != null ? String(round.expectedCount) : '');
  const [who, setWho] = useState('');
  const [amount, setAmount] = useState('');
  const credits = Object.entries(round.budgets ?? {}).sort((a, b) => b[1] - a[1]);
  const people = data.core.filter((id) => !(round.budgets ?? {})[id]).map((id) => ({ id, name: data.people[id]?.name ?? tr('runner') })).sort((a, b) => a.name.localeCompare(b.name, 'he'));
  const core = data.core.length;
  const missing = Math.max(0, expected - sentCount);
  return (
    <div className="space-y-3 rounded-card bg-card p-4 ring-1 ring-black/[0.04]">
      <div>
        <div className="flex items-center justify-between gap-2">
          <b className="text-13 text-ink-900">{tr('howMany')}</b>
          <span className={cn('rounded-pill px-2 py-0.5 text-3xs font-extrabold', missing ? 'bg-[#FFF1EA] text-[#9A3412]' : 'bg-accent-600/10 text-accent-900')}>{tr.rich('sentOf', { n: sentCount, total: expected, bdi: (c) => <bdi>{c}</bdi> })}{missing ? ` · ${tr('missingN', { n: missing })}` : ''}</span>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <input value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder={String(core + groups.length)} className="w-20 rounded-xl bg-page px-3 py-2 text-center text-base font-black outline-none" />
          <span className="flex-1 text-2xs text-ink-500">{tr.rich(round.audience === 'core' ? 'sumCore' : 'sumRound', { core, n: Math.max(0, (Number(count) || core + groups.length) - core), bdi: (c) => <bdi>{c}</bdi> })}</span>
          <button type="button" disabled={busy || count === (round.expectedCount != null ? String(round.expectedCount) : '')} onClick={() => onExpected(count ? Number(count) : null)} className="rounded-xl bg-ink-900 px-3 py-2 text-xs font-extrabold text-white disabled:opacity-30">{tc('save')}</button>
        </div>
      </div>

      <div className="border-t border-page pt-3">
        <div className="flex items-center justify-between gap-2">
          <b className="text-13 text-ink-900"><InlineIcon icon={Users} /> {tr('groupOrders')}</b>
          <button type="button" disabled={busy} onClick={() => onGroup(null)} className="flex items-center gap-0.5 text-13 font-bold text-brand-600"><Plus className="h-4 w-4" />{tr('add')}</button>
        </div>
        <p className="text-2xs text-ink-400">{tr('groupOrdersSub')}</p>
        {groups.map((g) => {
          const t = orderTotal(g.items, byId); const b = budgetOf(round, g);
          return (
            <div key={g.id} className="flex items-center gap-2 border-b border-page py-2.5 last:border-0">
              <button type="button" onClick={() => onOpen(g.id)} className="min-w-0 flex-1 text-start">
                <b className="block truncate text-sm text-ink-900">{g.label}</b>
                <span className="text-2xs text-ink-400">{g.submittedAt ? tr('sent') : itemCount(g.items) ? tr('draft') : tr('notYet')} · {tr.rich('outOf', { sum: shekelRound(t), budget: shekelRound(b), ltr: (c) => <bdi dir="ltr">{c}</bdi> })}</span>
              </button>
              <button type="button" onClick={() => onGroup(g)} className="text-13 font-bold text-brand-600">{tr('edit')}</button>
            </div>
          );
        })}
      </div>

      {data.canCredit && (
        <div className="border-t border-page pt-3">
          <b className="text-13 text-ink-900"><InlineIcon icon={ShoppingCart} /> {tr('fillers')}</b>
          <p className="text-2xs text-ink-400">{tr('fillersSub')}</p>
          {(data.fillers ?? []).map((id) => (
            <div key={id} className="flex items-center gap-2 border-b border-page py-2 last:border-0">
              <span className="min-w-0 flex-1 truncate text-sm font-bold text-ink-900">{data.people[id]?.name ?? tr('runner')}</span>
              <button type="button" disabled={busy} onClick={() => onFiller(id, false)} className="text-xs font-bold text-red-600">{tr('remove')}</button>
            </div>
          ))}
          <div className="mt-2 flex items-center gap-2">
            <select value={filler} onChange={(e) => setFiller(e.target.value)} className="min-w-0 flex-1 rounded-xl bg-page px-2 py-2 text-sm">
              <option value="">{tr('addSomeone')}</option>
              {Object.entries(data.people).filter(([id]) => !(data.fillers ?? []).includes(id)).sort((a, b) => a[1].name.localeCompare(b[1].name, 'he')).map(([id, p]) => <option key={id} value={id}>{p.name}</option>)}
            </select>
            <button type="button" disabled={busy || !filler} onClick={() => { onFiller(filler, true); setFiller(''); }} className="rounded-xl bg-ink-900 px-3 py-2 text-xs font-extrabold text-white disabled:opacity-30">{tr('add')}</button>
          </div>
        </div>
      )}

      {data.canCredit && (
        <div className="border-t border-page pt-3">
          <b className="text-13 text-ink-900">{tr('credit')}</b>
          <p className="text-2xs text-ink-400">{tr.rich('creditSub', { budget: shekelRound(round.budget), ltr: (c) => <bdi dir="ltr">{c}</bdi> })}</p>
          {credits.map(([id, v]) => (
            <div key={id} className="flex items-center gap-2 border-b border-page py-2 last:border-0">
              <span className="min-w-0 flex-1 truncate text-sm font-bold text-ink-900">{data.people[id]?.name ?? tr('runner')}</span>
              <span className="text-13 tabular-nums text-ink-700"><bdi dir="ltr">{shekelRound(v)}</bdi>{v > round.budget ? <span className="text-accent-900"> (+<bdi dir="ltr">{shekelRound(v - round.budget)}</bdi>)</span> : null}</span>
              <button type="button" disabled={busy} onClick={() => onCredit(id, null)} className="text-xs font-bold text-red-600">{tr('remove')}</button>
            </div>
          ))}
          <div className="mt-2 flex items-center gap-2">
            <select value={who} onChange={(e) => setWho(e.target.value)} className="min-w-0 flex-1 rounded-xl bg-page px-2 py-2 text-sm">
              <option value="">{tr('toWhom')}</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" placeholder={tr('amount')} className="w-20 rounded-xl bg-page px-2 py-2 text-center text-sm font-bold outline-none" />
            <button type="button" disabled={busy || !who || !amount} onClick={() => { onCredit(who, Number(amount)); setWho(''); setAmount(''); }} className="rounded-xl bg-ink-900 px-3 py-2 text-xs font-extrabold text-white disabled:opacity-30">{tr('give')}</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** What goes into the Podium file (roundTotals, rejected out), by department — the same rows as podiumCsv. */
function OrderSummary({ roundId, totals, products, orders, onClose }: { roundId: string; totals: Map<string, number>; products: PodiumProduct[]; orders: number; onClose: () => void }) {
  const tr = useTranslations('podiumManage');
  const rows = [...products].sort((a, b) => a.sort - b.sort).filter((p) => totals.get(p.id));
  const depts = [...new Set(rows.map((p) => p.dept))];
  const units = rows.reduce((a, p) => a + (totals.get(p.id) ?? 0), 0);
  const money = rows.reduce((a, p) => a + (p.price ?? 0) * (totals.get(p.id) ?? 0), 0);
  return (
    <div className="space-y-3 pb-2">
      <p className="text-xs text-ink-500">{tr('ordersCount', { n: orders })}</p>
      <div className="grid grid-cols-3 gap-2 text-center">
        <Kpi n={String(rows.length)} l={tr('kItems')} /><Kpi n={String(units)} l={tr('kUnits')} /><Kpi n={shekelRound(money)} l={tr('kEstimate')} />
      </div>
      {rows.length === 0 ? <p className="py-6 text-center text-sm text-ink-500">{tr('noItems')}</p> : (
        <div className="max-h-[50vh] overflow-y-auto">
          {depts.map((d) => (
            <div key={d}>
              <div className="mb-1 mt-3 text-3xs font-extrabold text-ink-400">{d}</div>
              {rows.filter((p) => p.dept === d).map((p) => (
                <div key={p.id} className="flex items-center justify-between gap-2 border-b border-black/5 py-2">
                  <div className="min-w-0"><div className="truncate text-sm font-bold text-ink-900">{p.name}</div><small className="text-3xs text-ink-400"><bdi dir="ltr">{p.sku} · {p.barcode}</bdi></small></div>
                  <span className="rounded-lg bg-brand-600/10 px-2.5 py-0.5 text-sm font-extrabold tabular-nums text-brand-600">{totals.get(p.id)}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      <CsvDownload url={`/api/admin/podium/csv?round=${roundId}&format=xlsx`} className="flex w-full items-center justify-center gap-1.5 rounded-2xl bg-ink-900 py-3 text-sm font-extrabold text-white"><Download className="h-4 w-4" />{tr('download')}</CsvDownload>
      <button type="button" onClick={onClose} className="w-full rounded-2xl bg-page py-3 text-sm font-extrabold text-ink-700">{tr('close')}</button>
    </div>
  );
}

function Kpi({ n, l, warn }: { n: string; l: string; warn?: boolean }) {
  return <div className={cn('rounded-xl py-2', warn ? 'bg-[#FFF1EA] text-[#9A3412]' : 'bg-page')}><b className="block text-base font-black tabular-nums"><bdi>{n}</bdi></b><small className="text-3xs text-ink-500">{l}</small></div>;
}

function Avatar({ url, name }: { url?: string | null; name: string }) {
  const src = usableAvatarUrl(url);
  return src ? <SizedImg src={src} px={36} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover" /> : <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-600/10 text-sm font-extrabold text-brand-600">{name.slice(0, 1)}</span>;
}

function Chip({ o, over }: { o: Order; over?: number }) {
  const tr = useTranslations('podiumManage');
  const c = !o.submittedAt ? [tr('draft'), 'bg-page text-ink-500']
    : over && over > 0 ? [tr('overBy', { n: Math.round(over) }), 'bg-[#FF5A1F] text-white']
    : o.approval === 'rejected' ? [tr('rejected'), 'bg-red-50 text-red-700']
    : o.approval === 'approved' ? [tr('approved'), 'bg-accent-600/10 text-accent-900']
    : [tr('sent'), 'bg-accent-600/10 text-accent-900'];
  return <span className={cn('rounded-pill px-2 py-0.5 text-3xs font-extrabold', c[1])}>{c[0]}</span>;
}

function OrderEditor({ order, round, budget, products, onSave, onDelete, busy }: {
  order: Order; round: Round; budget: number; products: PodiumProduct[]; onSave: (items: Record<string, number>) => void; onDelete: () => void; busy: boolean;
}) {
  const tr = useTranslations('podiumManage');
  const tc = useTranslations('common');
  const [items, setItems] = useState<Record<string, number>>(order.items);
  const [q, setQ] = useState('');
  const byId = new Map(products.map((p) => [p.id, p]));
  const set = (id: string, n: number) => setItems((s) => { const x = { ...s }; if (n > 0) x[id] = n; else delete x[id]; return x; });
  const total = orderTotal(items, byId);
  const found = q.trim() ? products.filter((p) => !items[p.id] && textMatches(q, p.name)).slice(0, 6) : [];
  const locked = round.state === 'sent';
  return (
    <div className="space-y-3 pb-2">
      <div className="divide-y divide-page">
        {Object.entries(items).filter(([id]) => byId.has(id)).map(([id, n]) => <ProductLine key={id} p={byId.get(id)!} qty={n} onQty={locked ? undefined : (v) => set(id, v)} />)}
      </div>
      {!locked && (
        <div>
          <div className="flex items-center gap-2 rounded-xl bg-page px-3 py-2"><Search className="h-4 w-4 text-ink-400" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('addProduct')} className="flex-1 bg-transparent text-sm outline-none" /></div>
          {found.map((p) => <button key={p.id} type="button" onClick={() => { set(p.id, 1); setQ(''); }} className="block w-full text-start"><ProductLine p={p} qty={0} right={<Plus className="h-5 w-5 text-brand-600" />} /></button>)}
        </div>
      )}
      <div className="flex justify-between rounded-2xl bg-page p-3 text-sm font-black"><span>{tr('totalEstimate')}</span><span><bdi>{shekelRound(total)}</bdi>{total > budget && <span className="text-[#C2410C]"> · {tr.rich('overByRich', { sum: shekelRound(total - budget), bdi: (c) => <bdi>{c}</bdi> })}</span>}</span></div>
      {!locked && (
        <div className="flex gap-2">
          <button type="button" disabled={busy} onClick={() => onSave(items)} className="flex-1 rounded-2xl bg-brand-600 py-3.5 font-extrabold text-white disabled:opacity-50">{order.athleteId ? tr('saveNotifies') : tc('save')}</button>
          <button type="button" disabled={busy} onClick={onDelete} className="rounded-2xl bg-page px-4 font-extrabold text-red-600">{tc('delete')}</button>
        </div>
      )}
    </div>
  );
}

const toLocal = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(iso); const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

function RoundForm({ init, onSave, onCancel, onDelete, busy, people }: {
  init: Partial<Round>; onSave: (r: { title: string; opensAt: string; locksAt: string; budget: number; audience: Audience; audienceIds: string[]; autoNotify: boolean; notifyTitle: string; notifyBody: string }) => void;
  onCancel: () => void; onDelete?: () => void; busy: boolean; people: Resp['people'];
}) {
  const tr = useTranslations('podiumManage');
  const tc = useTranslations('common');
  const [audience, setAudience] = useState<Audience>(init.audience ?? 'me');
  const [ids, setIds] = useState<string[]>(init.audienceIds ?? []);
  const [who, setWho] = useState('');
  const [auto, setAuto] = useState(init.autoNotify !== false);
  const [nTitle, setNTitle] = useState(init.notifyTitle ?? '');
  const [nBody, setNBody] = useState(init.notifyBody ?? '');
  const [title, setTitle] = useState(init.title ?? '');
  const [opens, setOpens] = useState(toLocal(init.opensAt) || toLocal(new Date().toISOString()));
  const [locks, setLocks] = useState(toLocal(init.locksAt));
  const [budget, setBudget] = useState(String(init.budget ?? DEFAULT_BUDGET));
  const ok = title.trim() && opens && locks && new Date(locks) > new Date(opens) && (audience !== 'people' || ids.length > 0);
  const list = Object.entries(people).filter(([, m]) => m.name).sort((a, b) => Number(ids.includes(b[0])) - Number(ids.includes(a[0])) || a[1].name.localeCompare(b[1].name, 'he'));
  const shown = list.filter(([, m]) => textMatches(who, m.name)).slice(0, who ? 40 : 12);
  const count = audience === 'core' ? list.filter(([, m]) => m.isCore).length : audience === 'admins' ? list.filter(([, m]) => m.isStaff).length : audience === 'all' ? list.length : audience === 'people' ? ids.length : 1;
  const field = 'w-full rounded-xl bg-page px-3 py-3 text-sm outline-none';
  return (
    <div className="space-y-3 pb-2">
      <label className="block"><span className="mb-1 block text-13 font-bold text-ink-700">{tr('name')}</span><input className={field} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={tr('roundExample')} /></label>
      <div>
        <span className="mb-1 block text-13 font-bold text-ink-700">{tr('whoOrder')}</span>
        <div className="grid grid-cols-2 gap-1.5">
          {AUDIENCES.map((a) => (
            <button key={a.key} type="button" onClick={() => setAudience(a.key)}
              className={cn('rounded-xl px-3 py-2.5 text-start ring-1', audience === a.key ? 'bg-brand-600 text-white ring-brand-600' : 'bg-page text-ink-700 ring-transparent', a.key === 'all' && 'col-span-2')}>
              <b className="block text-13">{a.key === 'all' ? a.label : tr(`aud_${a.key}`)}</b><small className={cn('text-3xs', audience === a.key ? 'text-white/80' : 'text-ink-400')}>{a.key === 'all' ? a.hint : tr(`aud_${a.key}_hint`)}</small>
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-2xs text-ink-400">{tr.rich('willSee', { n: count, bdi: (c) => <bdi>{c}</bdi> })}{audience === 'me' ? tr('canWiden') : ''}</p>
        {audience === 'people' && (
          <div className="mt-2 rounded-xl bg-page p-2">
            <input value={who} onChange={(e) => setWho(e.target.value)} placeholder={tr('searchName')} className="mb-1 w-full rounded-lg bg-card px-3 py-2 text-sm outline-none" />
            <div className="max-h-56 overflow-y-auto">
              {shown.map(([id, m]) => (
                <label key={id} className="flex items-center gap-2.5 px-1 py-1.5 text-13">
                  <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={ids.includes(id)} onChange={(e) => setIds((s) => e.target.checked ? [...s, id] : s.filter((x) => x !== id))} />
                  <span className="flex-1">{m.name}</span>{m.isCore && <InlineIcon icon={Nut} className="text-ink-500" label={tr('core')} />}
                </label>
              ))}
            </div>
          </div>
        )}
      </div>
      <label className="block"><span className="mb-1 block text-13 font-bold text-ink-700">{tr('opensAt')}</span><input type="datetime-local" dir="ltr" className={`${field} text-right`} value={opens} onChange={(e) => setOpens(e.target.value)} /></label>
      <label className="block"><span className="mb-1 block text-13 font-bold text-ink-700">{tr('closesAt')}</span><input type="datetime-local" dir="ltr" className={`${field} text-right`} value={locks} onChange={(e) => setLocks(e.target.value)} /><small className="text-2xs text-ink-400">{tr('closesSub')}</small></label>
      <label className="block"><span className="mb-1 block text-13 font-bold text-ink-700">{tr('budgetPer')}</span><input inputMode="numeric" className={field} value={budget} onChange={(e) => setBudget(e.target.value.replace(/[^\d]/g, ''))} /><small className="text-2xs text-ink-400">{tr('budgetSub')}</small></label>
      <div className="rounded-xl bg-page p-3">
        <label className="flex items-center justify-between gap-3">
          <span><b className="block text-13 text-ink-900"><InlineIcon icon={Bell} /> {tr('autoTitle')}</b><small className="text-2xs text-ink-500">{auto ? tr('autoOn') : tr('autoOff')}</small></span>
          <input type="checkbox" className="h-6 w-6 shrink-0 accent-brand-600" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
        </label>
        <input value={nTitle} onChange={(e) => setNTitle(e.target.value)} maxLength={80} placeholder={tr('alertTitle', { title: title || tr('podiumOrder') })} className="mt-2 w-full rounded-lg bg-card px-3 py-2 text-13 font-bold outline-none" />
        <textarea value={nBody} onChange={(e) => setNBody(e.target.value)} maxLength={240} rows={2} placeholder={tr('alertBody', { budget: budget || DEFAULT_BUDGET })} className="mt-1.5 w-full resize-none rounded-lg bg-card px-3 py-2 text-13 outline-none" />
        <small className="text-3xs text-ink-400">{tr('alertEmpty')}</small>
      </div>
      <button type="button" disabled={!ok || busy} onClick={() => onSave({ title: title.trim(), opensAt: new Date(opens).toISOString(), locksAt: new Date(locks).toISOString(), budget: Number(budget) || DEFAULT_BUDGET, audience, audienceIds: audience === 'people' ? ids : [], autoNotify: auto, notifyTitle: nTitle, notifyBody: nBody })} className="w-full rounded-2xl bg-brand-600 py-3.5 font-extrabold text-white disabled:opacity-50">{tc('save')}</button>
      <div className="flex justify-between">
        <button type="button" onClick={onCancel} className="text-13 font-bold text-ink-500">{tc('cancel')}</button>
        {onDelete && <button type="button" onClick={onDelete} className="text-13 font-bold text-red-600">{tr('deleteRoundBtn')}</button>}
      </div>
    </div>
  );
}

function Catalog({ products, busy, act, post }: {
  products: PodiumProduct[]; busy: string | null;
  act: (label: string, fn: () => Promise<unknown>) => Promise<void>;
  post: (url: string, body: unknown, method?: string) => Promise<{ updated?: number; missing?: string[]; changed?: unknown[] }>;
}) {
  const tr = useTranslations('podiumManage');
  const when = useWhen();
  const [links, setLinks] = useState<Record<string, string>>({});
  const [result, setResult] = useState<string | null>(null);
  const missing = products.filter((p) => p.price == null && !p.hidden);
  const rest = products.filter((p) => p.price != null);
  const checked = products.map((p) => p.checkedAt).filter(Boolean).sort().at(-1);
  return (
    <div className="space-y-3">
      <div className="rounded-card bg-card p-4 ring-1 ring-black/[0.04]">
        <button type="button" disabled={!!busy} onClick={() => void act('check', async () => {
          const r = await post('/api/admin/podium/products', { action: 'check' });
          setResult([tr('updatedN', { n: r.updated ?? 0 }), r.changed?.length ? tr('priceChanges', { n: r.changed.length }) : '', r.missing?.length ? tr('notFoundN', { n: r.missing.length }) : ''].filter(Boolean).join(' · '));
        })} className="flex w-full items-center justify-center gap-2 rounded-2xl bg-ink-900 py-3 text-sm font-extrabold text-white disabled:opacity-60">
          <RefreshCw className={cn('h-4 w-4', busy === 'check' && 'animate-spin')} />{busy === 'check' ? tr('checking') : tr('checkPrices')}
        </button>
        <p className="mt-2 text-center text-2xs text-ink-400">{result ?? (checked ? tr('lastChecked', { when: when(checked) }) : '')}</p>
      </div>

      {missing.length > 0 && (
        <div className="rounded-card bg-card p-4 ring-1 ring-[#F5C26B]">
          <p className="text-[15px] font-extrabold text-ink-900"><InlineIcon icon={TriangleAlert} /> {tr.rich('missingTitle', { n: missing.length, bdi: (c) => <bdi>{c}</bdi> })}</p>
          <p className="mt-1 text-13 leading-relaxed text-ink-600">
            {tr.rich('missingBody', { b: (c) => <b>{c}</b> })}
          </p>
          <ol className="mt-2 space-y-0.5 rounded-xl bg-page px-3 py-2 text-2xs leading-relaxed text-ink-600">
            <li>{tr('fix1')}</li>
            <li>{tr('fix2')}</li>
            <li>{tr('fix3')}</li>
          </ol>
          {missing.map((p) => (
            <div key={p.id} className="mt-3 border-t border-page pt-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span dir="ltr" className="block text-left text-13 font-bold text-ink-900">{englishName(p.name)}</span>
                  <span className="block text-2xs text-ink-400">{[hebrewName(p.name), p.dept].filter(Boolean).join(' · ')}</span>
                  <span className="block text-2xs text-ink-400">{tr.rich('skuBarcode', { sku: p.sku, barcode: p.barcode, bdi: (c) => <bdi>{c}</bdi> })}</span>
                </div>
                <a href={`https://www.podiumsport.co.il/search/?q=${encodeURIComponent(englishName(p.name).slice(0, 60))}`} target="_blank" rel="noreferrer"
                  className="shrink-0 rounded-xl bg-page px-2.5 py-1.5 text-2xs font-extrabold text-brand-600">{tr('searchSite')}</a>
              </div>
              <div className="mt-2 flex gap-2">
                <input dir="ltr" value={links[p.id] ?? ''} onChange={(e) => setLinks((s) => ({ ...s, [p.id]: e.target.value }))} placeholder={tr('pasteLink')} className="min-w-0 flex-1 rounded-xl bg-page px-3 py-2 text-xs outline-none" />
                <button type="button" disabled={!links[p.id]?.trim() || !!busy} onClick={() => void act(`l${p.id}`, () => post('/api/admin/podium/products', { action: 'link', id: p.id, url: links[p.id] }))} className="flex items-center gap-1 rounded-xl bg-brand-600 px-3 text-xs font-extrabold text-white disabled:opacity-40"><Link2 className="h-3.5 w-3.5" />{busy === `l${p.id}` ? '…' : tr('addLink')}</button>
                <button type="button" disabled={!!busy} onClick={() => void act('h', () => post('/api/admin/podium/products', { action: 'hide', id: p.id, hidden: true }))} className="rounded-xl px-2 text-2xs font-bold text-ink-400">{tr('notNeeded')}</button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-card bg-card px-4 py-1 ring-1 ring-black/[0.04]">
        {rest.map((p) => (
          <div key={p.id} className={cn('flex items-center gap-3 border-b border-page py-2.5 last:border-0', (p.hidden || p.unavailable) && 'opacity-45')}>
            <div className="h-11 w-11 shrink-0 rounded-xl bg-white p-1 ring-1 ring-black/5"><ProductImage p={p} /></div>
            <div className="min-w-0 flex-1">
              <span dir="ltr" className="block truncate text-left text-13 font-bold">{englishName(p.name)}</span>
              <span className="block truncate text-2xs text-ink-400"><bdi dir="ltr">{shekelRound(p.price!)}</bdi>{hebrewName(p.name) ? ` · ${hebrewName(p.name)}` : ''}</span>
            </div>
            <button type="button" disabled={!!busy} onClick={() => void act('u', () => post('/api/admin/podium/products', { action: 'unavailable', id: p.id, unavailable: !p.unavailable }))}
              className={cn('rounded-xl px-2 py-1 text-2xs font-bold', p.unavailable ? 'bg-ink-900 text-white' : 'text-ink-400')}>
              {p.unavailable ? tr('soldOut') : tr('askSoldOut')}
            </button>
            <button type="button" aria-label={p.hidden ? tr('show') : tr('hide')} disabled={!!busy} onClick={() => void act('h', () => post('/api/admin/podium/products', { action: 'hide', id: p.id, hidden: !p.hidden }))} className="p-2 text-ink-400">
              {p.hidden ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
