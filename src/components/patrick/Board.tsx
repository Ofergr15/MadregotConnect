'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { FLOORS, STAGES, agentStatus, causeOf, floorOf, nextRunText, type Floor, decisionKind, holderOf, type Board, type BoardAgent, type BoardItem, type Stage } from '@/lib/patrick/board';

// The live ops board on Patrick's home: only the critical questions that need Ofer
// (one-tap answers), six self-explaining 'today' numbers, team failures with what happens next, and the delivery pipeline with
// whoever is holding each item. Every count matches the list under it.

const STAGE_COLOR: Record<Stage, string> = {
  request: 'var(--p-muted)', queued: 'var(--p-muted)', working: 'var(--p-accent)',
  qa: 'var(--p-violet)', owner: 'var(--p-amber)', live: 'var(--p-green)',
};
const PER_STAGE = 3;
const muted = { color: 'var(--p-muted)' };

// "16.12 · 07:22" — no comma, so the date and time can't swap places inside RTL text.
const dayTime = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (o: Intl.DateTimeFormatOptions) => d.toLocaleString('en-GB', { ...o, timeZone: 'Asia/Jerusalem' });
  return `${p({ day: 'numeric' })}.${p({ month: 'numeric' })} · ${p({ hour: '2-digit', minute: '2-digit', hour12: false })}`;
};

export function Dot({ color, pulse }: { color: string; pulse?: boolean }) {
  return (
    <span aria-hidden className="relative inline-flex h-2 w-2 shrink-0">
      {pulse ? <span className="absolute inline-flex h-full w-full rounded-full opacity-60 motion-safe:animate-ping" style={{ background: color }} /> : null}
      <span className="relative inline-flex h-2 w-2 rounded-full" style={{ background: color }} />
    </span>
  );
}

function Section({ title, sub, tone, children }: { title: string; sub?: string; tone?: 'bad'; children: ReactNode }) {
  return (
    <section className="mb-3 rounded-2xl border p-4"
      style={{ background: 'var(--p-surface)', borderColor: tone === 'bad' ? 'color-mix(in srgb, var(--p-red) 45%, var(--p-border))' : 'var(--p-border)' }}>
      <header className="mb-2 flex flex-wrap items-baseline gap-x-2">
        <h2 className="text-[17px] font-semibold" style={tone === 'bad' ? { color: 'var(--p-red)' } : undefined}>{title}</h2>
        {sub ? <span className="text-[13px]" style={muted}>{sub}</span> : null}
      </header>
      {children}
    </section>
  );
}

function Row({ onClick, children }: { onClick?: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick}
      className="flex min-h-[48px] w-full items-center gap-3 border-t py-2.5 text-start first:border-t-0 active:opacity-60" style={{ borderColor: 'var(--p-border)' }}>
      <span className="min-w-0 flex-1">{children}</span>
      <span aria-hidden className="text-[18px] leading-none" style={muted}>‹</span>
    </button>
  );
}

export type OwnerQuestion = { id: string; kind: string; question: string; recommended: string | null; options: string[]; items?: string[] };
export type Today = { bugs?: number; bugIds?: string[]; prsOpen?: number | null; prsMergedToday?: number | null; prsOpenedToday?: number };
export type TileKey = 'tasks' | 'done' | 'working' | 'bugs' | 'prs' | 'agents';

export function LiveBoard({ board, team, questions, today, onItem, onAgent, onStage, onAnswer, onTile, onMoreQuestions }: {
  board: Board; team: BoardAgent[]; questions: OwnerQuestion[]; today: Today;
  onItem: (i: BoardItem) => void; onAgent: (a: BoardAgent) => void; onStage: (s: Stage) => void;
  onAnswer: (q: OwnerQuestion, option: string) => void; onTile: (k: TileKey) => void; onMoreQuestions: () => void;
}) {
  const t = useTranslations('patrick');
  const failed = team.filter((a) => agentStatus(a) === 'failed');
  const working = team.filter((a) => agentStatus(a) === 'working').length;
  const prs = today.prsOpen == null && today.prsMergedToday == null ? null : today;
  const tiles: { k: TileKey; n: number | string; color: string; hint: string }[] = [
    { k: 'tasks', n: board.counts.working + board.counts.qa + board.liveToday, color: 'var(--p-text)', hint: t('tileHint_tasks') },
    { k: 'done', n: board.liveToday, color: 'var(--p-green)', hint: t('tileHint_done') },
    { k: 'working', n: board.counts.working, color: 'var(--p-accent)', hint: t('tileHint_working') },
    { k: 'bugs', n: today.bugs ?? 0, color: 'var(--p-red)', hint: t('tileHint_bugs') },
    { k: 'prs', n: prs ? prs.prsOpen ?? '–' : '–', color: 'var(--p-violet)', hint: prs ? t('tileHint_prs', { merged: prs.prsMergedToday ?? 0 }) : t('tileHint_prsNone') },
    { k: 'agents', n: working, color: 'var(--p-green)', hint: t('tileHint_agents', { failed: failed.length }) },
  ];

  return (
    <>
      {questions.length ? (
        <Section title={t('needYouTitle', { count: questions.length })} sub={t('needYouSub')}>
          {questions.slice(0, 3).map((q) => (
            <div key={q.id} className="border-t py-3 first:border-t-0 first:pt-1" style={{ borderColor: 'var(--p-border)' }}>
              <div className="text-[12px]" style={{ color: 'var(--p-amber)' }}>{t.has(`critical_${q.kind}`) ? t(`critical_${q.kind}`) : t('critical_owner')}</div>
              <p className="mt-0.5 text-[15px] leading-snug">{q.question}</p>
              <p className="mt-1 text-[13px]" style={muted}>
                {q.recommended ? <>{t('recommended')} <span style={{ color: 'var(--p-text)' }}>{q.recommended}</span></> : t('noRecommendation')}
              </p>
              <div className="mt-2.5 flex gap-2">
                {q.options.map((o) => {
                  const rec = o === q.recommended;
                  return (
                    <button key={o} type="button" onClick={() => onAnswer(q, o)}
                      className="min-h-11 flex-1 rounded-xl border px-3 text-[15px] font-semibold active:opacity-60"
                      style={rec ? { background: 'var(--p-accent)', borderColor: 'var(--p-accent)', color: '#0b0d12' } : { background: 'var(--p-surface2)', borderColor: 'var(--p-border)' }}>
                      {o}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          {questions.length > 3 ? (
            <button type="button" onClick={onMoreQuestions} className="min-h-11 text-[14px]" style={{ color: 'var(--p-accent)' }}>
              {t('moreN', { count: questions.length - 3 })} ‹
            </button>
          ) : null}
        </Section>
      ) : (
        <Section title={t('needYouNone')} sub={t('needYouNoneSub')}><span /></Section>
      )}

      <h2 className="mb-2 mt-4 text-[13px] font-semibold" style={muted}>{t('todayTitle')}</h2>
      <div className="mb-3 grid grid-cols-3 gap-2">
        {tiles.map((x) => (
          <button key={x.k} type="button" onClick={() => onTile(x.k)} disabled={x.k === 'prs'}
            className="min-h-[88px] rounded-2xl border px-2.5 py-3 text-start active:opacity-60 disabled:active:opacity-100" style={{ borderColor: 'var(--p-border)', background: 'var(--p-surface)' }}>
            <b className="block text-[26px] leading-none tabular-nums" style={{ color: x.n ? x.color : 'var(--p-muted)' }}>{x.n}</b>
            <span className="mt-1.5 block text-[13px] leading-tight">{t(`tile_${x.k}`)}</span>
            <span className="mt-1 block text-[12px] leading-tight" style={muted}>{x.hint}</span>
          </button>
        ))}
      </div>

      {failed.length ? (
        <Section title={t('failuresTitle', { count: failed.length })} sub={t('nextStepDefault')} tone="bad">
          {failed.map((a) => (
            <Row key={a.agent} onClick={() => onAgent(a)}>
              <span className="flex items-baseline justify-between gap-2">
                <b className="text-[15px] font-semibold">{a.agent}</b>
                {a.ts ? <span className="shrink-0 text-[12px]" style={muted}>{t('stuckSince', { when: dayTime(a.ts) })}</span> : null}
              </span>
              <span className="mt-1 block text-[14px] leading-snug">{a.last || (a.stale ? t('noReport') : a.what)}</span>
              {a.action ? <span className="mt-1 block text-[13px]" style={muted}>{t('nextStep')} <span style={{ color: 'var(--p-text)' }}>{a.action}</span></span> : null}
            </Row>
          ))}
        </Section>
      ) : null}

      <Section title={t('pipeTitle')} sub={t('pipeSub')}>
        <ol className="relative mt-2 ps-6">
          <span aria-hidden className="absolute bottom-3 top-3 w-0.5 rounded-full" style={{ insetInlineStart: 7, background: 'var(--p-border)' }} />
          {STAGES.map((s) => {
            const xs = board.columns[s];
            const shown = s === 'live' ? xs.slice(0, 1) : xs.slice(0, s === 'working' ? 99 : s === 'request' || s === 'queued' ? 2 : PER_STAGE);
            const rest = xs.length - shown.length;
            return (
              <li key={s} className="relative mb-4 last:mb-0">
                <span aria-hidden className="absolute top-1 h-3 w-3 rounded-full border-2" style={{ insetInlineStart: -22, borderColor: STAGE_COLOR[s], background: 'var(--p-bg)' }} />
                <h3 className="flex items-baseline gap-2 text-[15px] font-semibold">
                  {t(`stage2_${s}`)}
                  <span className="text-[13px] font-normal tabular-nums" style={muted}>{s === 'live' ? t('liveCount', { today: board.liveToday }) : xs.length}</span>
                </h3>
                <div className="mb-2 text-[12px]" style={muted}>{t(`stageHint_${s}`)}</div>
                {s === 'live' && shown.length ? <div className="mb-1 text-[12px]" style={muted}>{t('lastShipped')}</div> : null}
                {shown.map((i) => {
                  const who = holderOf(i);
                  const blocked = i.stage === 'blocked';
                  return (
                    <button key={i.id} type="button" onClick={() => onItem(i)}
                      className="mb-2 block min-h-[48px] w-full rounded-xl border p-3 text-start transition-colors active:opacity-60"
                      style={{ borderColor: 'var(--p-border)', background: 'var(--p-surface2)' }}>
                      <span className="flex items-center justify-between gap-2 text-[12px]" style={muted}>
                        <span className="font-mono">{i.id}</span>
                        {blocked ? <span style={{ color: 'var(--p-red)' }}>{t('blocked')}</span> : s === 'owner' ? <span style={{ color: 'var(--p-amber)' }}>{t(`kind_${decisionKind(i.needs_owner)}`)}</span> : null}
                      </span>
                      <span dir="auto" className="mt-0.5 block text-right text-[15px] leading-snug">{i.title}</span>
                      {who && (s === 'working' || s === 'qa') ? (
                        <span className="mt-2 flex items-center gap-2 text-[13px]">
                          <Dot color={STAGE_COLOR[s]} />
                          <b className="font-semibold">{who}</b>
                          <span style={muted}>{s === 'qa' ? t('whoChecks') : t('whoWorks')}{i.started ? ` · ${t('since', { when: dayTime(i.started) })}` : ''}</span>
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                {rest > 0 ? (
                  <button type="button" onClick={() => onStage(s)} className="min-h-11 text-[14px]" style={{ color: 'var(--p-accent)' }}>
                    {t('moreN', { count: rest })} ‹
                  </button>
                ) : null}
                {!xs.length ? <div className="text-[13px]" style={muted}>{t('stageEmpty')}</div> : null}
              </li>
            );
          })}
        </ol>
      </Section>
    </>
  );
}

// The team floor: one clock (`now`), every count equal to the list under it.
const hm = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jerusalem' }) : '');
const mins = (iso: string | null | undefined, now: number) => (iso ? Math.max(0, Math.round((now - Date.parse(iso)) / 60e3)) : null);

function Chevron() {
  return <span aria-hidden className="shrink-0 text-[18px] leading-none" style={muted}>‹</span>;
}

function Lane({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section className="mb-5">
      <h2 className="mb-2 flex items-baseline gap-2 text-[13px] font-semibold" style={muted}>{title}<span className="tabular-nums">{count}</span></h2>
      {children}
    </section>
  );
}

export function TeamFloor({ team, now, onAgent }: { team: BoardAgent[]; now: number; onAgent: (a: BoardAgent) => void }) {
  const t = useTranslations('patrick');
  const lanes = Object.fromEntries(FLOORS.map((f) => [f, team.filter((a) => floorOf(a) === f)])) as Record<Floor, BoardAgent[]>;
  // A job that was cut off but already has its next run is retrying (amber), not broken (red).
  const retrying = (a: BoardAgent) => causeOf(a) === 'cut_off' && !!nextRunText(a, now);
  const broken = lanes.problem.filter((a) => !retrying(a)).length;
  const tape = [
    { k: 'live', n: lanes.live.length, color: 'var(--p-green)' },
    { k: 'problem', n: lanes.problem.length, color: broken ? 'var(--p-red)' : 'var(--p-amber)' },
    { k: 'scheduled', n: lanes.scheduled.length, color: 'var(--p-text)' },
  ] as const;
  const timing = (a: BoardAgent) => {
    const m = mins(a.since || a.ts, now);
    if (m == null) return '';
    const dur = m < 1 ? t('floorJustNow') : m < 90 ? t('floorDurMin', { n: m }) : t('floorDurHour', { h: Math.floor(m / 60), m: m % 60 });
    return t('floorSince', { when: hm(a.since || a.ts), dur });
  };

  return (
    <>
      <div className="mb-5 grid grid-cols-3 gap-2">
        {tape.map((x) => (
          <div key={x.k} className="rounded-2xl border px-3 py-2.5" style={{ background: 'var(--p-surface)', borderColor: 'var(--p-border)' }}>
            <b className="block text-[24px] leading-none tabular-nums" style={{ color: x.n ? x.color : 'var(--p-muted)' }}>{x.n}</b>
            <span className="mt-1 block text-[12px] leading-tight" style={muted}>{t(`floorTape_${x.k}`)}</span>
          </div>
        ))}
      </div>

      <Lane title={t('floor_live')} count={lanes.live.length}>
        {lanes.live.length ? lanes.live.map((a) => (
          <button key={a.agent} type="button" onClick={() => onAgent(a)}
            className="mb-2 block w-full rounded-2xl border p-3.5 text-start active:opacity-60"
            style={{ background: 'var(--p-surface)', borderColor: 'color-mix(in srgb, var(--p-green) 40%, var(--p-border))' }}>
            <span className="flex items-center gap-2">
              <Dot color="var(--p-green)" pulse />
              <b className="min-w-0 flex-1 truncate text-[16px] font-semibold">{a.agent}</b>
              {a.role ? <span className="shrink-0 text-[12px]" style={muted}>{a.role}</span> : null}
              <Chevron />
            </span>
            <span className="mt-2.5 block rounded-xl px-3 py-2.5" style={{ background: 'var(--p-surface2)' }}>
              {a.item ? <span className="block text-[12px] tabular-nums" style={muted}>{a.item.id}</span> : null}
              <span dir="auto" className="block text-[15px] leading-snug">{a.item?.title || a.last || a.what}</span>
            </span>
            <span className="mt-2 flex items-center justify-between gap-2 text-[12px]" style={muted}>
              <span style={{ color: 'var(--p-accent)' }}>{a.item?.stage && t.has(`stage_${a.item.stage}`) ? t(`stage_${a.item.stage}`) : t('agentState_running')}</span>
              <span className="tabular-nums">{timing(a)}</span>
            </span>
          </button>
        )) : <p className="text-[14px]" style={muted}>{t('floorNoneLive')}</p>}
      </Lane>

      {lanes.problem.length ? (
        <Lane title={t('floor_problem')} count={lanes.problem.length}>
          {lanes.problem.map((a) => {
            const amber = retrying(a);
            const c = amber ? 'var(--p-amber)' : 'var(--p-red)';
            return (
              <button key={a.agent} type="button" onClick={() => onAgent(a)}
                className="mb-2 block w-full rounded-2xl border p-3.5 text-start active:opacity-60"
                style={{ background: 'var(--p-surface)', borderColor: `color-mix(in srgb, ${c} 45%, var(--p-border))` }}>
                <span className="flex items-center gap-2">
                  <Dot color={c} />
                  <b className="min-w-0 flex-1 truncate text-[16px] font-semibold">{a.agent}</b>
                  {a.ts ? <span className="shrink-0 text-[12px] tabular-nums" style={muted}>{amber ? t('since', { when: hm(a.ts) }) : t('stuckSince', { when: hm(a.ts) })}</span> : null}
                  <Chevron />
                </span>
                <span className="mt-1.5 block text-[15px] leading-snug">{t(`cause_${causeOf(a)}`)}</span>
                {a.last ? <span dir="auto" className="mt-1 block text-[13px] leading-snug" style={muted}>{a.last}</span> : null}
                <span className="mt-2 block text-[13px]" style={muted}>{t('floorFix')} <span style={{ color: 'var(--p-text)' }}>{a.action || t('nextStepDefault')}</span></span>
              </button>
            );
          })}
        </Lane>
      ) : null}

      {(['scheduled', 'ready', 'notset'] as const).map((f) => lanes[f].length ? (
        <Lane key={f} title={t(`floor_${f}`)} count={lanes[f].length}>
          <div className="rounded-2xl border px-3.5" style={{ background: 'var(--p-surface)', borderColor: 'var(--p-border)' }}>
            {lanes[f].map((a) => {
              const next = f === 'scheduled' ? nextRunText(a, now) : null;
              return (
                <button key={a.agent} type="button" onClick={() => onAgent(a)}
                  className="flex min-h-[52px] w-full items-center gap-3 border-t py-2.5 text-start first:border-t-0 active:opacity-60" style={{ borderColor: 'var(--p-border)' }}>
                  <Dot color={f === 'scheduled' ? 'var(--p-accent)' : 'var(--p-muted)'} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px]" style={f === 'notset' ? muted : undefined}>{a.agent}</span>
                    <span dir="auto" className="mt-0.5 block truncate text-[13px]" style={muted}>{(f === 'scheduled' && a.last) || a.what}</span>
                  </span>
                  {next ? <span className="shrink-0 text-[12px] tabular-nums" style={muted}>{t('floorNext', { when: next })}</span> : null}
                  <Chevron />
                </button>
              );
            })}
          </div>
        </Lane>
      ) : null)}
    </>
  );
}

/** What the agent did today, from its own report rows. */
export function AgentToday({ a }: { a: BoardAgent }) {
  const t = useTranslations('patrick');
  const rows = a.today ?? [];
  if (!rows.length) return <p className="text-[14px]" style={muted}>{t('floorTodayEmpty')}</p>;
  const tone: Record<string, string> = { failed: 'var(--p-red)', done: 'var(--p-green)', 'bug-found': 'var(--p-amber)', 'pr-opened': 'var(--p-violet)' };
  return (
    <ol className="relative ps-5">
      <span aria-hidden className="absolute bottom-2 top-2 w-0.5 rounded-full" style={{ insetInlineStart: 3, background: 'var(--p-border)' }} />
      {[...rows].reverse().map((r, k) => (
        <li key={k} className="relative mb-3 last:mb-0">
          <span aria-hidden className="absolute top-1.5 h-2 w-2 rounded-full" style={{ insetInlineStart: -20, background: tone[r.kind] ?? 'var(--p-accent)' }} />
          <span className="flex gap-2 text-[12px] tabular-nums" style={muted}>
            <span>{hm(r.ts)}</span><span>{t.has(`feedKind_${r.kind}`) ? t(`feedKind_${r.kind}`) : r.kind}</span>{r.item ? <span>{r.item}</span> : null}
          </span>
          {r.text ? <span dir="auto" className="block text-[15px] leading-snug">{r.text}</span> : null}
        </li>
      ))}
    </ol>
  );
}
