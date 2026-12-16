'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { RunningNow, TeamFlow } from '@/components/patrick/TeamFlow';
import { Bars, Card, Empty, Icons, ItemRow, PATRICK_THEME, Pill, Ring, Trend, type Item, type Labels, type TrendPoint } from '@/components/patrick/Cards';
import type { Bar } from '@/lib/patrick/layout';
import { AgentToday, LiveBoard, Dot, type OwnerQuestion, type TileKey, type Today as TodayCounts } from '@/components/patrick/Board';
import { ago, buildBoard, ilDay, type BoardAgent, type BoardItem, type Stage } from '@/lib/patrick/board';
import { PATRICK_APP_KEY, PATRICK_RETURN_KEY, isStandalone } from '@/lib/patrick/return';

// Patrick — the owner's console (Q-055). Admin-only (enforced server-side by every
// /api/patrick route); direct URL, not in the nav. Plain fetch, not useApi: this
// data should not be persisted to the SWR localStorage cache.

type Today = { itemsTarget?: number; itemsActual?: number; checksTarget?: number; checksActual?: number; status?: string };
type QueueSnap = { layout?: unknown; progress?: { lanes?: Bar[]; milestones?: Bar[]; trend?: TrendPoint[]; today?: Today }; updated?: string; doneToday?: number; doneWithoutEvidence?: string[]; now?: Item[]; next?: Item[]; waiting?: Item[]; all?: Item[]; owner_questions?: OwnerQuestion[]; today?: TodayCounts };
type Agent = BoardAgent;
type Report = { name: string; text: string };
type Snap<T> = { ts: string; payload: T } | null;
type State = { queue: Snap<QueueSnap>; team: Snap<Agent[]>; report: Snap<Report[]> };
type Msg = { id: number; ts: string; dir: 'in' | 'out'; kind: string; body: string; options: string[] | null; def: string | null; deadline: string | null; answer: string | null };
type Tab = 'home' | 'map' | 'chat' | 'queue' | 'team' | 'reports';

const TABS: Tab[] = ['home', 'chat', 'map', 'queue', 'team', 'reports'];
const LIVE_MS = 3 * 60_000; // the Mac worker posts every 60 s
const STALE_MS = 20 * 60_000;

async function call<T>(url: string, init?: RequestInit): Promise<{ status: number; data: T | null }> {
  // A dropped connection (backgrounded PWA, flaky network) is status 0, never a throw:
  // the next poll retries, and nothing reaches Sentry or the screen.
  try {
    const headers = await bearerHeaders(true);
    const r = await fetch(url, { ...init, headers, cache: 'no-store' });
    return { status: r.status, data: r.ok ? ((await r.json().catch(() => null)) as T | null) : null };
  } catch {
    return { status: 0, data: null };
  }
}

export default function PatrickPage() {
  const t = useTranslations('patrick');
  const [tab, setTab] = useState<Tab>('home');
  const [open, setOpen] = useState<Item | null>(null);
  const [agentOpen, setAgentOpen] = useState<Agent | null>(null);
  const [qf, setQf] = useState<string>('all');
  const [qfLabel, setQfLabel] = useState<string>('');
  const [report, setReport] = useState<{ name: string; text: string } | null>(null);
  const pick = (f: string, label = '') => { setQf(f); setQfLabel(label); setTab('queue'); };
  const [denied, setDenied] = useState<number | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLElement>(null);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setClock(Date.now()), 5_000); return () => clearInterval(id); }, []);

  // 'connecting' until a fresh server answer arrives (first load, and every return to the app):
  // the chip is red only when the SERVER's newest snapshot is old, never from a stale copy in memory.
  const [conn, setConn] = useState<'connecting' | 'ok'>('connecting');
  const [netFail, setNetFail] = useState(false);
  const [sendErr, setSendErr] = useState(false);
  const [toast, setToast] = useState<{ text: string; bad: boolean } | null>(null);
  const [focusMsg, setFocusMsg] = useState<number | null>(null);
  const [answered, setAnswered] = useState<Set<string>>(() => new Set());
  const loadState = useCallback(async () => {
    const r = await call<State>('/api/patrick/state');
    if (r.status === 401 || r.status === 403) return setDenied(r.status);
    if (r.data) { setState(r.data); setConn('ok'); setNetFail(false); }
    // A failed refresh keeps the last data on screen but says so; it never paints it as fresh or as red.
    else if (r.status === 0 || r.status >= 500) { setNetFail(true); setConn('ok'); }
  }, []);
  const loadMsgs = useCallback(async () => {
    const r = await call<{ messages: Msg[] }>('/api/patrick/messages?since=0');
    if (r.status === 401 || r.status === 403) { setDenied(r.status); return true; }
    if (r.data) setMsgs(r.data.messages);
    return r.status !== 0;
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
      // A push for one question deep-links here as ?m=<message id>: open the chat on it.
      const m = Number(new URLSearchParams(window.location.search).get('m'));
      if (m) { setFocusMsg(m); setTab('chat'); }
    } catch {}
  }, []);

  useEffect(() => {
    loadState();
    loadMsgs();
    // Poll only while visible; back off after failures (5 s → 60 s), catch up on return.
    let fails = 0, stop = false, timer: ReturnType<typeof setTimeout> | undefined, n = 0;
    const tick = async () => {
      if (stop) return;
      if (document.visibilityState === 'visible') {
        const ok = await loadMsgs();
        if (++n % 2 === 0) await loadState();
        fails = ok ? 0 : Math.min(fails + 1, 4);
      }
      if (!stop) timer = setTimeout(tick, 5_000 * 2 ** fails > 60_000 ? 60_000 : 5_000 * 2 ** fails);
    };
    timer = setTimeout(tick, 5_000);
    let hiddenAt = 0;
    const onVis = () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
      // Back after a long time away: start from the home screen, not wherever it was left.
      if (hiddenAt && Date.now() - hiddenAt > 30 * 60_000) setTab('home');
      fails = 0; clearTimeout(timer); setConn('connecting'); setClock(Date.now()); loadState(); tick();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => { stop = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onVis); };
  }, [loadState, loadMsgs]);

  useEffect(() => {
    if (tab !== 'chat') return;
    const el = focusMsg ? document.getElementById(`m-${focusMsg}`) : null;
    if (el) el.scrollIntoView({ block: 'center' }); else bottom.current?.scrollIntoView();
  }, [tab, msgs.length, focusMsg]);

  async function send(preset?: string) {
    const v = (preset ?? text).trim();
    if (!v || busy) return;
    setBusy(true);
    const r = await call('/api/patrick/inbox', { method: 'POST', body: JSON.stringify({ text: v.slice(0, 4000) }) });
    setBusy(false);
    setSendErr(r.status !== 200);
    if (r.status === 200) { setText(''); loadMsgs(); }
  }
  async function answer(id: number, option: string) {
    const r = await call('/api/patrick/answer', { method: 'POST', body: JSON.stringify({ id, option }) });
    loadMsgs();
    return r.status === 200 || r.status === 409; // 409: already answered — the answer stands
  }
  const flash = (text: string, bad = false) => { setToast({ text, bad }); setTimeout(() => setToast(null), 4000); };

  const theme = { ...PATRICK_THEME, background: 'var(--p-bg)', color: 'var(--p-text)' } as React.CSSProperties;

  if (denied) {
    return (
      <div dir="rtl" style={theme} className="flex h-full flex-col items-center justify-center gap-6 overflow-y-auto p-8 text-center">
        <img src="/patrick/icon-192.png" alt="" width={88} height={88} className="rounded-[22px]" />
        <div className="text-[28px] font-bold">{t('title')}</div>
        <div className="max-w-xs text-[15px]" style={{ color: 'var(--p-muted)' }}>{denied === 401 ? t('signInHint') : t('adminOnly')}</div>
        {denied === 401 && (
          <a href="/welcome"
            onClick={() => { try { localStorage.setItem(PATRICK_RETURN_KEY, String(Date.now())); } catch {} }}
            className="min-h-12 rounded-2xl px-10 py-3.5 text-[16px] font-semibold" style={{ background: 'var(--p-accent)', color: '#0b0d12' }}>
            {t('signInButton')}
          </a>
        )}
      </div>
    );
  }

  const q = state?.queue?.payload ?? {};
  const team = (state?.team?.payload ?? []).map((a) => ({ ...a, stale: a.stale ?? (a.state !== 'stopped' && !!a.ts && Date.now() - Date.parse(a.ts) > STALE_MS) }));
  const reports = state?.report?.payload ?? [];
  const l: Labels = { evidenceOk: t('evidenceOk'), evidenceBad: t('evidenceBad'), empty: t('emptyCard'), done: t('done'), inProgress: t('inProgress'), left: t('left'), trendUnit: t('trendUnit') };
  const list = (xs: Item[] | undefined, empty: string, max = 99) =>
    xs && xs.length ? xs.slice(0, max).map((i) => <ItemRow key={i.id} i={i} l={l} onOpen={setOpen} />) : <Empty text={empty} />;
  const pr = q.progress ?? {};
  const today = pr.today ?? {};
  const tone = today.status === 'green' ? 'ok' : today.status === 'amber' ? 'warn' : today.status === 'red' ? 'bad' : undefined;
  const live = !!state?.queue?.ts && clock - Date.parse(state.queue.ts) < LIVE_MS;
  const loading = !state || conn === 'connecting';
  const hasQueue = !!state?.queue;
  const board = buildBoard((q.all ?? []) as BoardItem[], ilDay(clock), (iso) => ilDay(Date.parse(iso)));
  const a_ = ago(state?.queue?.ts, clock);
  const agoText = a_ ? t(`ago_${a_.unit}`, { n: a_.n }) : '';
  // A critical question is answered on its chat question row when the worker has posted one,
  // otherwise as a chat line Patrick reads ("[id] option").
  const questionRow = (q: OwnerQuestion) => msgs.find((m) => m.kind === 'question' && m.body.startsWith(`[${q.id}]`));
  const questions = (q.owner_questions ?? []).filter((x) => !answered.has(x.id) && !questionRow(x)?.answer);
  async function answerCritical(x: OwnerQuestion, option: string) {
    // The card stays until the answer is actually stored; a failure says so and keeps it.
    const row = questionRow(x);
    const ok = row && row.options?.includes(option) ? await answer(row.id, option)
      : (await call('/api/patrick/inbox', { method: 'POST', body: JSON.stringify({ text: `[${x.id}] ${option}` }) })).status === 200;
    if (ok) { setAnswered((s) => new Set(s).add(x.id)); flash(t('answeredToast', { option })); }
    else flash(t('answerFailed'), true);
    loadMsgs();
  }
  const firstOpenQuestion = () => {
    const m = msgs.find((x) => x.kind === 'question' && !x.answer);
    if (m) setFocusMsg(m.id);
    setTab('chat');
  };
  const onTile = (k: TileKey) => {
    if (k === 'agents') return setTab('team');
    if (k === 'done') return pick('stage:live', t('tile_done'));
    if (k === 'working') return pick('stage:working', t('tile_working'));
    if (k === 'bugs') return pick('bugs', t('tile_bugs'));
    pick('today', t('tile_tasks'));
  };
  const now = new Date();
  const hour = Number(now.toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Jerusalem' }));
  const greet = hour < 5 ? 'greetNight' : hour < 12 ? 'greetMorning' : hour < 17 ? 'greetNoon' : hour < 21 ? 'greetEvening' : 'greetNight';
  const dateLine = now.toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Jerusalem' });
  const muted = { color: 'var(--p-muted)' };
  const chatMsgs = msgs.filter((m) => m.kind !== 'answer');
  const suggestions = [t('suggest1'), t('suggest2'), t('suggest3')];

  // overflow-wrap:anywhere is inherited by every row: one unbreakable token (a path, a
  // commit id, an English word in a Hebrew title) used to make the page wider than the
  // phone, iOS zoomed the layout out, and the tab bar slid off the bottom.
  return (
    <div dir="rtl" style={{ ...theme, overflowWrap: 'anywhere' }} className="mx-auto flex h-full max-w-xl flex-col overflow-x-clip">
      <main ref={scroller} className="min-h-0 w-full flex-1 overflow-y-auto overflow-x-clip overscroll-contain px-4 pb-6 pt-5">
        {tab === 'home' && (
          <>
            <div className="flex min-h-11 items-center justify-between gap-3">
              <span className="truncate text-[14px]" style={muted}>{dateLine}</span>
              <button type="button" onClick={() => setTab('team')} className="flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3 text-[13px] active:opacity-60" style={{ borderColor: 'var(--p-border)', background: 'var(--p-surface)' }}>
                <Dot pulse={live && !loading && !netFail} color={loading || !hasQueue || netFail ? 'var(--p-muted)' : live ? 'var(--p-green)' : 'var(--p-red)'} />
                {loading ? (netFail ? t('noNetTitle') : t('connecting')) : !hasQueue ? t('noSnapshotChip') : netFail ? t('noNetChip', { ago: agoText }) : live ? t('liveAgo', { ago: agoText }) : t('offAgo', { ago: agoText })}
              </button>
            </div>
            <h1 className="mb-5 text-[30px] font-bold leading-tight">{t(greet)}</h1>

            {/* Never show zeros or "nothing needs you" as facts when there is no fresh data. */}
            {!hasQueue ? (
              <Card>
                <div className="text-[16px] font-semibold">{loading ? (netFail ? t('noNetTitle') : t('connecting')) : t('noSnapshotTitle')}</div>
                <p className="mt-1 text-[14px] leading-relaxed" style={muted}>{loading ? (netFail ? t('noNetBody') : t('connectingBody')) : t('noSnapshotBody')}</p>
              </Card>
            ) : null}
            {hasQueue && netFail && !loading ? (
              <div role="status" className="mb-3 rounded-2xl border px-4 py-3 text-[14px]" style={{ borderColor: 'var(--p-border)', background: 'var(--p-surface)' }}>{t('noNetBody')}</div>
            ) : null}
            {hasQueue && !live && !loading && !netFail ? (
              <div role="status" className="mb-3 rounded-2xl border px-4 py-3 text-[14px] leading-relaxed"
                style={{ borderColor: 'color-mix(in srgb, var(--p-red) 45%, var(--p-border))', background: 'var(--p-surface)' }}>
                {t('staleBanner', { when: state?.queue?.ts ? `${new Date(state.queue.ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'numeric', timeZone: 'Asia/Jerusalem' }).replace('/', '.')} · ${new Date(state.queue.ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jerusalem' })}` : '' })}
              </div>
            ) : null}

            {hasQueue ? <LiveBoard board={board} team={team} questions={questions} today={q.today ?? {}}
              onItem={setOpen} onAgent={setAgentOpen} onAnswer={answerCritical} onTile={onTile} onMoreQuestions={firstOpenQuestion}
              onStage={(s: Stage) => pick(`stage:${s}`, t(`stage2_${s}`))} /> : null}
            <div className="mt-1 text-center text-[12px]" style={muted}>
              {q.updated ? t('updated', { when: new Date(q.updated).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' }) }) : t('subtitle')}
            </div>
          </>
        )}

        {tab === 'chat' && (
          <>
            <h1 className="mb-1 text-[28px] font-bold">{t('chatTitle')}</h1>
            <p className="mb-4 text-[15px] leading-relaxed" style={muted}>{t('chatIntro')}</p>
            <div className="flex flex-col gap-2.5">
              {chatMsgs.length === 0 && (
                <Card>
                  <div className="mb-3 text-[14px]" style={muted}>{t('trySaying')}</div>
                  <div className="flex flex-wrap gap-2">
                    {suggestions.map((s) => (
                      <button key={s} onClick={() => send(s)} disabled={busy}
                        className="min-h-11 rounded-2xl border px-4 text-[14px]" style={{ borderColor: 'var(--p-border)', background: 'var(--p-surface2)' }}>{s}</button>
                    ))}
                  </div>
                </Card>
              )}
              {chatMsgs.map((m) => (
                <div key={m.id} id={`m-${m.id}`}
                  className={`max-w-[85%] ${focusMsg === m.id ? 'ring-2 ring-[var(--p-amber)]' : ''} whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 text-[15px] leading-relaxed ${m.dir === 'in' ? 'self-start' : 'self-end border'}`}
                  style={m.dir === 'in' ? { background: 'var(--p-accent)', color: '#0b0d12' } : { background: 'var(--p-surface)', borderColor: 'var(--p-border)' }}>
                  {m.kind === 'report' ? `${t('reportPrefix')} ${m.body}` : m.body.replace(/^\[[^\]]{1,60}\]\s*/, '')}
                  {m.kind === 'question' && m.options ? (
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {m.options.map((o) => {
                        const on = !!m.answer && o === m.answer; // the default is labelled below, never painted as chosen
                        return (
                          <button key={o} disabled={!!m.answer} onClick={() => answer(m.id, o)}
                            className="min-h-11 rounded-2xl border px-4 text-[14px] disabled:opacity-60"
                            style={on ? { background: 'var(--p-accent)', color: '#0b0d12', borderColor: 'var(--p-accent)' } : { borderColor: 'var(--p-border)', background: 'var(--p-surface2)' }}>
                            {o}{m.answer === o ? ' ✓' : ''}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                  {m.kind === 'question' && !m.answer && m.def ? (
                    <div className="mt-1.5 text-[12px]" style={muted}>
                      {m.deadline ? t('defaultAt', { def: m.def, when: new Date(m.deadline).toLocaleString('he-IL', { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' }) }) : t('defaultIs', { def: m.def })}
                    </div>
                  ) : null}
                  <div className="mt-1 text-[11px] opacity-70">
                    {new Date(m.ts).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}
                  </div>
                </div>
              ))}
              <div ref={bottom} />
            </div>
          </>
        )}

        {tab === 'map' && (
          <>
            <h1 className="mb-4 text-[28px] font-bold">{t('mapTitle')}</h1>
            <Card title={t('todayVsTarget')} icon={Icons.clock} glow>
              <div className="flex items-center gap-4">
                <Ring value={today.itemsActual ?? 0} target={today.itemsTarget ?? 0} tone={tone ?? 'accent'} />
                <div className="flex-1">
                  <div className="mb-2"><Pill tone={tone}>{t(`status_${tone ? today.status : 'none'}`)}</Pill></div>
                  <div className="text-[15px]">{t('todayItems', { actual: today.itemsActual ?? 0, target: today.itemsTarget ?? 0 })}</div>
                  <div className="text-[15px]" style={muted}>{t('todayChecks', { actual: today.checksActual ?? 0, target: today.checksTarget ?? 0 })}</div>
                </div>
              </div>
            </Card>
            <Card title={t('byMilestone')} icon={Icons.flag}><Bars bars={pr.milestones ?? []} l={l} onPick={(b) => pick(`ms:${b.key}`, String(b.title ?? b.key))} /></Card>
            <Card title={t('trend7')} icon={Icons.pulse}><Trend points={pr.trend ?? []} l={l} /></Card>
            <Card title={t('byLane')} icon={Icons.map}><Bars bars={pr.lanes ?? []} l={l} onPick={(b) => pick(`lane:${b.key}`, String(b.title ?? b.key))} /></Card>
          </>
        )}

        {tab === 'queue' && (() => {
          const open_ = (q.all ?? []).filter((i) => !i.done);
          const src = qf === 'waiting' ? q.waiting?.map((i) => ({ ...i, note: i.needs_owner })) : qf === 'now' ? q.now : qf === 'next' ? q.next
            : qf.startsWith('lane:') ? (q.all ?? []).filter((i) => String(i.lane || '').toLowerCase() === qf.slice(5))
            : qf.startsWith('ms:') ? (q.all ?? []).filter((i) => i.milestone === qf.slice(3))
            : qf.startsWith('stage:') ? board.columns[qf.slice(6) as Stage] as Item[]
            : qf === 'today' ? [...board.columns.working, ...board.columns.qa, ...board.columns.live.filter((i) => i.done_at && ilDay(Date.parse(i.done_at)) === ilDay(clock))] as Item[]
            : qf === 'bugs' ? (q.all ?? []).filter((i) => q.today?.bugIds?.includes(i.id))
            : qf === 'noev' ? (q.all ?? []).filter((i) => q.doneWithoutEvidence?.includes(i.id)) : open_;
          return (
            <>
              <h1 className="mb-1 text-[28px] font-bold">{t('queueTitle', { count: src?.length ?? 0 })}</h1>
              {qfLabel && qf.includes(':') ? <div className="mb-3 text-[14px]" style={muted}>{qfLabel}</div> : <div className="mb-2" />}
              <div className="mb-3 flex gap-2 overflow-x-auto">
                {(['all', 'waiting', 'now', 'next'] as const).map((f) => (
                  <button key={f} onClick={() => { setQf(f); setQfLabel(''); }} className="min-h-11 shrink-0 rounded-full border px-4 text-[14px]"
                    style={qf === f ? { background: 'var(--p-accent)', color: '#0b0d12', borderColor: 'var(--p-accent)' } : { borderColor: 'var(--p-border)', background: 'var(--p-surface)', color: 'var(--p-text)' }}>
                    {t(`filter_${f}`)}
                  </button>
                ))}
              </div>
              <Card>{list(src, t('emptyQueue'))}</Card>
            </>
          );
        })()}

        {tab === 'team' && (
          <>
            <h1 className="mb-1 text-[28px] font-bold">{t('flowTitle')}</h1>
            <p className="mb-4 text-[15px] leading-snug" style={muted}>{t('flowSub')}</p>
            <RunningNow team={team} next={q.next?.[0] ?? null} clock={clock} onAgent={setAgentOpen} />
            <TeamFlow team={team} onAgent={setAgentOpen} />
          </>
        )}

        {tab === 'reports' && (
          <>
            <h1 className="mb-4 text-[28px] font-bold">{t('tab_reports')}</h1>
            {reports.length ? reports.map((r) => (
              <Card key={r.name} title={r.name} icon={Icons.reports}>
                <button type="button" onClick={() => setReport(r)} className="block w-full text-start active:opacity-60">
                  <pre className="line-clamp-6 whitespace-pre-wrap font-sans text-[14px] leading-relaxed" style={muted}>{r.text}</pre>
                  <div className="mt-2 text-[13px]" style={{ color: 'var(--p-accent)' }}>{t('readAll')} ‹</div>
                </button>
              </Card>
            )) : <Card><Empty text={t('emptyReports')} /></Card>}
          </>
        )}
      </main>

      {tab === 'chat' && (
        <form onSubmit={(e) => { e.preventDefault(); send(); }}
          className="relative flex shrink-0 items-end gap-2 border-t px-3 py-2" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) window.scrollTo(0, 0); }}
          style={{ background: 'var(--p-bg)', borderColor: 'var(--p-border)' }}>
          {sendErr ? <div role="alert" className="absolute -top-6 start-4 text-[13px]" style={{ color: 'var(--p-red)' }}>{t('sendFailed')}</div> : null}
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={4000} placeholder={t('placeholder')}
            className="min-h-12 flex-1 resize-none rounded-2xl border px-4 py-3 text-base outline-none"
            style={{ background: 'var(--p-surface)', borderColor: 'var(--p-border)', color: 'var(--p-text)' }} />
          <button disabled={busy || !text.trim()} className="min-h-12 rounded-2xl px-5 font-semibold disabled:opacity-40"
            style={{ background: 'var(--p-accent)', color: '#0b0d12' }}>{t('send')}</button>
        </form>
      )}

      {toast ? (
        <div role="status" className="fixed inset-x-4 bottom-[calc(76px+env(safe-area-inset-bottom))] z-40 mx-auto max-w-md rounded-2xl border px-4 py-3 text-center text-[15px]"
          style={{ background: 'var(--p-surface2)', borderColor: toast.bad ? 'var(--p-red)' : 'var(--p-border)', color: toast.bad ? 'var(--p-red)' : 'var(--p-text)' }}>
          {toast.text}
        </div>
      ) : null}

      {report && (
        <div className="fixed inset-0 z-50 flex flex-col" style={{ background: 'var(--p-bg)' }}>
          <div className="flex items-center justify-between border-b px-4 py-3" style={{ borderColor: 'var(--p-border)' }}>
            <div className="truncate text-[16px] font-semibold">{report.name}</div>
            <button onClick={() => setReport(null)} className="min-h-11 rounded-xl px-4 text-[15px]" style={{ color: 'var(--p-accent)' }}>{t('close')}</button>
          </div>
          <pre className="flex-1 overflow-auto whitespace-pre-wrap p-4 pb-[calc(24px+env(safe-area-inset-bottom))] font-sans text-[15px] leading-relaxed">{report.text}</pre>
        </div>
      )}

      {agentOpen && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/60" onClick={() => setAgentOpen(null)}>
          <div role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}
            className="mx-auto max-h-[80dvh] w-full max-w-xl overflow-auto rounded-t-3xl border-t p-5 pb-[calc(20px+env(safe-area-inset-bottom))]"
            style={{ background: 'var(--p-surface)', borderColor: 'var(--p-border)' }}>
            <div className="mx-auto mb-4 h-1 w-10 rounded-full" style={{ background: 'var(--p-border)' }} />
            <div className="mb-1 flex flex-wrap gap-2">{agentOpen.role ? <Pill>{agentOpen.role}</Pill> : null}
              {agentOpen.state ? <Pill tone={agentOpen.stale ? 'bad' : 'ok'}>{agentOpen.state === 'failed' ? t('agentState_failed') : agentOpen.stale ? t('stale') : t.has(`agentState_${agentOpen.state}`) ? t(`agentState_${agentOpen.state}`) : agentOpen.state}</Pill> : null}</div>
            <h2 className="mb-3 mt-2 text-[20px] font-bold">{agentOpen.agent}</h2>
            {agentOpen.what ? <p className="mb-4 text-[15px] leading-relaxed" style={muted}>{agentOpen.what}</p> : null}
            {agentOpen.item ? (
              <div className="mb-4 rounded-2xl p-3" style={{ background: 'var(--p-surface2)' }}>
                <div className="text-[13px]" style={muted}>{t('flowNow')}</div>
                <div className="text-[12px] tabular-nums" style={muted}>{agentOpen.item.id}</div>
                <div dir="auto" className="text-[16px] leading-snug">{agentOpen.item.title}</div>
                {agentOpen.since ? <div className="mt-1 text-[12px]" style={muted}>{t('since', { when: new Date(agentOpen.since).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jerusalem' }) })}</div> : null}
              </div>
            ) : null}
            <div className="mb-1 text-[13px]" style={muted}>{t('lastDid')}</div>
            <p className="mb-2 whitespace-pre-wrap text-[16px] leading-relaxed">{agentOpen.last || t('lastUnknown')}</p>
            {agentOpen.stale || agentOpen.state === 'failed' ? (
              <p className="mb-2 text-[15px]"><span style={muted}>{t('nextStep')} </span>{agentOpen.action || t('nextStepDefault')}</p>
            ) : null}
            <div className="mb-2 mt-4 text-[13px] font-semibold" style={muted}>{t('floorToday')}</div>
            <div className="mb-4"><AgentToday a={agentOpen} /></div>
            {agentOpen.ts ? <div className="mb-5 text-[12px]" style={muted}>{t('lastRun', { when: new Date(agentOpen.ts).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' }) })}</div> : null}
            <button onClick={() => setAgentOpen(null)} className="min-h-12 w-full rounded-2xl border" style={{ borderColor: 'var(--p-border)' }}>{t('close')}</button>
          </div>
        </div>
      )}

      {open && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/60" onClick={() => setOpen(null)}>
          <div role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}
            className="mx-auto max-h-[80dvh] w-full max-w-xl overflow-auto rounded-t-3xl border-t p-5 pb-[calc(20px+env(safe-area-inset-bottom))]"
            style={{ background: 'var(--p-surface)', borderColor: 'var(--p-border)' }}>
            <div className="mx-auto mb-4 h-1 w-10 rounded-full" style={{ background: 'var(--p-border)' }} />
            <div className="mb-1 flex items-center gap-2 font-mono text-[13px]" style={muted}>
              {open.id}{open.priority ? <Pill tone={open.priority === 'P0' ? 'bad' : open.priority === 'P1' ? 'warn' : undefined}>{open.priority}</Pill> : null}
            </div>
            <h2 className="mb-4 text-[20px] font-bold leading-snug">{open.title}</h2>
            <dl className="mb-5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 text-[15px]">
              {([['detailStage', open.stage ? (t.has(`stage_${open.stage}`) ? t(`stage_${open.stage}`) : open.stage) : null],
                ['detailOwner', open.needs_owner && open.needs_owner !== 'none' ? open.needs_owner : null],
                ['detailLane', open.lane], ['detailEta', open.eta], ['detailCreated', open.created ? String(open.created).slice(0, 10) : null],
                ['detailEvidence', open.evidence ? (open.evidence.green ? t('evidenceOk') : t('evidenceBad')) : t('detailNoEvidence')],
                ['detailNote', open.note]] as const).filter(([, v]) => v).map(([k, v]) => (
                <div key={k} className="contents"><dt style={muted}>{t(k)}</dt><dd className="whitespace-pre-wrap break-words">{v}</dd></div>
              ))}
            </dl>
            <div className="flex gap-2">
              <button onClick={() => { setText(t('askAbout', { id: open.id, title: String(open.title ?? '').slice(0, 80) })); setOpen(null); setTab('chat'); }}
                className="min-h-12 flex-1 rounded-2xl font-semibold" style={{ background: 'var(--p-accent)', color: '#0b0d12' }}>{t('askPatrick')}</button>
              <button onClick={() => setOpen(null)} className="min-h-12 rounded-2xl border px-5" style={{ borderColor: 'var(--p-border)' }}>{t('close')}</button>
            </div>
          </div>
        </div>
      )}

      <nav className="flex w-full shrink-0 border-t pb-[env(safe-area-inset-bottom)]"
        style={{ borderColor: 'var(--p-border)', background: 'var(--p-surface)' }}>
        {TABS.map((k) => (
          <button key={k} onClick={() => { setTab(k); scroller.current?.scrollTo(0, 0); }} aria-current={tab === k ? 'page' : undefined}
            className="flex min-h-[60px] flex-1 flex-col items-center justify-center gap-1 text-[11px]"
            style={{ color: tab === k ? 'var(--p-accent)' : 'var(--p-muted)' }}>
            {Icons[k]}
            {t(`tab_${k}`)}
          </button>
        ))}
      </nav>
    </div>
  );
}
