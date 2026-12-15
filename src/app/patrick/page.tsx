'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { readLayout } from '@/lib/patrick/layout';
import { Bars, Card, Empty, ItemRow, LayoutCardView, Pill, Trend, type Item, type Labels, type TrendPoint } from '@/components/patrick/Cards';
import type { Bar } from '@/lib/patrick/layout';
import { PATRICK_APP_KEY, PATRICK_RETURN_KEY, isStandalone } from '@/lib/patrick/return';

// Patrick — the owner's console (Q-055). Admin-only (enforced server-side by every
// /api/patrick route); direct URL, not in the nav. Plain fetch, not useApi: this
// data should not be persisted to the SWR localStorage cache.

type Today = { itemsTarget?: number; itemsActual?: number; checksTarget?: number; checksActual?: number; status?: string };
type QueueSnap = { layout?: unknown; progress?: { lanes?: Bar[]; milestones?: Bar[]; trend?: TrendPoint[]; today?: Today }; updated?: string; doneToday?: number; doneWithoutEvidence?: string[]; now?: Item[]; next?: Item[]; waiting?: Item[]; all?: Item[] };
type Agent = { agent: string; state?: string; what?: string; ts?: string; stale?: boolean };
type Report = { name: string; text: string };
type Snap<T> = { ts: string; payload: T } | null;
type State = { queue: Snap<QueueSnap>; team: Snap<Agent[]>; report: Snap<Report[]> };
type Msg = { id: number; ts: string; dir: 'in' | 'out'; kind: string; body: string; options: string[] | null; def: string | null; deadline: string | null; answer: string | null };
type Tab = 'home' | 'map' | 'chat' | 'queue' | 'team' | 'reports';

const TABS: Tab[] = ['home', 'map', 'chat', 'queue', 'team', 'reports'];
const STALE_MS = 20 * 60_000;

async function call<T>(url: string, init?: RequestInit): Promise<{ status: number; data: T | null }> {
  const headers = await bearerHeaders(true);
  const r = await fetch(url, { ...init, headers, cache: 'no-store' });
  return { status: r.status, data: r.ok ? ((await r.json()) as T) : null };
}

export default function PatrickPage() {
  const t = useTranslations('patrick');
  const [tab, setTab] = useState<Tab>('home');
  const [denied, setDenied] = useState<number | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  const loadState = useCallback(async () => {
    const r = await call<State>('/api/patrick/state');
    if (r.status === 401 || r.status === 403) return setDenied(r.status);
    if (r.data) setState(r.data);
  }, []);
  const loadMsgs = useCallback(async () => {
    const r = await call<{ messages: Msg[] }>('/api/patrick/messages?since=0');
    if (r.status === 401 || r.status === 403) return setDenied(r.status);
    if (r.data) setMsgs(r.data.messages);
  }, []);

  // Opened from the Patrick icon: mark this home-screen container as Patrick's.
  useEffect(() => {
    try {
      // ?app=patrick comes from the manifest's start_url; a standalone window whose very
      // first page is /patrick was also launched from the Patrick icon (iOS may launch the
      // saved URL instead of start_url). The club app never opens /patrick as its first page.
      const fromIcon = new URLSearchParams(window.location.search).get('app') === 'patrick'
        || (isStandalone() && window.history.length <= 1);
      if (fromIcon) localStorage.setItem(PATRICK_APP_KEY, '1');
    } catch {}
  }, []);

  useEffect(() => {
    loadState();
    loadMsgs();
    const a = setInterval(loadState, 30_000);
    const b = setInterval(loadMsgs, 5_000);
    return () => { clearInterval(a); clearInterval(b); };
  }, [loadState, loadMsgs]);

  useEffect(() => { if (tab === 'chat') bottom.current?.scrollIntoView(); }, [tab, msgs.length]);

  async function send() {
    const v = text.trim();
    if (!v || busy) return;
    setBusy(true);
    const r = await call('/api/patrick/inbox', { method: 'POST', body: JSON.stringify({ text: v.slice(0, 4000) }) });
    setBusy(false);
    if (r.status === 200) { setText(''); loadMsgs(); }
  }
  async function answer(id: number, option: string) {
    await call('/api/patrick/answer', { method: 'POST', body: JSON.stringify({ id, option }) });
    loadMsgs();
  }

  if (denied) {
    return (
      <div dir="rtl" className="flex min-h-dvh flex-col items-center justify-center gap-6 p-8 text-center">
        <img src="/patrick/icon-192.png" alt="" width={96} height={96} className="rounded-[22px] shadow-sm" />
        <div className="text-2xl font-bold text-[#0B0D1A]">{t('title')}</div>
        <div className="text-gray-600">{denied === 401 ? t('signInHint') : t('adminOnly')}</div>
        {denied === 401 && (
          <a
            href="/welcome"
            onClick={() => { try { localStorage.setItem(PATRICK_RETURN_KEY, String(Date.now())); } catch {} }}
            className="min-h-11 rounded-full bg-[#0B0D1A] px-8 py-3 font-semibold text-white"
          >
            {t('signInButton')}
          </a>
        )}
      </div>
    );
  }

  const q = state?.queue?.payload ?? {};
  const team = (state?.team?.payload ?? []).map((a) => ({ ...a, stale: a.stale ?? (a.state !== 'stopped' && !!a.ts && Date.now() - Date.parse(a.ts) > STALE_MS) }));
  const reports = state?.report?.payload ?? [];
  const l: Labels = { evidenceOk: t('evidenceOk'), evidenceBad: t('evidenceBad'), empty: t('emptyCard'), done: t('done'), inProgress: t('inProgress'), left: t('left') };
  const list = (xs: Item[] | undefined, empty: string) =>
    xs && xs.length ? xs.map((i) => <ItemRow key={i.id} i={i} l={l} />) : <Empty text={empty} />;
  const layout = readLayout(q.layout);
  const pr = q.progress ?? {};
  const today = pr.today ?? {};
  const tone = today.status === 'green' ? 'ok' : today.status === 'amber' ? 'warn' : today.status === 'red' ? 'bad' : undefined;

  return (
    <div dir="rtl" className="mx-auto min-h-screen max-w-xl bg-[#fafaf8] pb-40">
      <header className="sticky top-0 z-10 border-b border-gray-200 bg-[#fafaf8] px-4 pb-2 pt-3">
        <h1 className="text-[22px] font-bold">{t('title')}</h1>
        <div className="text-xs text-gray-500">
          {q.updated ? t('updated', { when: String(q.updated).replace('T', ' ').slice(0, 16) }) : t('subtitle')}
          {q.doneWithoutEvidence?.length ? ` · ${t('doneNoEvidence', { count: q.doneWithoutEvidence.length })}` : ''}
        </div>
      </header>

      <main className="px-4 pt-3">
        {tab === 'home' && layout && layout.map((c, k) => <LayoutCardView key={`${c.key}-${k}`} card={c} data={q} l={l} />)}

        {tab === 'home' && !layout && (
          <>
            <div className="mb-2.5 grid grid-cols-3 gap-2">
              {[[q.now?.length, t('statNow')], [q.doneToday, t('statDone')], [q.waiting?.length, t('statWaiting')]].map(([n, l]) => (
                <div key={String(l)} className="rounded-2xl border border-gray-200 bg-white p-2.5 text-center">
                  <b className="block text-[22px]">{n ?? '–'}</b><span className="text-xs text-gray-500">{l}</span>
                </div>
              ))}
            </div>
            <Card title={t('waiting')}>{list(q.waiting?.map((i) => ({ ...i, note: i.needs_owner })), t('emptyWaiting'))}</Card>
            <Card title={t('now')}>{list(q.now, t('emptyNow'))}</Card>
            <Card title={t('next')}>{list(q.next, t('emptyNext'))}</Card>
          </>
        )}

        {tab === 'chat' && (
          <div className="flex flex-col gap-2">
            {msgs.filter((m) => m.kind !== 'answer').length === 0 && <div className="text-sm text-gray-500">{t('emptyChat')}</div>}
            {msgs.filter((m) => m.kind !== 'answer').map((m) => (
              <div key={m.id} className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 ${m.dir === 'in' ? 'self-start bg-gray-900 text-white' : 'self-end border border-gray-200 bg-white'}`}>
                {m.kind === 'report' ? `${t('reportPrefix')} ${m.body}` : m.body}
                {m.kind === 'question' && m.options ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {m.options.map((o) => {
                      const on = m.answer ? o === m.answer : o === m.def;
                      return (
                        <button key={o} disabled={!!m.answer} onClick={() => answer(m.id, o)}
                          className={`min-h-[44px] rounded-full border border-[#1525FF] px-3.5 text-sm disabled:opacity-50 ${on ? 'bg-[#1525FF] text-white' : 'bg-white text-[#1525FF]'}`}>
                          {o}{m.answer === o ? ' ✓' : ''}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                {m.kind === 'question' && m.deadline && !m.answer ? (
                  <div className="mt-1 text-[11px] text-gray-500">{t('defaultAt', { def: m.def ?? '', when: m.deadline.replace('T', ' ').slice(0, 16) })}</div>
                ) : null}
                <div className={`mt-1 text-[11px] ${m.dir === 'in' ? 'text-gray-300' : 'text-gray-500'}`}>
                  {new Date(m.ts).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}
                </div>
              </div>
            ))}
            <div ref={bottom} />
          </div>
        )}

        {tab === 'map' && (
          <>
            <Card title={t('todayVsTarget')}>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm">{t('todayItems', { actual: today.itemsActual ?? 0, target: today.itemsTarget ?? 0 })}</span>
                <Pill tone={tone}>{t(`status_${tone ? today.status : 'none'}`)}</Pill>
              </div>
              <div className="text-sm">{t('todayChecks', { actual: today.checksActual ?? 0, target: today.checksTarget ?? 0 })}</div>
            </Card>
            <Card title={t('trend7')}><Trend points={pr.trend ?? []} l={l} /></Card>
            <Card title={t('byMilestone')}><Bars bars={pr.milestones ?? []} l={l} /></Card>
            <Card title={t('byLane')}><Bars bars={pr.lanes ?? []} l={l} /></Card>
          </>
        )}

        {tab === 'queue' && <Card title={t('queueTitle', { count: q.all?.length ?? 0 })}>{list(q.all, t('emptyQueue'))}</Card>}

        {tab === 'team' && (
          <Card title={t('team')}>
            {team.length ? team.map((a) => (
              <div key={a.agent} className="flex items-baseline gap-2 border-t border-gray-100 py-2 first:border-t-0">
                <span className="flex-1 text-sm"><b>{a.agent}</b><div className="text-xs text-gray-500">{a.what}</div></span>
                <Pill tone={a.stale ? 'bad' : a.state === 'stopped' ? undefined : 'ok'}>{a.stale ? t('stale') : a.state}</Pill>
              </div>
            )) : <div className="text-sm text-gray-500">{t('emptyTeam')}</div>}
          </Card>
        )}

        {tab === 'reports' && (reports.length ? reports.map((r) => (
          <Card key={r.name} title={r.name}><pre className="whitespace-pre-wrap font-mono text-[13px]">{r.text}</pre></Card>
        )) : <Card><div className="text-sm text-gray-500">{t('emptyReports')}</div></Card>)}
      </main>

      {tab === 'chat' && (
        <form onSubmit={(e) => { e.preventDefault(); send(); }}
          className="fixed inset-x-0 bottom-[calc(58px+env(safe-area-inset-bottom))] mx-auto flex max-w-xl gap-2 border-t border-gray-200 bg-[#fafaf8] px-3 py-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={4000} placeholder={t('placeholder')}
            className="min-h-[44px] flex-1 resize-none rounded-2xl border border-gray-200 px-3.5 py-2 text-base" />
          <button disabled={busy || !text.trim()} className="min-h-[44px] rounded-full bg-gray-900 px-4 text-white disabled:opacity-50">{t('send')}</button>
        </form>
      )}

      <nav className="fixed inset-x-0 bottom-0 mx-auto flex max-w-xl border-t border-gray-200 bg-white pb-[env(safe-area-inset-bottom)]">
        {TABS.map((k) => (
          <button key={k} onClick={() => setTab(k)} className={`min-h-[44px] flex-1 py-2.5 text-xs ${tab === k ? 'font-semibold text-gray-900' : 'text-gray-500'}`}>
            {t(`tab_${k}`)}
          </button>
        ))}
      </nav>
    </div>
  );
}
