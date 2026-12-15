'use client';

import type { ReactNode } from 'react';
import { barTotal, pick, type Bar, type LayoutCard } from '@/lib/patrick/layout';

export type Item = { id: string; title?: string; priority?: string; stage?: string; needs_owner?: string; note?: string; evidence?: { green?: boolean } | null };
export type Labels = { evidenceOk: string; evidenceBad: string; empty: string; done: string; inProgress: string; left: string };

export function Pill({ children, tone }: { children: ReactNode; tone?: 'ok' | 'bad' | 'warn' }) {
  const c = tone === 'ok' ? 'bg-green-100 text-green-800' : tone === 'bad' ? 'bg-red-100 text-red-700' : tone === 'warn' ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-700';
  return <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] ${c}`}>{children}</span>;
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="mb-2.5 rounded-2xl border border-gray-200 bg-white px-3.5 py-3">
      {title ? <h2 className="mb-1.5 text-[15px] font-semibold">{title}</h2> : null}
      {children}
    </div>
  );
}

export function ItemRow({ i, l }: { i: Item; l: Labels }) {
  return (
    <div className="flex min-h-[44px] items-baseline gap-2 border-t border-gray-100 py-2 first:border-t-0">
      <span className="min-w-[48px] font-mono text-xs text-gray-500">{i.id}</span>
      <span className="flex-1 text-sm">
        {i.title}
        {i.note ? <div className="text-xs text-gray-500">{String(i.note).slice(0, 140)}</div> : null}
      </span>
      {i.priority ? <Pill tone={i.priority === 'P0' ? 'bad' : i.priority === 'P1' ? 'warn' : undefined}>{i.priority}</Pill> : null}
      {i.evidence ? <Pill tone={i.evidence.green ? 'ok' : 'bad'}>{i.evidence.green ? l.evidenceOk : l.evidenceBad}</Pill> : i.stage ? <Pill>{i.stage}</Pill> : null}
    </div>
  );
}

export function Empty({ text }: { text: string }) {
  return <div className="py-1.5 text-sm text-gray-500">{text}</div>;
}

export function Bars({ bars, l }: { bars: Bar[]; l: Labels }) {
  if (!bars.length) return <Empty text={l.empty} />;
  return (
    <div className="flex flex-col gap-2.5">
      {bars.map((b, k) => {
        const total = barTotal(b) || 1;
        const pct = (n = 0) => `${(n / total) * 100}%`;
        return (
          <div key={b.key ?? k}>
            <div className="mb-1 flex justify-between text-sm">
              <span className="font-medium">{b.title ?? b.key}</span>
              <span className="text-xs text-gray-500">{b.done ?? 0}/{barTotal(b)}</span>
            </div>
            <div className="flex h-2.5 overflow-hidden rounded-full bg-gray-100" role="img"
              aria-label={`${l.done} ${b.done ?? 0}, ${l.inProgress} ${b.inProgress ?? 0}, ${l.left} ${b.left ?? 0}`}>
              <div className="bg-green-600" style={{ width: pct(b.done) }} />
              <div className="bg-amber-400" style={{ width: pct(b.inProgress) }} />
            </div>
            <div className="mt-0.5 text-[11px] text-gray-500">{l.done} {b.done ?? 0} · {l.inProgress} {b.inProgress ?? 0} · {l.left} {b.left ?? 0}</div>
          </div>
        );
      })}
    </div>
  );
}

export type TrendPoint = { date: string; done?: number; checks?: number };
export function Trend({ points, l }: { points: TrendPoint[]; l: Labels }) {
  if (!points.length) return <Empty text={l.empty} />;
  const max = Math.max(1, ...points.map((p) => (p.done ?? 0) + (p.checks ?? 0)));
  return (
    <div className="flex h-28 items-end gap-1.5" dir="ltr">
      {points.map((p) => {
        const v = (p.done ?? 0) + (p.checks ?? 0);
        return (
          <div key={p.date} className="flex flex-1 flex-col items-center gap-1">
            <span className="text-[11px] text-gray-500">{v}</span>
            <div className="w-full rounded-t bg-gray-900" style={{ height: `${(v / max) * 72}px`, minHeight: 2 }} />
            <span className="text-[10px] text-gray-500">{p.date.slice(8, 10)}.{p.date.slice(5, 7)}</span>
          </div>
        );
      })}
    </div>
  );
}

const asArray = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** One server-driven card. Unknown data shapes render as empty, never throw. */
export function LayoutCardView({ card, data, l }: { card: LayoutCard; data: unknown; l: Labels }) {
  const v = pick(data, card.key);
  switch (card.type) {
    case 'stats': {
      const stats = asArray<{ label?: unknown; value?: unknown }>(v).slice(0, 6);
      return (
        <div className="mb-2.5 grid grid-cols-3 gap-2">
          {stats.map((s, k) => (
            <div key={k} className="rounded-2xl border border-gray-200 bg-white p-2.5 text-center">
              <b className="block text-[22px]">{typeof s.value === 'number' || typeof s.value === 'string' ? s.value : '–'}</b>
              <span className="text-xs text-gray-500">{String(s.label ?? '')}</span>
            </div>
          ))}
        </div>
      );
    }
    case 'list': {
      const xs = asArray<Item>(v).filter((i) => i && typeof i.id === 'string');
      return <Card title={card.title}>{xs.length ? xs.map((i) => <ItemRow key={i.id} i={i} l={l} />) : <Empty text={l.empty} />}</Card>;
    }
    case 'progress-bars':
      return <Card title={card.title}><Bars bars={asArray<Bar>(v)} l={l} /></Card>;
    case 'trend':
      return <Card title={card.title}><Trend points={asArray<TrendPoint>(v).filter((p) => p && typeof p.date === 'string')} l={l} /></Card>;
    case 'text':
      return <Card title={card.title}><p className="whitespace-pre-wrap text-sm">{typeof v === 'string' ? v : ''}</p></Card>;
  }
}
