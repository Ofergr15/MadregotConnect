'use client';

import type { ReactNode } from 'react';
import { barTotal, type Bar } from '@/lib/patrick/layout';

// Patrick's visual language, after the owner's hedge-fund console: dark surfaces,
// 16px cards on a hairline border, big tinted numbers, one accent. Tokens live as CSS
// variables on the page root (PATRICK_THEME) so every card reads the same palette.
export const PATRICK_THEME = {
  '--p-bg': '#0b0d12',
  '--p-surface': '#13161e',
  '--p-surface2': '#1a1e28',
  '--p-border': '#262b38',
  '--p-text': '#e9ebf1',
  '--p-muted': '#8a92a4',
  '--p-accent': '#6b9bff',
  '--p-green': '#33c48a',
  '--p-red': '#f0605a',
  '--p-amber': '#e3b341',
  '--p-violet': '#a084ff',
} as const;

export type Tone = 'ok' | 'bad' | 'warn' | 'accent' | 'violet';
const toneVar = (t?: Tone) =>
  t === 'ok' ? 'var(--p-green)' : t === 'bad' ? 'var(--p-red)' : t === 'warn' ? 'var(--p-amber)' : t === 'violet' ? 'var(--p-violet)' : t === 'accent' ? 'var(--p-accent)' : 'var(--p-text)';

export type Item = { id: string; title?: string; priority?: string; stage?: string; needs_owner?: string; note?: string; milestone?: string | null; done?: boolean; lane?: string | null; eta?: string | null; created?: string | null; link?: string | null; owner_session?: string | null; started?: string | null; done_at?: string | null; evidence?: { green?: boolean } | null };
export type Labels = { evidenceOk: string; evidenceBad: string; empty: string; done: string; inProgress: string; left: string; trendUnit?: string };

export function Pill({ children, tone }: { children: ReactNode; tone?: Tone }) {
  return (
    <span className="whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[12px]"
      style={{ borderColor: 'var(--p-border)', color: tone ? toneVar(tone) : 'var(--p-muted)', background: 'var(--p-surface2)' }}>
      {children}
    </span>
  );
}

export function Card({ title, icon, action, children, glow }: { title?: string; icon?: ReactNode; action?: ReactNode; children: ReactNode; glow?: boolean }) {
  return (
    <section className="mb-3 rounded-2xl border p-4"
      style={{ borderColor: 'var(--p-border)', background: glow ? 'linear-gradient(160deg, #1a2040 0%, var(--p-surface) 55%)' : 'var(--p-surface)' }}>
      {title ? (
        <header className="mb-3 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold" style={{ color: 'var(--p-text)' }}>
            {icon ? <span style={{ color: 'var(--p-accent)' }}>{icon}</span> : null}{title}
          </h2>
          {action}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function StatTile({ value, label, tone, onClick }: { value: ReactNode; label: string; tone?: Tone; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} className="rounded-2xl border px-2 py-3.5 text-center active:opacity-60" style={{ borderColor: 'var(--p-border)', background: 'var(--p-surface)' }}>
      <div className="text-[30px] font-bold leading-none tabular-nums" style={{ color: toneVar(tone) }}>{value}</div>
      <div className="mt-2 text-[13px]" style={{ color: 'var(--p-muted)' }}>{label}</div>
    </button>
  );
}

/** A progress ring — the same mark as the app icon. */
export function Ring({ value, target, size = 96, tone = 'accent' }: { value: number; target: number; size?: number; tone?: Tone }) {
  const r = size / 2 - 8;
  const c = 2 * Math.PI * r;
  const frac = target > 0 ? Math.min(1, value / target) : 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--p-surface2)" strokeWidth="8" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={toneVar(tone)} strokeWidth="8" strokeLinecap="round"
        strokeDasharray={`${c * frac} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" fontSize={size / 4.2} fontWeight="700" fill="var(--p-text)">
        {value}/{target}
      </text>
    </svg>
  );
}

export function ItemRow({ i, l, onOpen }: { i: Item; l: Labels; onOpen?: (i: Item) => void }) {
  return (
    <button type="button" onClick={() => onOpen?.(i)}
      className="flex min-h-[48px] w-full items-start gap-3 border-t py-2.5 text-start first:border-t-0 active:opacity-60" style={{ borderColor: 'var(--p-border)' }}>
      <span className="mt-0.5 min-w-[50px] shrink-0 font-mono text-[12px]" style={{ color: 'var(--p-muted)' }}>{i.id}</span>
      <span className="min-w-0 flex-1 text-[15px] leading-snug" style={{ color: 'var(--p-text)' }}>
        <span dir="auto" className="block text-right">{i.title}</span>
        {i.note ? <div dir="auto" className="mt-0.5 text-right text-[13px]" style={{ color: 'var(--p-muted)' }}>{String(i.note).slice(0, 140)}</div> : null}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        {i.priority ? <Pill tone={i.priority === 'P0' ? 'bad' : i.priority === 'P1' ? 'warn' : undefined}>{i.priority}</Pill> : null}
        {i.evidence ? <Pill tone={i.evidence.green ? 'ok' : 'bad'}>{i.evidence.green ? l.evidenceOk : l.evidenceBad}</Pill> : null}
      </span>
      {onOpen ? <span aria-hidden className="mt-0.5 shrink-0 text-[18px] leading-none" style={{ color: 'var(--p-muted)' }}>‹</span> : null}
    </button>
  );
}

export function Empty({ text }: { text: string }) {
  return <div className="py-1 text-[14px]" style={{ color: 'var(--p-muted)' }}>{text}</div>;
}

export function Bars({ bars, l, onPick }: { bars: Bar[]; l: Labels; onPick?: (b: Bar) => void }) {
  if (!bars.length) return <Empty text={l.empty} />;
  return (
    <div className="flex flex-col gap-3.5">
      {bars.map((b, k) => {
        const total = barTotal(b) || 1;
        const pct = (n = 0) => `${(n / total) * 100}%`;
        return (
          <button type="button" key={b.key ?? k} onClick={() => onPick?.(b)} disabled={!onPick} className="block min-h-11 w-full text-start active:opacity-60">
            <div className="mb-1.5 flex justify-between text-[14px]">
              <span style={{ color: 'var(--p-text)' }}>{b.title ?? b.key}</span>
              <span className="tabular-nums" style={{ color: 'var(--p-muted)' }}>{b.done ?? 0}/{barTotal(b)}{b.inProgress ? ` · ${b.inProgress} ${l.inProgress}` : ''}</span>
            </div>
            <div className="flex h-2 gap-0.5 overflow-hidden rounded-full" style={{ background: 'var(--p-surface2)' }} role="img"
              aria-label={`${l.done} ${b.done ?? 0}, ${l.inProgress} ${b.inProgress ?? 0}, ${l.left} ${b.left ?? 0}`}>
              <div className="rounded-full" style={{ width: pct(b.done), background: 'var(--p-green)' }} />
              <div className="rounded-full" style={{ width: pct(b.inProgress), background: 'var(--p-accent)' }} />
            </div>
          </button>
        );
      })}
      <div className="flex gap-4 text-[12px]" style={{ color: 'var(--p-muted)' }}>
        <span><i className="me-1 inline-block h-2 w-2 rounded-full" style={{ background: 'var(--p-green)' }} />{l.done}</span>
        <span><i className="me-1 inline-block h-2 w-2 rounded-full" style={{ background: 'var(--p-accent)' }} />{l.inProgress}</span>
        <span><i className="me-1 inline-block h-2 w-2 rounded-full" style={{ background: 'var(--p-surface2)' }} />{l.left}</span>
      </div>
    </div>
  );
}

export type TrendPoint = { date: string; done?: number; checks?: number };
export function Trend({ points, l }: { points: TrendPoint[]; l: Labels }) {
  if (!points.length) return <Empty text={l.empty} />;
  const max = Math.max(1, ...points.map((p) => (p.done ?? 0) + (p.checks ?? 0)));
  return (
    <>
    <div className="flex h-28 items-end gap-2">
      {points.map((p, k) => {
        const v = (p.done ?? 0) + (p.checks ?? 0);
        const last = k === points.length - 1;
        return (
          <div key={p.date} className="flex flex-1 flex-col items-center gap-1">
            <span className="text-[11px] tabular-nums" style={{ color: 'var(--p-muted)' }}>{v}</span>
            <div className="w-full rounded-md" style={{ height: `${(v / max) * 70}px`, minHeight: 3, background: last ? 'var(--p-accent)' : 'var(--p-surface2)' }} />
            <span className="text-[11px]" style={{ color: 'var(--p-muted)' }}>{p.date.slice(8, 10)}.{p.date.slice(5, 7)}</span>
          </div>
        );
      })}
    </div>
    {l.trendUnit ? <div className="mt-2 text-[12px]" style={{ color: 'var(--p-muted)' }}>{l.trendUnit}</div> : null}
    </>
  );
}

// Tab-bar and card icons: 24px, 1.8 stroke, currentColor.
const I = (d: ReactNode) => <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{d}</svg>;
export const Icons = {
  home: I(<><path d="M4 18a8 8 0 1 1 16 0" /><path d="M12 18l4-5" /></>),
  chat: I(<><path d="M4 5h16v11H9l-5 4z" /><path d="M8 10h8M8 13h5" /></>),
  map: I(<><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="4" /><circle cx="12" cy="12" r="0.8" fill="currentColor" /></>),
  queue: I(<><path d="M8 6h12M8 12h12M8 18h12" /><circle cx="4" cy="6" r="1" /><circle cx="4" cy="12" r="1" /><circle cx="4" cy="18" r="1" /></>),
  team: I(<><circle cx="9" cy="8" r="3" /><path d="M3 19a6 6 0 0 1 12 0" /><circle cx="17" cy="9" r="2.5" /><path d="M15.5 14.5A5 5 0 0 1 21 19" /></>),
  reports: I(<><path d="M6 3h9l3 3v15H6z" /><path d="M9 11h6M9 15h6M9 7h3" /></>),
  flag: I(<><path d="M5 21V4" /><path d="M5 4h11l-2 4 2 4H5" /></>),
  pulse: I(<path d="M3 12h4l2-5 4 10 2-5h6" />),
  clock: I(<><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>),
};
