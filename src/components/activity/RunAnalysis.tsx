'use client';

/**
 * The run page's reading of the workout and the charts under the main stack (mockup
 * ~/.cache/madregot/run-page-v4.html, Ofer 2026-10-20), fed by /api/activities/analysis
 * (lib/run-analysis/workout) and the trace. Two rules from the review:
 *  - everything is a chart, on real axes, and heart rate is drawn as Garmin and Strava draw
 *    it (a zone-coloured line, numbers in tables — never a line across bars);
 *  - we celebrate: no rep is greyed out or painted as a failure; on-target gets a ✓.
 * Charts run left→right like every chart in the app; the text around them stays RTL.
 */
import { APP_VERSION } from '@/lib/version';
import { useState } from 'react';
import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { blockDistances } from '@/lib/activities/block-distances';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import type { PlanRow, Seg, Workout } from '@/lib/run-analysis/workout';
import { TOLERANCE as TOL } from '@/lib/run-analysis/workout';
import type { StreamKmSplit, StreamView } from '@/lib/activities/stream-view';
import { HR_ZONE_FLOORS } from '@/lib/activities/stream-view';
import { cn } from '@/lib/utils';
import { BidiText, Figure } from '@/components/BidiText';
import { formatPace } from './format';

export interface RunAnalysisData {
  workout: Workout | null;
  linked: { id: string; start: string; km: number; after: boolean } | null;
  similar: Array<{ id: string; date: string; title: string; avgPace: number }>;
  efforts: Array<{ key: string; meters: number; seconds: number; start: number; rep: number | null }>;
  prs: Record<string, { seconds: number; date: string | null } | null>;
  /** The runner hides pace from this viewer: `prs` is empty because withheld, not because there are none. */
  prsPaceHidden?: boolean;
  recovery: Array<{ rep: number; from: number; to: number }>;
  /** `stride` may be null/absent (e.g. withheld because it would reveal hidden pace): the chart then shows cadence alone. */
  technique: Array<{ rep: number; cadence: number; stride?: number | null }>;
  conditions: { tempC: number; dewC: number; humidity: number; feelsC: number | null; costSec: number; calc?: boolean } | null;
  trainingEffect: { aerobic?: number; anaerobic?: number; label?: string | null; load?: number | null; recoveryHours?: number | null } | null;
  hrVisible: boolean;
  /** A teammate's run (ROLE-AUDIT S1): the workout comes without targets, on-target or a hit count — nothing to grade with. */
  verdictHidden?: boolean;
}

export function useRunAnalysis(activityId: string | null) {
  return useApi<RunAnalysisData>(activityId && /^[0-9a-f-]{36}$/i.test(activityId) ? `/api/activities/analysis?activityId=${activityId}&v=${APP_VERSION}` : null);
}

const B = ({ children }: { children: React.ReactNode }) => <bdi dir="ltr">{children}</bdi>;
const GREEN = '#15803d'; const BLUE = '#1525FF'; const TEAL = '#0F766E';
const ZONE_COLOR = ['#9CA3AF', '#3B82F6', '#22C55E', '#F59E0B', '#EF4444'];
const zoneOf = (hr: number, maxHr: number) => { let z = 0; HR_ZONE_FLOORS.forEach((f, k) => { if (hr >= maxHr * f) z = k; }); return z; };
const clock = (s: number) => { const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const x = Math.round(s % 60); return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const dm = (iso: string) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}`;

function Card({ title, sub, children }: { title: string; sub?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-card bg-card p-3.5">
      <div className="mb-1.5 flex items-baseline justify-between gap-2"><h3 className="text-sm font-extrabold text-ink-900">{title}</h3>{sub && <span className="text-[11.5px] text-ink-400">{sub}</span>}</div>
      {children}
    </section>
  );
}
const Insight = ({ children }: { children: React.ReactNode }) => <div className="mt-2.5 rounded-[14px] bg-[#EEF0FF] px-3 py-2.5 text-[12.5px] leading-relaxed text-[#1D2A99]">{children}</div>;
function Legend({ items }: { items: Array<{ label: string; color?: string; line?: boolean }> }) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-500">
      {items.map((i) => <span key={i.label} className="flex items-center gap-1.5">{i.color && <i className={cn('block', i.line ? 'h-[2px] w-3' : 'h-[9px] w-[9px] rounded-[3px]')} style={{ background: i.color }} />}{i.label}</span>)}
    </div>
  );
}

const OFF_RED = '#d9434a';
/** Columns per rep on a pace axis (faster = taller) inside the band they are judged by; red when outside. */
function RepColumns({ reps, height = 180, showHr = true, labels }: { reps: Seg[]; height?: number; showHr?: boolean; labels?: string[] }) {
  const W = 330; const PT = 22; const PB = showHr ? 30 : 18; const PR = 34; const ih = height - PT - PB; const iw = W - PR - 4;
  // The band each bar is judged by (mockup ~/.cache/madregot/run-1023, Ofer 10-23: "the chart
  // shows it isn't really on target — what's the logic?"): the written range widened by the
  // tolerance. A bar whose top sits inside its band is on target, as the table and ✓ say.
  const lo_ = (r: Seg) => (r.targetLo ?? r.target);
  const hi_ = (r: Seg) => (r.targetHi ?? r.target);
  const paces = reps.flatMap((r) => [r.pace ?? 0, ...(lo_(r) != null ? [lo_(r)! - TOL, hi_(r)! + TOL] : [])]).filter(Boolean);
  const lo = Math.floor((Math.min(...paces) - 4) / 10) * 10; const hi = Math.ceil((Math.max(...paces) + 6) / 10) * 10;
  const y = (p: number) => PT + ((Math.min(Math.max(p, lo), hi) - lo) / (hi - lo)) * ih;
  const slot = iw / reps.length; const bw = slot * 0.6;
  const ticks: number[] = []; for (let v = lo; v <= hi; v += (hi - lo) > 40 ? 20 : 10) ticks.push(v);
  return (
    <svg viewBox={`0 0 ${W} ${height}`} className="block w-full" style={{ height, direction: 'ltr' }} role="img">
      {ticks.map((v) => <g key={v}><line x1={4} x2={4 + iw} y1={y(v)} y2={y(v)} stroke="#F0F1F4" /><text x={W - 2} y={y(v) + 3.5} textAnchor="end" className="fill-ink-400 text-[10px]">{formatPace(v)}</text></g>)}
      {reps.map((r, i) => {
        const at = labels ? reps.length - 1 - i : i; // named blocks read right to left, like the page
        const x = 4 + at * slot + (slot - bw) / 2; const p = r.pace ?? hi;
        const tl = lo_(r); const th = hi_(r);
        return (
          <g key={i}>
            {tl != null && th != null && <rect x={x - 5} y={y(tl - TOL)} width={bw + 10} height={y(th + TOL) - y(tl - TOL)} rx={4} fill={GREEN} fillOpacity={0.16} />}
            <rect x={x} y={y(p)} width={bw} height={PT + ih - y(p)} rx={4} fill={r.onTarget === false ? OFF_RED : GREEN} fillOpacity={0.88} />
            {/* No target line (was a solid black bar — "ugly", Ofer 10-23, mockup run-reps-v2 option A): the band is the target, the bar's colour the verdict. */}
            <text x={x + bw / 2} y={labels ? Math.min(PT + ih - 4, y(p) + 14) : y(p) - 5} textAnchor="middle" className={labels ? 'text-[12px] font-black' : 'text-[10px] font-black'} fill={labels ? '#fff' : r.onTarget === false ? OFF_RED : GREEN}>{formatPace(p)}</text>
            <text x={x + bw / 2} y={PT + ih + 12} textAnchor="middle" className={labels ? 'fill-ink-900 text-[10.5px] font-extrabold' : 'fill-ink-400 text-[10px]'}>{labels?.[i] ?? i + 1}{r.onTarget ? ' ✓' : ''}</text>
            {showHr && r.hr != null && <text x={x + bw / 2} y={PT + ih + 25} textAnchor="middle" className="text-[9px] font-bold" fill="#C2410C">{r.hr}</text>}
          </g>
        );
      })}
    </svg>
  );
}

/** A long block's own kilometres (14 + 7 + 7: 27 bars), each judged by its block's band. */
function BlockKms({ reps, labels }: { reps: Seg[]; labels: string[] }) {
  const all = reps.flatMap((r) => r.kms); if (all.length < 4) return null;
  // A pace axis on the right (Ofer 10-23: "it's a chart — it needs a pace y-axis"); faster is higher.
  const W = 330; const H = 150; const PB = 18; const PT = 6; const PR = 34; const iw = W - PR;
  const tg = reps.flatMap((r) => [r.targetLo ?? r.target, r.targetHi ?? r.target]).filter((v): v is number => v != null);
  const fast = Math.floor((Math.min(...all, ...tg) - 4) / 10) * 10;
  const slow = Math.ceil((Math.max(...all, ...tg) + 4) / 10) * 10;
  const y = (p: number) => PT + ((p - fast) / (slow - fast)) * (H - PB - PT);
  const step = slow - fast > 50 ? 20 : 10;
  const ticks: number[] = []; for (let v = fast; v <= slow; v += step) ticks.push(v);
  const gap = 8; const bw = (iw - gap * (reps.length - 1)) / all.length - 1.5;
  // Left to right in the order run, like the strip and the reps chart (Ofer 10-23).
  let x = 0;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-1 block w-full" style={{ height: H, direction: 'ltr' }} role="img">
      {ticks.map((v) => <g key={v}><line x1={0} x2={iw} y1={y(v)} y2={y(v)} stroke="#F0F1F4" /><text x={W - 2} y={y(v) + 3.5} textAnchor="end" className="fill-ink-400 text-[10px]">{formatPace(v)}</text></g>)}
      {reps.map((r, ri) => {
        const tl = (r.targetLo ?? r.target), th = (r.targetHi ?? r.target);
        const start = x;
        const g = r.kms.map((p, k) => {
          const ok = tl == null || th == null || (p >= tl - TOL && p <= th + TOL);
          const el = <rect key={k} x={x} y={y(p)} width={bw} height={H - PB - y(p)} rx={1.5} fill={ok ? GREEN : '#E5484D'} fillOpacity={0.9}><title>{formatPace(p)}</title></rect>;
          x += bw + 1.5; return el;
        });
        const end = x - 1.5; const mid = (start + end) / 2;
        x += gap;
        const tgt = tl != null && th != null ? (tl === th ? formatPace(tl) : `${formatPace(tl)}–${formatPace(th)}`) : '';
        return (
          <g key={ri}>
            {tl != null && th != null && <rect x={start - 1} y={y(tl - TOL)} width={end - start + 2} height={y(th + TOL) - y(tl - TOL)} rx={3} fill="#DFF2E6" opacity={0.7} />}
            {g}
            {tl != null && th != null && <line x1={start - 2} x2={end + 2} y1={y((tl + th) / 2)} y2={y((tl + th) / 2)} stroke="#2e9e5b" strokeWidth={1.5} strokeDasharray="4 3" />}
            <text x={mid} y={H - 4} textAnchor="middle" className="fill-ink-400 text-[10px]">{labels[ri]}{tgt ? ` · ${tgt}` : ''}</text>
          </g>
        );
      })}
    </svg>
  );
}

const targetText = (r: { targetLo: number | null; targetHi: number | null; target: number | null }) => {
  const lo = r.targetLo ?? r.target; const hi = r.targetHi ?? r.target;
  if (lo == null || hi == null) return null;
  return lo === hi ? formatPace(lo) : `${formatPace(lo)}–${formatPace(hi)}`;
};

/**
 * Reps / blocks against their targets (mockup ~/.cache/madregot/run-1023/band-ac.html, Ofer
 * 10-23: "the black bar is ugly" → A + C): a soft card per rep, the ±10 s range a capsule
 * behind the bar, the target a dashed line with its number above, the bar red when outside.
 */
function TargetCards({ reps, labels }: { reps: Seg[]; labels: string[] | null }) {
  const t = useTranslations('runAnalysis');
  const many = reps.length > 5;
  const H = many ? 120 : 160;
  const lo_ = (r: Seg) => r.targetLo ?? r.target; const hi_ = (r: Seg) => r.targetHi ?? r.target;
  const vals = reps.flatMap((r) => [r.pace ?? 0, ...(lo_(r) != null ? [lo_(r)! - TOL, hi_(r)! + TOL] : [])]).filter(Boolean);
  const fast = Math.min(...vals) - 18; const slow = Math.max(...vals) + 26;
  const y = (p: number) => ((slow - p) / (slow - fast)) * H;
  return (
    // Left to right, in the order they were run — like the strip above and the plan (Ofer 10-23).
    <div dir="ltr" className={cn('mt-2 flex', many ? 'gap-1' : 'gap-2.5')}>
      {reps.map((r, i) => {
        const lo = lo_(r); const hi = hi_(r); const p = r.pace ?? slow;
        const off = r.onTarget === false;
        return (
          <div key={i} dir="rtl" className={cn('flex-1 text-center', many ? 'rounded-xl px-0.5 py-2' : 'rounded-[18px] px-2 py-3', off ? 'bg-[#fdf3f3]' : 'bg-[#f4faf6]')}>
            <div className="relative" style={{ height: H }}>
              {lo != null && hi != null && (
                <>
                  <span className={cn('absolute inset-x-[8%] block rounded-[14px] bg-[linear-gradient(#dff2e6,#ecf8f0)] shadow-[inset_0_0_0_1px_#c6e6d1]', many && 'rounded-lg')} style={{ bottom: y(hi + TOL), height: y(lo - TOL) - y(hi + TOL) }} />
                  <span className="absolute inset-x-[3%] block border-t-2 border-dashed border-[#2e9e5b]" style={{ bottom: y((lo + hi) / 2) }} />
                  <span className={cn('absolute inset-x-0 z-[4] font-extrabold text-[#1f6b3d]', many ? 'text-[8.5px]' : 'text-[11px]')} style={{ bottom: y(lo - TOL) + 3 }}>
                    {!many && <span className="font-semibold text-[#6c8f78]">{t('target')} </span>}<B>{targetText(r)}</B>
                  </span>
                </>
              )}
              <span className={cn('absolute bottom-0 z-[2] block rounded-t-[10px] rounded-b-[3px]', many ? 'inset-x-[24%]' : 'inset-x-[30%]', off ? 'bg-[linear-gradient(#f07a7d,#d9434a)]' : 'bg-[linear-gradient(#36b06a,#1f8a4c)]')} style={{ height: y(p) }} />
              <span className={cn('absolute left-1/2 z-[3] block -translate-x-1/2 rounded-full border-white bg-white', many ? 'h-[9px] w-[9px] border-2' : 'h-3 w-3 border-[3px]', off ? 'border-[#d9434a]' : 'border-[#1f8a4c]')} style={{ bottom: y(p) - (many ? 4.5 : 6), borderColor: off ? '#d9434a' : '#1f8a4c' }} />
            </div>
            <b className={cn('block font-black', many ? 'mt-1 text-[12.5px]' : 'mt-2 text-[24px]', off ? 'text-[#c62828]' : 'text-[#15803d]')}><B>{formatPace(p)}</B></b>
            <span className={cn('block font-extrabold text-ink-900', many ? 'text-[10.5px]' : 'text-[12.5px]')}>{labels?.[i] ?? i + 1}</span>
            {!many && r.onTarget != null && (
              <span className={cn('mt-1.5 inline-block rounded-full px-2 py-0.5 text-[11px] font-extrabold', off ? 'bg-[#fbe1e1] text-[#c62828]' : 'bg-[#e1f3e7] text-[#15803d]')}>{off ? t('offRange') : `✓ ${t('onTargetShort')}`}</span>
            )}
            {r.hr != null && <span className={cn('block font-bold text-[#C2410C]', many ? 'text-[9px]' : 'text-[10.5px]')}>♥ {r.hr}</span>}
          </div>
        );
      })}
    </div>
  );
}

/** "תכנון מול ביצוע" (mockup week.html): the run's score, one sentence, and every step. */
function PlanTable({ w, score, linked, blocks }: { w: Workout; score: number | null; linked: boolean; blocks: string[] | null }) {
  const t = useTranslations('runAnalysis');
  const main = w.rows.filter((r) => r.group === 'main');
  const mainOk = main.reduce((a, r) => a + r.ok, 0); const mainN = main.reduce((a, r) => a + (r.lo != null ? r.count : 0), 0);
  const missed = w.rows.filter((r) => r.group !== 'main' && (r.slow || r.fast));
  const headline = mainN && mainOk === mainN
    ? t(blocks ? 'planAllBlocks' : 'planAllReps', { title: w.title, n: mainN })
    : t('planSomeMain', { k: mainOk, n: mainN });
  const why = missed.map((r) => t(r.slow ? 'planSlowRow' : 'planFastRow', { k: r.slow || r.fast, n: r.count, len: r.length })).join(' · ');
  const tone = score == null ? '#8e8e93' : score >= 80 ? '#2e9e5b' : score >= 60 ? '#f59e0b' : '#e5484d';
  const plan = (r: PlanRow) => r.lo == null ? (r.note || '—')
    : `${r.lo === r.hi ? formatPace(r.lo) : `${formatPace(r.lo)}–${formatPace(r.hi!)}`}${r.toLo != null ? ` → ${r.toLo === r.toHi ? formatPace(r.toLo) : `${formatPace(r.toLo)}–${formatPace(r.toHi!)}`}` : ''}`;
  const actual = (r: PlanRow) => r.paces.length > 4 ? `${formatPace(Math.min(...r.paces))}–${formatPace(Math.max(...r.paces))}` : r.paces.map(formatPace).join(' · ');
  const status = (r: PlanRow) => r.lo == null ? <span className="text-ink-400">{t('noTarget')}</span>
    : r.slow ? <span className="font-extrabold text-[#c62828]">{t('nSlow', { k: r.slow })}</span>
    : r.fast ? <span className="font-extrabold text-[#c27400]">{t('nFast', { k: r.fast })}</span>
    : <span className="font-extrabold text-[#15803d]">✓{r.count > 1 ? ` ${r.ok}/${r.count}` : ''}</span>;
  return (
    <div className="mt-5 border-t border-[#F0F1F4] pt-3.5">
      <div className="text-xs font-extrabold text-ink-400">{t('planVsExecution')}</div>
      <div className="mt-2 flex items-center gap-3.5">
        {score != null && (
          <span className="grid h-[78px] w-[78px] shrink-0 place-items-center rounded-full" style={{ background: `conic-gradient(${tone} 0 ${score}%, #eee ${score}% 100%)` }}>
            <b className="grid h-[60px] w-[60px] place-items-center rounded-full bg-white text-[20px] font-black" style={{ color: tone }}><B>{`${score}%`}</B></b>
          </span>
        )}
        <p className="text-[13px] leading-relaxed text-ink-700"><b className="text-ink-900">{headline}</b>{why ? ` ${t('planWhy')} ${why}.` : '.'}{linked ? ` ${t('planLinked')}` : ''}</p>
      </div>
      <table className="mt-2 w-full table-fixed border-collapse text-[12.5px] [overflow-wrap:anywhere]">
        <colgroup><col className="w-[26%]" /><col className="w-[26%]" /><col className="w-[30%]" /><col className="w-[18%]" /></colgroup>
        <thead><tr className="text-[11px] text-ink-400"><th className="py-1 text-start font-extrabold">{t('colStep')}</th><th className="text-start font-extrabold">{t('colPlan')}</th><th className="text-start font-extrabold">{t('colActual')}</th><th /></tr></thead>
        <tbody>
          {(['warmup', 'main', 'cooldown'] as const).map((g) => {
            const rs = w.rows.filter((r) => r.group === g); if (!rs.length) return null;
            return [
              <tr key={g}><td colSpan={4} className="pb-0.5 pt-3 text-[11px] font-extrabold text-ink-400">{t(`group_${g}`)}</td></tr>,
              ...rs.map((r, i) => (
                <tr key={`${g}${i}`} className={cn('border-t border-[#F4F4F6] align-top', g === 'main' && 'bg-[#f6fbf7]')}>
                  <td className="py-2 ps-1 font-extrabold text-ink-900">{r.count > 1 ? `${r.count} × ${r.length}` : r.length}</td>
                  <td className="py-2 text-ink-500"><B>{plan(r)}</B></td>
                  <td className="py-2 font-bold text-ink-900"><B>{actual(r)}</B></td>
                  <td className="py-2 pe-1 text-end">{status(r)}</td>
                </tr>
              )),
            ];
          })}
        </tbody>
      </table>
      <p className="mt-2 text-[11.5px] text-ink-400">{t('planFoot', { s: w.tolerance })}</p>
    </div>
  );
}

// ── plan against execution ─────────────────────────────────────────────────────────

export function WorkoutCard({ a, score = null }: { a: RunAnalysisData; score?: number | null }) {
  const t = useTranslations('runAnalysis');
  const w = a.workout; if (!w) return null;
  const graded = !a.verdictHidden;
  const total = w.segments.reduce((s, x) => s + x.seconds, 0) || 1;
  const segColor = (s: Seg) => (s.kind === 'rep' ? BLUE : s.kind === 'stride' ? '#8EA0FF' : s.kind === 'recovery' ? '#E3E6F2' : '#9AA3C7');
  const warm = w.segments.filter((s) => s.kind === 'warmup').reduce((s, x) => s + x.meters, 0);
  const same = w.reps.filter((r) => r.target != null && r.target === w.reps[w.reps.length - 1].target);
  const spread = same.length > 1 ? Math.max(...same.map((r) => r.pace ?? 0)) - Math.min(...same.map((r) => r.pace ?? 0)) : null;
  const te = a.trainingEffect;
  // A continuous run (14 + 7 + 7) names its bars by their blocks, not 1, 2, 3.
  const blocks = blockDistances(w.title)?.map((k) => `${k} ${t('km')}`) ?? null;
  // The running kilometre a stuck walk step kept (readWorkout): said once, under the chart.
  const first = w.segments.findIndex((x) => x.start === w.reps[0]?.start); // JSON: not the same objects
  const prev = first > 0 ? w.segments[first - 1] : null;
  const firstKms = w.reps[0]?.kms ?? [];
  const tl0 = w.reps[0]?.targetLo ?? w.reps[0]?.target, th0 = w.reps[0]?.targetHi ?? w.reps[0]?.target;
  const okKms = firstKms.filter((p) => tl0 == null || th0 == null || (p >= tl0 - TOL && p <= th0 + TOL)).length;
  const leadIn = blocks && prev && prev.kind === 'recovery' && prev.meters >= 900 && prev.pace != null && prev.pace < 420 && firstKms.length
    ? t('leadIn', { p: formatPace(prev.pace), n: firstKms.length, lo: formatPace(Math.min(...firstKms)), hi: formatPace(Math.max(...firstKms)), ok: okKms === firstKms.length ? t('leadInAll') : t('leadInSome', { k: okKms }) })
    : null;
  const sim = [...a.similar, { id: 'now', date: 'today', title: w.title, avgPace: w.avgPace }];
  return (
    <section className="rounded-card bg-card p-3.5">
      <div className="flex items-center gap-2"><span className="rounded-full bg-[#EEF0FF] px-2.5 py-[3px] text-[11.5px] font-extrabold text-brand-600">{t('intervals')}</span><span className="text-xs text-ink-400">{t('planVsExecution')}</span></div>
      <h3 className="mt-1.5 text-[28px] font-black tracking-tight text-ink-900"><Figure text={w.title} />{w.recoveryMeters && <span className="ms-1.5 text-[15px] font-bold text-ink-400">· {t('jog', { m: w.recoveryMeters })}</span>}</h3>
      {blocks && graded && (
        <p className="mt-1 text-[13px] font-extrabold text-ink-700"><span className="text-[#15803d]">✓ <B>{`${w.hit}/${w.reps.length}`}</B> {t('onTargetBlocks', { s: w.tolerance })}</span>{w.avgHr ? <> · {t('hr')} <B>{w.avgHr}</B></> : null}</p>
      )}
      {blocks ? (
        <div dir="ltr" className="mt-2.5 flex border-t border-[#F0F1F4] pt-2.5">
          {w.reps.map((r, i) => (
            <div key={i} dir="rtl" className={cn('flex flex-1 flex-col text-center', i > 0 && 'border-l border-[#F0F1F4]')}>
              <b className={cn('text-[22px] font-black', r.onTarget ? 'text-[#15803d]' : r.onTarget === false ? 'text-[#c62828]' : 'text-ink-900')}><B>{r.pace != null ? formatPace(r.pace) : "—"}</B></b>
              <span className="text-[11px] font-bold leading-tight text-ink-700">{blocks[i]}</span>
              {targetText(r) && <span className="text-[11px] leading-tight text-ink-400">{t('target')} <B>{targetText(r)}</B></span>}
            </div>
          ))}
        </div>
      ) : (
      <div className="mt-2.5 flex border-t border-[#F0F1F4] pt-2.5">
        {[
          ...(graded ? [[<span key="a" className="text-[#15803d]"><B>{`${w.hit}/${w.reps.length}`}</B></span>, t(blocks ? 'onTargetBlocks' : 'onTarget', { s: w.tolerance })]] : []),
          [<B key="b">{formatPace(w.avgPace)}</B>, w.avgTarget ? t('avgRepTarget', { p: formatPace(w.avgTarget) }) : t('avgRep')],
          [<B key="c">{w.avgHr ?? '—'}</B>, t('repsHr')],
        ].map(([v, l], i) => (
          <div key={i} className={cn('flex flex-1 flex-col', i > 0 && 'border-s border-[#F0F1F4] ps-2.5')}><b className="text-[22px] font-black">{v}</b><span className="text-[11px] leading-tight text-ink-400">{l as string}</span></div>
        ))}
      </div>
      )}
      <div className="mt-3.5 flex h-4 gap-[1.5px] overflow-hidden rounded-md" dir="ltr">{w.segments.map((s, i) => <i key={i} className="block" style={{ flex: s.seconds / total, background: segColor(s) }} />)}</div>
      <Legend items={[{ label: t('warmup', { km: (warm / 1000).toFixed(1) }), color: '#9AA3C7' }, ...(w.strides.length ? [{ label: t('strides'), color: '#8EA0FF' }] : []), { label: w.title, color: BLUE }, { label: t('recovery'), color: '#E3E6F2' }]} />

      {te && (te.aerobic != null || te.anaerobic != null) && (
        <div className="mt-3 flex gap-2">
          {([['aerobic', te.aerobic, GREEN], ['anaerobic', te.anaerobic, '#6D28D9']] as const).map(([k, v, c]) => v != null && (
            <div key={k} className="flex-1 rounded-[14px] bg-[#F4F5F8] p-2.5">
              <span className="text-[11.5px] font-extrabold text-ink-400">{t(k)}</span>
              <b className="block text-2xl font-black"><B>{v.toFixed(1)}</B></b>
              <div className="my-1 h-[7px] overflow-hidden rounded-full bg-[#E3E5EC]"><i className="block h-full rounded-full" style={{ width: `${Math.min(100, (v / 5) * 100)}%`, background: c }} /></div>
            </div>
          ))}
        </div>
      )}
      {te && (te.aerobic != null || te.anaerobic != null) && (
        <p className="mt-2 text-[11.5px] leading-relaxed text-ink-400">{t('teScale')}{te.load ? ` ${t(te.load >= 300 ? 'loadVeryHigh' : te.load >= 150 ? 'loadHigh' : te.load >= 75 ? 'loadMid' : 'loadLow', { n: Math.round(te.load) })}` : ''}</p>
      )}
      {te?.label && <p className="mt-2 text-[13px]">{t('mainBenefit')}: <b>{t.has(`te_${te.label}`) ? t(`te_${te.label}` as 'te_VO2MAX') : te.label}</b>{te.load ? <span className="text-ink-400"> · {t('load')} <B>{Math.round(te.load)}</B></span> : null}{te.recoveryHours ? <span className="text-ink-400"> · {t('recoveryHours', { h: te.recoveryHours })}</span> : null}</p>}

      <div className="mt-4 text-xs font-extrabold text-ink-400">{t(blocks ? 'blocksVsTarget' : 'repsVsTarget')}</div>
      <TargetCards reps={w.reps} labels={blocks} />
      {graded && <Legend items={[{ label: t('band', { s: TOL }), color: '#DFF2E6' }, { label: t('target'), color: '#2e9e5b', line: true }, { label: t('onTargetShort'), color: '#1f8a4c' }, { label: t('offRange'), color: '#d9434a' }]} />}
      {blocks && w.reps.some((r) => r.kms.length > 1) && (
        <>
          <div className="mt-4 text-xs font-extrabold text-ink-400">{t('blockKms')}</div>
          <BlockKms reps={w.reps} labels={blocks} />
          {leadIn && <Insight><BidiText text={leadIn} /></Insight>}
        </>
      )}
      {graded && spread != null && <Insight>{spread <= 2 ? t('steadyNote', { s: spread }) : t('repsNote', { n: w.hit, of: w.reps.length })}</Insight>}

      {graded && w.rows.length > 0 && <PlanTable w={w} score={score} linked={!!a.linked} blocks={blocks} />}

      {a.linked && (
        <div className="mt-3 rounded-[14px] bg-[#E8F6EE] px-3 py-2.5 text-[12.5px] leading-relaxed text-[#0B5A2B]">
          {a.linked.after ? t('linkedCool', { time: a.linked.start, km: a.linked.km }) : t('linkedWarm', { time: a.linked.start, km: a.linked.km })}{' '}
          <Link href={`/dashboard/activities/${a.linked.id}`} className="font-extrabold underline">{t('openIt')}</Link>
        </div>
      )}

      {a.similar.length > 0 && (
        <>
          <div className="mt-4 text-xs font-extrabold text-ink-400">{t('similar')}</div>
          <SimilarTrend items={sim} />
          {sim.length > 1 && sim[0].avgPace > w.avgPace && <Insight>{t('similarNote', { s: sim[0].avgPace - w.avgPace, d: dm(sim[0].date) })}</Insight>}
        </>
      )}
    </section>
  );
}

function SimilarTrend({ items }: { items: Array<{ date: string; title: string; avgPace: number }> }) {
  const t = useTranslations('runAnalysis');
  const W = 330; const H = 140; const PT = 24; const PB = 34; const ih = H - PT - PB;
  const ps = items.map((i) => i.avgPace); const lo = Math.min(...ps) - 5; const hi = Math.max(...ps) + 5;
  const y = (v: number) => PT + ((v - lo) / (hi - lo || 1)) * ih; const x = (i: number) => 40 + (i * (W - 80)) / Math.max(1, items.length - 1);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" style={{ height: H, direction: 'ltr' }} role="img">
      <polyline points={items.map((it, i) => `${x(i)},${y(it.avgPace)}`).join(' ')} fill="none" stroke={GREEN} strokeWidth={2.6} />
      {items.map((it, i) => {
        const now = i === items.length - 1;
        return (
          <g key={i}>
            <circle cx={x(i)} cy={y(it.avgPace)} r={now ? 6 : 4.5} fill={now ? GREEN : '#fff'} stroke={GREEN} strokeWidth={2.4} />
            <text x={x(i)} y={y(it.avgPace) - 11} textAnchor="middle" className="text-[10px] font-black" fill={GREEN}>{formatPace(it.avgPace)}</text>
            <text x={x(i)} y={H - 18} textAnchor="middle" className="fill-ink-900 text-[10px] font-extrabold">{it.title}</text>
            <text x={x(i)} y={H - 5} textAnchor="middle" className="fill-ink-400 text-[10px]">{it.date === 'today' ? t('today') : dm(it.date)}</text>
          </g>
        );
      })}
    </svg>
  );
}

// ── the charts under the main stack ────────────────────────────────────────────────

/** Over this many km the list opens folded on the first few (Ofer 2026-10-20). */
const SPLITS_FOLD = 10;
const SPLITS_PEEK = 5;

export function KmSplitsList({ splits, maxHr }: { splits: StreamKmSplit[]; maxHr: number }) {
  const t = useTranslations('runAnalysis');
  const [open, setOpen] = useState(false);
  if (splits.length < 2) return null;
  const folded = splits.length > SPLITS_FOLD && !open;
  const full = splits.filter((s) => s.distance >= 900);
  // A kilometre with no pace (the runner hid it) gets a plain grey bar: no ranking, no "fast".
  const ps = full.map((s) => s.pace).filter((p): p is number => p != null);
  const lo = ps.length ? Math.min(...ps) : 0; const hi = ps.length ? Math.max(...ps) : 0;
  return (
    <Card title={t('splits')}>
      <div className="grid grid-cols-[22px_1fr_38px_34px] gap-2 pb-1.5 text-[10.5px] font-extrabold text-ink-400"><span className="text-center">{t('km')}</span><span>{t('pace')}</span><span className="text-center">{t('elev')}</span><span className="text-center">♥</span></div>
      {(folded ? splits.slice(0, SPLITS_PEEK) : splits).map((s) => {
        const noPace = s.pace == null;
        const fast = !noPace && s.pace <= lo + (hi - lo) * 0.35;
        const w = !noPace && hi > lo ? 30 + (1 - (s.pace - lo) / (hi - lo)) * 70 : 100;
        const el = Math.round(s.elevationGain - s.elevationLoss);
        return (
          <div key={s.km} className="grid grid-cols-[22px_1fr_38px_34px] items-center gap-2 py-[3px] text-xs">
            <span className="text-center font-extrabold text-ink-400">{s.km}</span>
            <span className="relative flex h-[18px] items-center"><i className="absolute inset-y-[2px] start-0 block rounded" style={{ width: `${w}%`, background: noPace ? '#E5E7EB' : fast ? BLUE : '#AEB8FF' }} /><b className={cn('relative ps-1.5 text-[11.5px] font-black', fast ? 'text-white' : 'text-ink-900')}><B>{formatPace(s.pace)}</B></b></span>
            <span className="text-center text-[11px] text-ink-400"><B>{el > 0 ? `+${el}` : el}</B></span>
            <span className="text-center font-extrabold" style={{ color: s.hr ? ZONE_COLOR[zoneOf(s.hr, maxHr)] : undefined }}><B>{s.hr ?? '—'}</B></span>
          </div>
        );
      })}
      {splits.length > SPLITS_FOLD && (
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
          className="mt-1.5 flex min-h-[40px] w-full items-center justify-center gap-1 rounded-xl bg-[#F4F5F8] text-[12.5px] font-bold text-ink-700">
          {open ? t('splitsLess') : t('splitsAll', { n: splits.length })}
          <ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} />
        </button>
      )}
    </Card>
  );
}

export function ZoneBars({ seconds, maxHr }: { seconds: number[]; maxHr: number }) {
  const t = useTranslations('runAnalysis');
  const tot = seconds.reduce((s, v) => s + v, 0); if (!tot) return null;
  const mx = Math.max(...seconds);
  const hard = Math.round(((seconds[3] + seconds[4]) / tot) * 100);
  return (
    <Card title={t('zones')} sub={t('ofMinutes', { m: Math.round(tot / 60) })}>
      <div className="flex flex-col gap-[7px]">
        {seconds.map((s, z) => (
          <div key={z} className="flex items-center gap-2">
            <span className="w-[86px] flex-none text-[11.5px] font-bold text-ink-500">{t(`z${z + 1}`)}</span>
            <div className="h-4 flex-1 overflow-hidden rounded-[5px] bg-[#F4F5F8]"><i className="block h-full rounded-[5px]" style={{ width: `${(s / mx) * 100}%`, background: ZONE_COLOR[z] }} /></div>
            <b className="w-[34px] text-end text-[12.5px] font-black"><B>{`${Math.round(s / 60)}′`}</B></b>
          </div>
        ))}
      </div>
      <Insight><b><B>{hard}%</B></b> {t('hardShare', { max: maxHr })}</Insight>
    </Card>
  );
}

export function RepsDetail({ w, maxHr }: { w: Workout; maxHr: number }) {
  const t = useTranslations('runAnalysis');
  const rows: Array<[string, Array<number | null>, (v: number) => string, (v: number) => string | undefined]> = [
    [t('avgHrShort'), w.reps.map((r) => r.hr), String, (v) => ZONE_COLOR[zoneOf(v, maxHr)]],
    [t('maxHrShort'), w.reps.map((r) => r.maxHr), String, (v) => ZONE_COLOR[zoneOf(v, maxHr)]],
    [t('gap'), w.reps.map((r) => r.gap), formatPace, () => '#6B6F85'], // soft grey, not black
  ];
  return (
    <Card title={t('reps')} sub={t('repsSub')}>
      <RepColumns reps={w.reps} height={160} showHr={false} />
      {rows.filter(([, vals]) => vals.some((v) => v != null)).map(([label, vals, fmt, color]) => (
        // Aligned under the columns: the chart's plot runs from 4/330 to 296/330 of the width.
        <div key={label} className="relative mt-1 flex items-center" dir="ltr" style={{ paddingLeft: `${(4 / 330) * 100}%`, paddingRight: `${(34 / 330) * 100}%` }}>
          {vals.map((v, i) => <span key={i} className="flex-1 text-center text-[10.5px] font-extrabold" style={{ color: v != null ? color(v) : undefined }}>{v != null ? fmt(v) : '—'}</span>)}
          <em className="absolute right-0 w-[10%] text-end text-[9.5px] not-italic text-ink-400">{label}</em>
        </div>
      ))}
      {w.reps.some((r) => r.gap != null) && <p className="mt-2 text-[11px] leading-relaxed text-ink-400">{t('gapNote')}</p>}
    </Card>
  );
}

export function RecoveryChart({ items }: { items: RunAnalysisData['recovery'] }) {
  const t = useTranslations('runAnalysis');
  if (items.length < 2) return null;
  const W = 330; const H = 170; const PT = 16; const PB = 20; const ih = H - PT - PB; const iw = W - 38;
  const lo = Math.floor((Math.min(...items.map((x) => x.to)) - 8) / 10) * 10; const hi = Math.ceil((Math.max(...items.map((x) => x.from)) + 8) / 10) * 10;
  const y = (v: number) => PT + ((hi - v) / (hi - lo)) * ih; const slot = iw / items.length; const bw = slot * 0.5;
  const ticks: number[] = []; for (let v = lo; v <= hi; v += 20) ticks.push(v);
  const lowest = Math.min(...items.map((x) => x.to)); const highest = Math.max(...items.map((x) => x.to));
  return (
    <Card title={t('recoveryTitle')} sub={t('recoverySub')}>
      <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" style={{ height: H, direction: 'ltr' }} role="img">
        <defs><linearGradient id="rec-g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#F97316" /><stop offset="1" stopColor="#22C55E" /></linearGradient></defs>
        {ticks.map((v) => <g key={v}><line x1={4} x2={4 + iw} y1={y(v)} y2={y(v)} stroke="#EEF0F4" /><text x={W - 2} y={y(v) + 3.5} textAnchor="end" className="fill-ink-400 text-[10px]">{v}</text></g>)}
        {items.map((r, i) => {
          const x = 4 + i * slot + (slot - bw) / 2;
          return (
            <g key={r.rep}>
              <rect x={x} y={y(r.from)} width={bw} height={Math.max(2, y(r.to) - y(r.from))} rx={5} fill="url(#rec-g)" />
              <text x={x + bw / 2} y={y(r.from) - 4} textAnchor="middle" className="text-[10px] font-black" fill="#C2410C">{r.from}</text>
              <text x={x + bw / 2} y={y(r.to) + 11} textAnchor="middle" className="text-[10px] font-black" fill={GREEN}>{r.to}</text>
              <text x={x + bw / 2} y={H - 4} textAnchor="middle" className="fill-ink-400 text-[10px]">{r.rep}</text>
            </g>
          );
        })}
      </svg>
      <Legend items={[{ label: t('endOfRep'), color: '#F97316' }, { label: t('lowestInRecovery'), color: '#22C55E' }]} />
      <Insight>{t('recoveryNote', { range: `\u2066${lowest}–${highest}\u2069` })}</Insight>
    </Card>
  );
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function TechniqueChart({ items: raw }: { items: RunAnalysisData['technique'] }) {
  const t = useTranslations('runAnalysis');
  // Only reps with a real cadence are drawn. Stride is drawn only when EVERY such rep has a real
  // one — a partial or missing stride is never plotted as 0 or filled in; the stride line, axis,
  // legend entry and note disappear and cadence is shown on its own.
  const reps = (raw || []).filter((x) => x && finite(x.cadence));
  if (reps.length < 2) return null;
  if (!reps.every((x) => finite(x.stride))) return <CadenceOnlyChart items={reps} />;
  const items = reps as Array<{ rep: number; cadence: number; stride: number }>;
  const W = 330; const H = 150; const PT = 14; const PB = 20; const ih = H - PT - PB; const iw = W - 40; const n = items.length; const slot = iw / n;
  const st = items.map((x) => x.stride); const cd = items.map((x) => x.cadence);
  const slo = Math.min(...st) - 0.05; const shi = Math.max(...st) + 0.05; const clo = Math.min(...cd) - 3; const chi = Math.max(...cd) + 3;
  const ys = (v: number) => PT + ((shi - v) / (shi - slo)) * ih; const yc = (v: number) => PT + ((chi - v) / (chi - clo)) * ih;
  const x = (i: number) => 4 + i * slot + slot / 2;
  const first = items[0]; const best = items.reduce((m, v) => (v.stride > m.stride ? v : m), items[0]);
  return (
    <Card title={t('techniqueTitle')} sub={t('techniqueSub')}>
      <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" style={{ height: H, direction: 'ltr' }} role="img">
        {[slo + 0.05, (slo + shi) / 2, shi - 0.05].map((v) => <g key={v}><line x1={4} x2={4 + iw} y1={ys(v)} y2={ys(v)} stroke="#EEF0F4" /><text x={W - 2} y={ys(v) + 3.5} textAnchor="end" className="fill-ink-400 text-[10px]">{v.toFixed(2)}</text></g>)}
        <polyline points={items.map((v, i) => `${x(i)},${ys(v.stride)}`).join(' ')} fill="none" stroke={BLUE} strokeWidth={2.2} />
        <polyline points={items.map((v, i) => `${x(i)},${yc(v.cadence)}`).join(' ')} fill="none" stroke={TEAL} strokeWidth={2.2} />
        {items.map((v, i) => <g key={i}><circle cx={x(i)} cy={ys(v.stride)} r={3} fill={BLUE} /><circle cx={x(i)} cy={yc(v.cadence)} r={3} fill={TEAL} /><text x={x(i)} y={H - 4} textAnchor="middle" className="fill-ink-400 text-[10px]">{v.rep}</text></g>)}
      </svg>
      <Legend items={[{ label: t('strideM'), color: BLUE }, { label: t('cadence'), color: TEAL }]} />
      <Insight>{t('techniqueNote', { rep: best.rep, stride: best.stride.toFixed(2), cad: best.cadence, cad0: first.cadence })}</Insight>
    </Card>
  );
}

function CadenceOnlyChart({ items }: { items: Array<{ rep: number; cadence: number }> }) {
  const t = useTranslations('runAnalysis');
  const W = 330; const H = 150; const PT = 14; const PB = 20; const ih = H - PT - PB; const iw = W - 40; const n = items.length; const slot = iw / n;
  const cd = items.map((x) => x.cadence);
  const clo = Math.min(...cd) - 3; const chi = Math.max(...cd) + 3;
  const yc = (v: number) => PT + ((chi - v) / (chi - clo)) * ih;
  const x = (i: number) => 4 + i * slot + slot / 2;
  const first = items[0]; const last = items[n - 1];
  return (
    <Card title={t('techniqueTitle')} sub={t('techniqueSubCadence')}>
      <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" style={{ height: H, direction: 'ltr' }} role="img" data-technique="cadence-only">
        <polyline points={items.map((v, i) => `${x(i)},${yc(v.cadence)}`).join(' ')} fill="none" stroke={TEAL} strokeWidth={2.2} />
        {items.map((v, i) => <g key={i}><circle cx={x(i)} cy={yc(v.cadence)} r={3} fill={TEAL} /><text x={x(i)} y={H - 4} textAnchor="middle" className="fill-ink-400 text-[10px]">{v.rep}</text></g>)}
      </svg>
      <Legend items={[{ label: t('cadence'), color: TEAL }]} />
      <Insight>{t('techniqueNoteCadence', { rep0: first.rep, cad0: first.cadence, rep: last.rep, cad: last.cadence })}</Insight>
    </Card>
  );
}

export function PaceHrScatter({ view, bands }: { view: StreamView; bands: Array<[number, number]> }) {
  const t = useTranslations('runAnalysis');
  if (!view.hr) return null;
  const pts = view.t.map((tt, i) => ({ p: view.pace[i], h: view.hr![i], rep: bands.some(([a, b]) => tt >= a && tt <= b) }))
    .filter((x): x is { p: number; h: number; rep: boolean } => x.p != null && x.h != null && x.p < 420 && x.h > 60);
  if (pts.length < 20) return null;
  const W = 330; const H = 190; const PT = 10; const PB = 22; const PL = 6; const ih = H - PT - PB; const iw = W - PL - 34;
  const plo = Math.min(...pts.map((x) => x.p)) - 5; const phi = Math.min(420, Math.max(...pts.map((x) => x.p)) + 5);
  const hlo = Math.min(...pts.map((x) => x.h)) - 5; const hhi = Math.max(...pts.map((x) => x.h)) + 5;
  const X = (p: number) => PL + ((phi - p) / (phi - plo)) * iw; const Y = (h: number) => PT + ((hhi - h) / (hhi - hlo)) * ih;
  const pt: number[] = []; for (let v = Math.ceil(plo / 30) * 30; v <= phi; v += 30) pt.push(v);
  const ht: number[] = []; for (let v = Math.ceil(hlo / 20) * 20; v <= hhi; v += 20) ht.push(v);
  return (
    <Card title={t('paceVsHr')} sub={t('paceVsHrSub')}>
      <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" style={{ height: H, direction: 'ltr' }} role="img">
        {ht.map((v) => <g key={v}><line x1={PL} x2={PL + iw} y1={Y(v)} y2={Y(v)} stroke="#EEF0F4" /><text x={W - 2} y={Y(v) + 3.5} textAnchor="end" className="fill-ink-400 text-[10px]">{v}</text></g>)}
        {pt.map((v) => <text key={v} x={X(v)} y={H - 6} textAnchor="middle" className="fill-ink-400 text-[10px]">{formatPace(v)}</text>)}
        {pts.map((x, i) => <circle key={i} cx={X(x.p)} cy={Y(x.h)} r={2.2} fill={x.rep ? BLUE : '#9AA3C7'} fillOpacity={x.rep ? 0.75 : 0.45} />)}
      </svg>
      <Legend items={[{ label: t('inReps'), color: BLUE }, { label: t('restOfRun'), color: '#9AA3C7' }]} />
      <Insight>{t('scatterNote')}</Insight>
    </Card>
  );
}

export function BestEfforts({ a }: { a: RunAnalysisData }) {
  const t = useTranslations('runAnalysis');
  const tp = useTranslations('profile');
  if (!a.efforts.length) return null;
  return (
    <Card title={t('fastest')} sub={t('fastestSub')}>
      {a.efforts.map((e) => {
        const pr = a.prs[e.key];
        const isPr = pr ? e.seconds <= pr.seconds : false;
        return (
          <div key={e.key} className="flex items-baseline gap-2.5 border-b border-[#F3F4F6] py-2 last:border-0">
            <span className="w-[60px] text-[12.5px] font-extrabold text-ink-400">{t(`effort_${e.key}`)}</span>
            <b className="text-xl font-black"><B>{clock(e.seconds)}</B></b>
            <em className="text-[11.5px] not-italic text-ink-400"><B>{formatPace(e.seconds / (e.meters / 1000))}</B>/{t('km')}</em>
            <span className="ms-auto text-[11.5px] font-bold">
              {isPr ? <span className="text-[#B45309]">🏆 {t('newPr')}</span>
                : pr ? <span className="text-ink-400">{t('prIs', { time: clock(pr.seconds) })}</span>
                  : a.prsPaceHidden ? <span className="text-ink-500" data-testid="pr-pace-hidden">{tp('prPaceHidden')}</span>
                  : e.rep ? <span className="text-brand-600">{t('inRep', { n: e.rep })}</span> : null}
            </span>
          </div>
        );
      })}
    </Card>
  );
}

export function Times({ total, moving, timer }: { total: number; moving: number | null; timer?: number | null }) {
  const t = useTranslations('runAnalysis');
  const net = moving && moving <= total ? moving : total;
  const pause = Math.max(0, total - net);
  // The watch's timer, when it is a third number: Garmin's headline "Time", which leaves out
  // only the minutes the watch was stopped (a Strava row has no timer of its own).
  const showTimer = !!timer && timer !== net && Math.abs(timer - net) >= 5 && timer <= total;
  return (
    <section className="rounded-card bg-card p-3.5">
      <div className="flex gap-2">
        {([[clock(total), t('totalTime'), ''], [clock(net), t('netTime'), ''], [clock(pause), t('pauseTime'), 'p']] as const).map(([v, l, k]) => (
          <div key={l} className={cn('flex flex-1 flex-col rounded-[14px] p-2.5', k ? 'bg-[#FFF4E5]' : 'bg-[#F4F5F8]')}><b className={cn('text-lg font-black', k && 'text-[#B45309]')}><B>{v}</B></b><span className="text-[11px] text-ink-400">{l}</span></div>
        ))}
      </div>
      {showTimer && (
        <p className="mt-2 text-[11.5px] leading-relaxed text-ink-400">
          {t.rich('timerLine', { timer: clock(timer!), stopped: clock(Math.max(0, total - timer!)), l: (c) => <B>{c}</B>, n: (c) => <B>{c}</B> })}
        </p>
      )}
    </section>
  );
}

export function Conditions({ c }: { c: NonNullable<RunAnalysisData['conditions']> }) {
  const t = useTranslations('runAnalysis');
  const tile = (v: string, l: string, tone = '') => (
    <div className={cn('flex flex-1 flex-col items-center rounded-[14px] px-1 py-2.5 text-center', tone || 'bg-[#F4F5F8]')}>
      <b className="text-lg font-black"><B>{v}</B></b><span className="text-[11px] leading-tight text-ink-400">{l}</span>
    </div>
  );
  const op = (x: string) => <span className="flex-none self-center text-lg font-black text-ink-300">{x}</span>;
  return (
    <section className="rounded-card bg-card p-3.5">
      {/* Temperature + humidity = how it feels (mockup: "x + y = z"). */}
      <div className="flex items-stretch gap-1.5">
        {tile(`${Math.round(c.tempC)}°`, t('temp'))}
        {op('+')}
        {tile(`${Math.round(c.humidity)}%`, t('humidity'))}
        {op('=')}
        {tile(`${Math.round(c.feelsC ?? c.tempC)}°`, t('feels'), 'bg-[#EEF0FF]')}
      </div>
      {/* The calculator only where the pace was the point: quality sessions and long runs. */}
      {c.calc !== false && <div className="mt-2 flex items-center gap-2 rounded-[14px] bg-[#FFF4E5] px-3 py-2">
        <b className="text-lg font-black text-[#B45309]"><B>{c.costSec > 0 ? `+${c.costSec}″` : '0″'}</B></b>
        <span className="text-[12px] leading-snug text-[#8A4A0B]">{c.costSec >= 5 ? t('heatHigh', { s: c.costSec }) : c.costSec > 0 ? t('heatLow', { s: c.costSec }) : t('heatNone')}</span>
      </div>}
      <p className="mt-2 text-[11.5px] leading-relaxed text-ink-400">{t('dewLine', { dew: Math.round(c.dewC) })}</p>
    </section>
  );
}
