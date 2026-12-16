'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { FLOW_MATCH, ago, floorOf, type BoardAgent, type Floor } from '@/lib/patrick/board';
import { Dot } from '@/components/patrick/Board';

// The brain and team: how Patrick works, as one vertical flow — where tasks come from (sources),
// who leads (Patrick), who works on them (the agents, tagged by the computer they run on),
// where the record lives (design/), and where the work goes out. Every agent tile reads its
// state from the worker's team snapshot; a station with no row is shown idle, never invented.
// Lines run between stations; a working agent's lines carry moving dots, a failed one's are red.

const W = 340; // design width; everything scales with the container
const H = 700;
const pad = 10;

type Box = { x: number; y: number; w: number; h: number };
const row = (n: number, w: number, gap: number, y: number, h: number): Box[] => {
  const total = n * w + (n - 1) * gap;
  const start = (W - total) / 2;
  // RTL: the first station sits on the right.
  return Array.from({ length: n }, (_, i) => ({ x: start + total - (i + 1) * w - i * gap, y, w, h }));
};

const SOURCES = row(5, 60, 5, 30, 58);
const PATRICK: Box = { x: 90, y: 140, w: 160, h: 56 };
const AGENT_BOX: Box = { x: 6, y: 248, w: W - 12, h: 196 };
const AGENTS = [...row(4, 76, 4, 262, 74), ...row(4, 76, 4, 344, 74)];
const BRAIN: Box = { x: 90, y: 496, w: 160, h: 56 };
const EXITS = row(3, 100, 10, 620, 60);

const cx = (b: Box) => b.x + b.w / 2;
const curve = (x1: number, y1: number, x2: number, y2: number) => {
  const m = (y1 + y2) / 2;
  return `M${x1},${y1} C${x1},${m} ${x2},${m} ${x2},${y2}`;
};

type Ic = 'chat' | 'check' | 'bug' | 'pr' | 'list' | 'pulse' | 'phone' | 'shield' | 'code' | 'eye' | 'search' | 'clock' | 'disk' | 'refresh' | 'brain' | 'cloud' | 'plane' | 'apple';
const PATHS: Record<Ic, string> = {
  chat: 'M4 5h16v11H9l-5 4z',
  check: 'M5 12l4 4 10-10',
  bug: 'M8 9h8v7a4 4 0 0 1-8 0zM12 9V6M5 12h3M16 12h3M6 18l2-2M18 18l-2-2M9 5l1.5 1.5M15 5l-1.5 1.5',
  pr: 'M7 4v16M17 10v10M7 8a2 2 0 1 0 0-.01M17 6c0 3-4 2-6 2',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  pulse: 'M3 12h4l3-7 4 14 3-7h4',
  phone: 'M8 3h8v18H8zM11 18h2',
  shield: 'M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6zM9 12l2 2 4-4',
  code: 'M9 8l-4 4 4 4M15 8l4 4-4 4',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  disk: 'M4 6h16v12H4zM8 14h.01M12 14h4',
  refresh: 'M20 11a8 8 0 0 0-14-5l-2 2M4 13a8 8 0 0 0 14 5l2-2M4 4v4h4M20 20v-4h-4',
  brain: 'M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a3 3 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1',
  cloud: 'M7 18h10a4 4 0 0 0 0-8 6 6 0 0 0-11 1 3.5 3.5 0 0 0 1 7z',
  plane: 'M3 13l18-8-8 18-2-8z',
  apple: 'M12 7c1-3 3-3 4-3 0 2-1 3-4 3zM8 8c2 0 3 1 4 1s2-1 4-1c2 0 3 2 3 2-2 1-2 5 1 6-1 3-3 5-4 5s-2-1-4-1-3 1-4 1c-2 0-5-5-5-9 0-3 2-4 5-4z',
};
function Icon({ i, color }: { i: Ic; color: string }) {
  return (
    <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[i]} />
    </svg>
  );
}

type Station = { key: string; icon: Ic; match?: RegExp; machine?: 'mac' | 'mc2' };
const SOURCE_KEYS: Station[] = [
  { key: 'ofer', icon: 'chat' }, { key: 'dailyQa', icon: 'check' }, { key: 'sentry', icon: 'bug' },
  { key: 'github', icon: 'pr' }, { key: 'queue', icon: 'list' },
];
const AGENT_KEYS: Station[] = [
  { key: 'polish', icon: 'phone', match: FLOW_MATCH.polish, machine: 'mac' },
  { key: 'qaGate', icon: 'shield', match: FLOW_MATCH.qaGate, machine: 'mac' },
  { key: 'coder', icon: 'code', match: FLOW_MATCH.coder, machine: 'mc2' },
  { key: 'watchdog', icon: 'eye', match: FLOW_MATCH.watchdog, machine: 'mac' },
  { key: 'bugHunter', icon: 'search', match: FLOW_MATCH.bugHunter, machine: 'mac' },
  { key: 'dailyQaAgent', icon: 'clock', match: FLOW_MATCH.dailyQaAgent, machine: 'mac' },
  { key: 'disk', icon: 'disk', match: FLOW_MATCH.disk, machine: 'mac' },
  { key: 'boardRefresh', icon: 'refresh', match: FLOW_MATCH.boardRefresh, machine: 'mac' },
];
const EXIT_KEYS: Station[] = [{ key: 'vercel', icon: 'cloud' }, { key: 'testflight', icon: 'plane' }, { key: 'apple', icon: 'apple' }];
const TINT = ['#5cc8d6', 'var(--p-green)', '#e07ad8', 'var(--p-amber)', 'var(--p-accent)', 'var(--p-violet)', '#f29b5c', '#7fd17f'];

// Of several rows for one station (the second computer reports from two places), the one that says most.
const RANK: Record<Floor, number> = { live: 0, problem: 1, scheduled: 2, ready: 3, notset: 4 };
function pick(team: BoardAgent[], re?: RegExp): BoardAgent | null {
  if (!re) return null;
  const xs = team.filter((a) => re.test(a.agent)).sort((a, b) => RANK[floorOf(a)] - RANK[floorOf(b)]);
  return xs[0] ?? null;
}

const pct = (b: Box) => ({ left: `${(b.x / W) * 100}%`, top: `${(b.y / H) * 100}%`, width: `${(b.w / W) * 100}%`, height: `${(b.h / H) * 100}%` });
const muted = { color: 'var(--p-muted)' };

function Tile({ b, onClick, border, glow, children, label }: { b: Box; onClick: () => void; border: string; glow?: boolean; children: ReactNode; label: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label}
      className="absolute flex flex-col items-center justify-center gap-1 rounded-2xl border px-1 text-center active:opacity-60"
      style={{ ...pct(b), background: 'var(--p-surface)', borderColor: border, borderWidth: glow ? 2 : 1, boxShadow: glow ? `0 0 16px -4px ${border}` : undefined }}>
      {children}
    </button>
  );
}

export function TeamFlow({ team, onAgent }: { team: BoardAgent[]; onAgent: (a: BoardAgent) => void }) {
  const t = useTranslations('patrick');
  const patrick = pick(team, FLOW_MATCH.patrick);
  const agents = AGENT_KEYS.map((s, i) => {
    const a = pick(team, s.match);
    const f: Floor = a ? floorOf(a) : 'notset';
    const color = f === 'live' ? 'var(--p-green)' : f === 'problem' ? 'var(--p-red)' : f === 'notset' ? 'var(--p-border)' : TINT[i];
    return { s, a, f, color };
  });
  const lineColor = (f: Floor) => (f === 'live' ? 'var(--p-green)' : f === 'problem' ? 'var(--p-red)' : 'var(--p-muted)');
  const station = (s: Station, group: string) => onAgent({ agent: t(`flow_${s.key}`), role: t(`flowGroup_${group}`), what: t(`flowWhat_${s.key}`) });
  const open = (x: (typeof agents)[number]) => onAgent(x.a
    ? { ...x.a, agent: t(`flow_${x.s.key}`), role: t(`flowMachine_${x.s.machine}`), what: t(`flowWhat_${x.s.key}`) }
    : { agent: t(`flow_${x.s.key}`), role: t(`flowMachine_${x.s.machine}`), state: 'stopped', what: t(`flowWhat_${x.s.key}`), last: t('flowNoRow') });

  type L = { d: string; color: string; live: boolean; faint: boolean };
  const lines: L[] = [];
  for (const b of SOURCES) lines.push({ d: curve(cx(b), b.y + b.h, cx(PATRICK), PATRICK.y), color: 'var(--p-violet)', live: true, faint: false });
  agents.forEach((x, i) => {
    const b = AGENTS[i];
    const live = x.f === 'live';
    const faint = x.f === 'notset' || x.f === 'ready' || x.f === 'scheduled';
    // Top row: Patrick hands the work in. Bottom row: the result goes to the brain. Lines meet each tile at its edge.
    if (i < 4) lines.push({ d: curve(cx(PATRICK), PATRICK.y + PATRICK.h, cx(b), b.y), color: lineColor(x.f), live, faint });
    else lines.push({ d: curve(cx(b), b.y + b.h, cx(BRAIN), BRAIN.y), color: lineColor(x.f), live, faint });
  });
  for (const b of EXITS) lines.push({ d: curve(cx(BRAIN), BRAIN.y + BRAIN.h, cx(b), b.y), color: 'var(--p-violet)', live: false, faint: true });

  const patrickLive = !!patrick && floorOf(patrick) === 'live';
  const label = (txt: string, y: number) => (
    <div className="absolute inset-x-0 flex justify-center" style={{ top: `${(y / H) * 100}%` }}>
      <span className="rounded-full px-2 text-[12px] font-semibold" style={{ background: 'var(--p-surface)', ...muted }}>{txt}</span>
    </div>
  );

  return (
    <div className="relative w-full overflow-hidden rounded-3xl border" style={{ aspectRatio: `${W} / ${H}`, background: 'var(--p-surface)', borderColor: 'var(--p-border)' }}>
      <style>{`.pflow-dot{display:inline}@media (prefers-reduced-motion: reduce){.pflow-dot{display:none}}`}</style>
      <svg aria-hidden className="absolute inset-0 h-full w-full" viewBox={`0 0 ${W} ${H}`} fill="none">
        <rect x={AGENT_BOX.x} y={AGENT_BOX.y} width={AGENT_BOX.w} height={AGENT_BOX.h} rx="18" stroke="var(--p-border)" strokeDasharray="5 5" />
        {lines.map((l, k) => (
          <g key={k}>
            <path d={l.d} stroke={l.color} strokeWidth={l.live ? 1.6 : 1.2} opacity={l.faint ? 0.4 : 0.9} />
            {l.live ? [0, 1].map((n) => (
              <circle key={n} className="pflow-dot" r="2.6" fill={l.color}>
                <animateMotion dur={`${2.4 + (k % 3) * 0.4}s`} begin={`${n * 1.2 + (k % 4) * 0.3}s`} repeatCount="indefinite" path={l.d} />
              </circle>
            )) : null}
          </g>
        ))}
      </svg>

      {label(t('flowSources'), pad)}
      {SOURCE_KEYS.map((s, i) => (
        <Tile key={s.key} b={SOURCES[i]} border="var(--p-border)" onClick={() => station(s, 'sources')} label={t(`flow_${s.key}`)}>
          <Icon i={s.icon} color="var(--p-muted)" />
          <span className="text-[11px] leading-tight">{t(`flow_${s.key}`)}</span>
        </Tile>
      ))}

      <button type="button" onClick={() => (patrick ? onAgent({ ...patrick, what: t('flowWhat_patrick') }) : station({ key: 'patrick', icon: 'pulse' }, 'lead'))}
        aria-label={t('flow_patrick')}
        className="absolute flex items-center justify-between gap-2 rounded-2xl border-2 px-3 active:opacity-60"
        style={{ ...pct(PATRICK), background: 'var(--p-surface2)', borderColor: 'var(--p-violet)', boxShadow: '0 0 18px -6px var(--p-violet)' }}>
        <span className="min-w-0 text-start">
          <b className="block text-[16px] font-semibold">{t('flow_patrick')}</b>
          <span className="block text-[12px]" style={muted}>{t('flowPatrickRole')}</span>
        </span>
        <span className={patrickLive ? 'motion-safe:animate-pulse' : undefined}><Icon i="pulse" color="var(--p-violet)" /></span>
      </button>

      {agents.map((x, i) => (
        <Tile key={x.s.key} b={AGENTS[i]} border={x.color} glow={x.f === 'live'} onClick={() => open(x)}
          label={`${t(`flow_${x.s.key}`)} · ${t(`flowState_${x.f}`)}`}>
          <Icon i={x.s.icon} color={x.f === 'notset' ? 'var(--p-muted)' : x.f === 'problem' ? 'var(--p-red)' : TINT[i]} />
          <span className="text-[12px] font-medium leading-tight" style={x.f === 'notset' ? muted : undefined}>{t(`flow_${x.s.key}`)}</span>
          <span className="text-[10px] leading-none" style={{ color: x.f === 'live' ? 'var(--p-green)' : x.f === 'problem' ? 'var(--p-red)' : 'var(--p-muted)' }}>
            {t(`flowMachine_${x.s.machine}`)}{x.f === 'live' || x.f === 'problem' ? ` · ${t(`flowState_${x.f}`)}` : ''}
          </span>
          {x.f === 'live' && x.a?.item?.id ? <span className="font-mono text-[10px] leading-none" style={{ color: 'var(--p-green)' }}>{x.a.item.id}</span> : null}
        </Tile>
      ))}
      <div className="absolute inset-x-0 flex justify-center" style={{ top: `${((AGENT_BOX.y + AGENT_BOX.h - 9) / H) * 100}%` }}>
        <span className="rounded-full px-3 py-0.5 text-[12px] font-semibold" style={{ background: 'var(--p-surface)', color: 'var(--p-violet)' }}>{t('flowAgents')}</span>
      </div>

      <button type="button" onClick={() => station({ key: 'brain', icon: 'brain' }, 'brain')} aria-label={t('flow_brain')}
        className="absolute flex items-center justify-between gap-2 rounded-2xl border px-3 active:opacity-60"
        style={{ ...pct(BRAIN), background: 'var(--p-surface2)', borderColor: 'var(--p-border)' }}>
        <span className="min-w-0 text-start">
          <b className="block text-[16px] font-semibold">{t('flow_brain')}</b>
          <span className="block text-[12px]" style={muted}>{t('flowBrainSub')}</span>
        </span>
        <Icon i="brain" color="var(--p-violet)" />
      </button>

      {label(t('flowExits'), 598)}
      {EXIT_KEYS.map((s, i) => (
        <Tile key={s.key} b={EXITS[i]} border="var(--p-border)" onClick={() => station(s, 'exits')} label={t(`flow_${s.key}`)}>
          <Icon i={s.icon} color="var(--p-muted)" />
          <span className="text-[12px] leading-tight">{t(`flow_${s.key}`)}</span>
        </Tile>
      ))}
    </div>
  );
}

/** The computer a team row runs on: the station it matches, else the row's own role. */
function machineOf(a: BoardAgent): 'mac' | 'mc2' | null {
  const st = AGENT_KEYS.find((k) => k.match?.test(a.agent));
  if (st?.machine) return st.machine;
  return FLOW_MATCH.coder.test(a.agent) || /second computer|mc2/i.test(a.role ?? '') ? 'mc2' : null;
}

/** "רץ עכשיו": one row per team row that is live this minute (the worker's snapshot of
 *  sessions, scheduled tasks and the mc2 heartbeat, with item/since from reports.jsonl). */
export function RunningNow({ team, next, clock, onAgent }: { team: BoardAgent[]; next?: { id: string; title?: string | null } | null; clock: number; onAgent: (a: BoardAgent) => void }) {
  const t = useTranslations('patrick');
  const rows = team.filter((a) => floorOf(a) === 'live');
  return (
    <section aria-labelledby="running-now" className="mb-4 rounded-3xl border p-4" style={{ background: 'var(--p-surface)', borderColor: 'var(--p-border)' }}>
      <h2 id="running-now" className="mb-1 flex items-center gap-2 text-[17px] font-semibold">
        <Dot color={rows.length ? 'var(--p-green)' : 'var(--p-muted)'} pulse={rows.length > 0} />{t('runningNow')}
      </h2>
      {rows.length ? rows.map((a, k) => {
        const m = machineOf(a);
        const since = ago(a.since ?? a.ts, clock);
        const stage = a.item?.stage;
        return (
          <button key={`${a.agent}-${k}`} type="button" onClick={() => onAgent(a)}
            className="flex min-h-11 w-full items-start gap-3 border-t py-2.5 text-start first-of-type:border-t-0 active:opacity-60" style={{ borderColor: 'var(--p-border)' }}>
            <span className="mt-1.5"><Dot color="var(--p-green)" pulse /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold">{a.agent}{m && !a.agent.includes(t(`flowMachine_${m}`)) ? <span className="font-normal" style={muted}> · {t(`flowMachine_${m}`)}</span> : null}</span>
              <span dir="auto" className="block text-right text-[14px] leading-snug">
                {a.item?.id ? <><span className="font-mono text-[12px]" style={muted}>{a.item.id} </span>{a.item.title ?? ''}</> : (a.what || a.last || t('runningNoItem'))}
              </span>
              <span className="mt-0.5 block text-[12px]" style={muted}>
                {stage ? `${t.has(`stage_${stage}`) ? t(`stage_${stage}`) : stage} · ` : ''}{since ? t(`ago_${since.unit}`, { n: since.n }) : ''}
              </span>
            </span>
            <span aria-hidden className="mt-0.5 shrink-0 text-[18px] leading-none" style={muted}>‹</span>
          </button>
        );
      }) : (
        <p className="text-[14px] leading-snug" style={muted}>
          {t('runningNone')}{next ? ` · ${t('runningNext', { id: next.id, title: String(next.title ?? '').slice(0, 60) })}` : ''}
        </p>
      )}
    </section>
  );
}
