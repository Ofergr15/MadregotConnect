'use client';

import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { formatPace } from '@/lib/pace/format';

interface Segment {
  kind: 'warmup' | 'interval' | 'recovery' | 'cooldown' | 'easy' | 'rest' | 'repeat';
  label?: string;
  detail?: string;
  reps?: number;
  distanceM?: number;
  durationSec?: number;
  targetPaceSec?: number;
  targetHrPct?: number;
  note?: string;
  steps?: Segment[];
}

interface PlannedWorkout {
  title?: string;
  prompt?: string;
  segments: Segment[];
}

interface ActualLap {
  index: number;
  distance: number;
  moving_time: number;
  average_speed: number;
  average_heartrate?: number;
  name?: string;
}

interface Props {
  plannedText: string | null;
  plannedWorkout: PlannedWorkout | null;
  laps?: ActualLap[] | null;
}

type T = ReturnType<typeof useTranslations<'runChatWorkoutCard'>>;

function formatDist(t: T, m: number): string {
  return m >= 1000
    ? t('distanceKm', { km: (m / 1000).toFixed(m % 1000 === 0 ? 0 : 1) })
    : t('distanceM', { m: String(m) });
}

function segmentLabel(t: T, seg: Segment): string {
  if (seg.detail) return seg.detail;
  const parts: string[] = [];
  if (seg.reps && seg.reps > 1) parts.push(`${seg.reps}×`);
  if (seg.distanceM) parts.push(formatDist(t, seg.distanceM));
  if (seg.durationSec) {
    const m = Math.floor(seg.durationSec / 60);
    parts.push(t('minutes', { min: String(m) }));
  }
  if (seg.targetPaceSec) parts.push(`@ ${formatPace(seg.targetPaceSec)}`);
  if (seg.targetHrPct) parts.push(t('targetHr', { pct: String(seg.targetHrPct) }));
  return parts.join(' ') || seg.note || seg.label || seg.kind;
}

const KIND_KEY = {
  warmup: 'kindWarmup',
  interval: 'kindInterval',
  recovery: 'kindRecovery',
  rest: 'kindRest',
  cooldown: 'kindCooldown',
  easy: 'kindEasy',
  repeat: 'kindRepeat',
} as const satisfies Record<Segment['kind'], string>;

const KIND_COLOR: Record<string, string> = {
  warmup:   'bg-accent-red/20 text-accent-red-ink',
  interval: 'bg-band-2/25 text-band-2-ink',
  recovery: 'bg-ink-300/30 text-ink-500',
  rest:     'bg-ink-300/40 text-ink-500',
  cooldown: 'bg-accent-red/15 text-accent-red',
  easy:     'bg-accent-600/20 text-accent-900',
  repeat:   'bg-ink-300/20 text-ink-400',
};

const KIND_BAR: Record<string, string> = {
  warmup:   'bg-accent-red/60',
  interval: 'bg-band-2/70',
  recovery: 'bg-ink-300/40',
  rest:     'bg-ink-300/50',
  cooldown: 'bg-accent-red/40',
  easy:     'bg-accent-600/40',
  repeat:   'bg-ink-300/30',
};

function paceColor(actualSecPerKm: number, targetSecPerKm: number): string {
  const diff = actualSecPerKm - targetSecPerKm;
  if (diff < -5) return 'text-band-3-ink';
  if (diff < 10) return 'text-accent-900';
  if (diff < 25) return 'text-band-3-ink';
  return 'text-accent-red';
}

export function WorkoutCard({ plannedText, plannedWorkout, laps }: Props) {
  const t = useTranslations('runChatWorkoutCard');
  if (!plannedWorkout && !plannedText) return null;

  const prompt = plannedWorkout?.prompt || plannedText;
  const segments = plannedWorkout?.segments ?? [];

  const totalDist = segments.reduce((s, seg) => {
    if (seg.kind === 'repeat' && seg.steps) {
      const inner = seg.steps.reduce((a, st) => a + (st.distanceM ?? 0), 0);
      return s + inner * (seg.reps ?? 1);
    }
    return s + (seg.distanceM ?? 0) * (seg.reps ?? 1);
  }, 0);

  return (
    <div className="rounded-card bg-card/60 border border-page/40 overflow-hidden mb-2">
      <div className="px-4 py-2.5 border-b border-page/40 flex items-center gap-2">
        <span className="text-xs font-semibold text-brand-600 uppercase tracking-wide">{t('title')}</span>
        {plannedWorkout?.title && (
          <span className="text-xs text-ink-400">{plannedWorkout.title}</span>
        )}
      </div>

      {prompt && (
        <p className="px-4 py-2.5 text-sm text-ink-700 font-medium border-b border-page/30 bg-page/40">
          {prompt}
        </p>
      )}

      {segments.length > 0 ? (
        <div className="divide-y divide-page/30">
          {segments.map((seg, i) => {
            const reps = seg.reps ?? 1;
            const segDist =
              seg.kind === 'repeat' && seg.steps
                ? seg.steps.reduce((a, st) => a + (st.distanceM ?? 0), 0) * reps
                : (seg.distanceM ?? 0) * reps;
            const barWidth = totalDist > 0
              ? Math.max(4, (segDist / totalDist) * 100)
              : 100 / segments.length;

            const matchedLap = laps?.[i];
            const actualPaceSec = matchedLap && matchedLap.distance > 0
              ? matchedLap.moving_time / (matchedLap.distance / 1000)
              : null;

            return (
              <div key={i} className="px-4 py-2 flex items-center gap-3">
                <span className={cn(
                  'shrink-0 text-3xs font-semibold px-1.5 py-0.5 rounded-full',
                  KIND_COLOR[seg.kind] ?? 'bg-ink-300 text-ink-500',
                )}>
                  {KIND_KEY[seg.kind] ? t(KIND_KEY[seg.kind]) : seg.kind}
                </span>

                <div className="flex-1 h-1.5 bg-page/40 rounded-full overflow-hidden">
                  <div
                    className={cn('h-full rounded-full transition-all', KIND_BAR[seg.kind] ?? 'bg-ink-300/40')}
                    style={{ width: `${barWidth}%` }}
                  />
                </div>

                <span className="text-xs text-ink-500 shrink-0 max-w-[55%] text-end">
                  {seg.label ? `${seg.label}: ` : ''}{segmentLabel(t, seg)}
                </span>

                {actualPaceSec && seg.targetPaceSec && (
                  <span className={cn('text-xs font-mono shrink-0', paceColor(actualPaceSec, seg.targetPaceSec))}>
                    {formatPace(actualPaceSec)}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      ) : plannedText && !prompt ? (
        <p className="px-4 py-3 text-sm text-ink-500 whitespace-pre-line">{plannedText}</p>
      ) : null}
    </div>
  );
}
