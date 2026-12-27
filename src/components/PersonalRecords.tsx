'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { ChevronLeft, Zap } from 'lucide-react';
import { formatTime } from '@/lib/academy/benchmark';
import { useApi } from '@/lib/api';
import { useAthleteId } from '@/lib/use-athlete-id';
import { ApprovalMark } from '@/components/result-approvals/ApprovalMark';
import { approvalsOf, type PrApproval } from '@/components/result-approvals/view';
import { PR_DIST_KEYS } from '@/components/profile/pr-format';

interface DistanceBest {
  key: string;
  label: string;
  meters: number;
  seconds: number | null;
  date: string | null;
  activityName: string | null;
  /** The run this best was set on, so the row can open it. */
  activityId?: string | null;
  /** The time came from a lap-measured stretch inside a longer run, not the whole run. */
  fromSegment?: boolean;
  /** What the watch actually recorded for the run this best was taken from. */
  sourceMeters?: number | null;
  /** Not in the club table (item 135); sent to the runner and to admins, drawn for the runner only. */
  approval?: PrApproval | null;
}

interface LongestRun {
  meters: number;
  km: number;
  date: string | null;
  activityName: string | null;
  activityId?: string | null;
}

interface BestMonth {
  year: number;
  month: number; // 0-11 (Date#getMonth())
  km: number;
}

// Auto-detected Personal Records — fastest 5K / 10K / Half from the athlete's
// full run history (Garmin + Strava). Zero manual entry. Styled to match the
// sibling "Your Best" (ProfileBest) card. Hidden entirely if the athlete has no
// qualifying efforts yet, so it never shows an empty shell.
interface PrData { distanceBests?: DistanceBest[]; longestRun?: LongestRun | null; bestMonth?: BestMonth | null; }

// Indexed by `BestMonth.month` (0-11); the names live in messages under personalRecords.months.
const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;

const ROW ='flex items-center gap-3 bg-page/50 rounded-xl p-3';

/**
 * One record, tappable when we know which run it came from.
 *
 * Reported by a member: "I go into the data via my profile or a friend's, there
 * are runs there, I want to open the run from day x — and it doesn't open." Every
 * row here named a run (a date, a name, a time) and none of them was a link, so
 * the only route to that run was to scroll the whole activity list for its date.
 * `bestMonth` is a whole month rather than a run, so it stays inert — a chevron
 * that leads nowhere is worse than no chevron.
 *
 * Any club member may open any member's run, so this works the same on a
 * teammate's profile as on your own (see /api/activities/details).
 */
function RecordRow({ activityId, children }: { activityId?: string | null; children: ReactNode }) {
  if (!activityId) return <div className={ROW}>{children}</div>;
  return (
    <Link href={`/dashboard/activities/${activityId}`} className={`${ROW} active:opacity-60 transition-opacity`}>
      {children}
      <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />
    </Link>
  );
}

export function PersonalRecords({ athleteId }: { athleteId: string }) {
  const t = useTranslations('personalRecords');
  const tp = useTranslations('profile');
  // The API's `label` is a fixed English name; the copy comes from messages by bucket key.
  const distance = (b: DistanceBest) => (PR_DIST_KEYS[b.key] ? tp(PR_DIST_KEYS[b.key]) : b.label);
  const locale = useLocale();
  const { data } = useApi<PrData>(
    athleteId ? `/api/athletes/prs?athleteId=${encodeURIComponent(athleteId)}` : null,
  );
  const bests = data?.distanceBests || [];
  const own = useAthleteId() === athleteId;
  const approvals = own ? approvalsOf(bests) : {};
  const longest = data?.longestRun || null;
  const bestMonth = data?.bestMonth || null;

  const achieved = bests.filter((b) => b.seconds != null);
  if (achieved.length === 0 && !longest && !bestMonth) return null;

  // `timeZone: 'UTC'` because these are activity timestamps, which hold the watch's
  // LOCAL wall clock stored as a timestamptz (Convention A, see lib/utils.ts).
  // Formatting without it adds the browser's offset to a value that is already
  // local, so a PR set on a 22:30 run displayed as the following day. The feed
  // already passes it; this card and the profile did not.
  const fmtDate = (iso: string | null) =>
    iso
      ? new Date(iso).toLocaleDateString(locale === 'he' ? 'he-IL' : 'en-GB', {
          day: 'numeric',
          month: 'short',
          year: '2-digit',
          timeZone: 'UTC',
        })
      : '';

  /**
   * Where a bucket time actually came from, in the athlete's own numbers.
   *
   * Reported as a bug twice: a runner sees "HM 1:23:53" here, compares it with the
   * chip time on his medal, and the card looks wrong. It isn't — it is his watch's
   * 21.21 km in 1:24:20, scaled down to the 21.097 km the bucket is defined as. The
   * two numbers can't agree, because a GPS trace of a race is never exactly the
   * measured course, and nothing in this app has access to an official result.
   *
   * So the honest fix is to show the working rather than to keep a number that reads
   * as a mistake. Returns null when there is nothing to explain — a run that was
   * genuinely within 0.5% of the bucket distance needs no footnote.
   */
  const provenance = (b: DistanceBest): ReactNode => {
    if (b.seconds == null) return null;
    if (b.fromSegment) return t('fromSegment');
    const src = b.sourceMeters;
    if (!src || Math.abs(src - b.meters) / b.meters < 0.005) return null;
    // The raw duration, recovered from the scaling that produced `seconds`. Shown
    // rather than the ratio because "21.21 km in 1:24:20" is a thing the athlete can
    // find in his own activity list; "+0.5%" is not. Each number gets its own <bdi>
    // so the RTL run around them can't reorder the pair.
    const rawSeconds = Math.round(b.seconds * (src / b.meters));
    return t.rich('watchMeasured', {
      km: (src / 1000).toFixed(2),
      time: formatTime(rawSeconds),
      n: (chunks) => <bdi dir="ltr">{chunks}</bdi>,
    });
  };

  return (
    <div className="rounded-card bg-card/80 border border-page/50 p-5">
      <div className="flex items-center gap-2 mb-4">
        <Zap className="h-4 w-4 text-brand-600" />
        <h2 className="text-sm font-semibold text-ink-700 uppercase tracking-wider">{t('title')}</h2>
      </div>
      <div className="space-y-2">
        {achieved.map((b) => {
          const note = provenance(b);
          return (
          <div key={b.key}>
          <RecordRow activityId={b.activityId}>
            <span className="shrink-0 w-11 text-center text-2xs font-black uppercase tracking-wide text-brand-600 bg-brand-600/20 rounded-lg py-2">
              {b.key === 'hm' ? t('badgeHalf') : b.key === 'fm' ? t('badgeMarathon') : distance(b)}
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-ink-700">{distance(b)}</div>
              {b.date && (
                <div className="text-xs text-ink-400 truncate" dir="auto">
                  {fmtDate(b.date)}{b.activityName ? ` · ${b.activityName}` : ''}
                </div>
              )}
              {/* Deliberately NOT `truncate` like the date line above it: this text
                  is a sentence, and clipping it drops the time on the end — which is
                  the only part anyone reads it for. Two lines is fine. */}
              {note && <div className="text-2xs text-ink-400/80 leading-snug">{note}</div>}
            </div>
            <div className="text-lg font-black text-ink-700 tabular-nums shrink-0">{formatTime(b.seconds!)}</div>
          </RecordRow>
          <ApprovalMark approval={approvals[b.key]} className="px-3 pt-1" />
          </div>
          );
        })}
        {longest && (
          <RecordRow activityId={longest.activityId}>
            <span className="shrink-0 w-11 text-center text-2xs font-black uppercase tracking-wide text-accent-900 bg-accent-600/20 rounded-lg py-2">
              {t('badgeLongest')}
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-ink-700">{t('longestRun')}</div>
              {longest.date && (
                <div className="text-xs text-ink-400 truncate" dir="auto">
                  {fmtDate(longest.date)}{longest.activityName ? ` · ${longest.activityName}` : ''}
                </div>
              )}
            </div>
            <div className="text-lg font-black text-ink-700 tabular-nums shrink-0">{t('km', { km: String(longest.km) })}</div>
          </RecordRow>
        )}
        {bestMonth && (
          <div className={ROW}>
            <span className="shrink-0 w-11 text-center text-2xs font-black uppercase tracking-wide text-band-3-ink bg-band-3/20 rounded-lg py-2">
              {t('badgeVolume')}
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-ink-700">{t('bestMonth')}</div>
              <div className="text-xs text-ink-400 truncate">
                {t('bestMonthDate', { month: t(`months.${MONTH_KEYS[bestMonth.month]}`), year: String(bestMonth.year) })}
              </div>
            </div>
            <div className="text-lg font-black text-ink-700 tabular-nums shrink-0">{t('km', { km: String(bestMonth.km) })}</div>
          </div>
        )}
      </div>
      <p className="mt-3 text-2xs text-ink-400 leading-relaxed">
        {t('footnote')}
      </p>
    </div>
  );
}
