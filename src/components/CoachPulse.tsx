'use client';

import { AlertTriangle, PartyPopper, Bell, Activity } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { formatTime } from '@/lib/academy/benchmark';
import { useApi } from '@/lib/api';
import { Card, LoadError, SkeletonCard } from '@/components/ui';
import { AthleteLink } from '@/components/AthleteLink';
import { usableAvatarUrl } from '@/lib/avatar-url';
import { SizedImg } from '@/components/SizedImg';
import { GROUP_NEUTRAL_HEX } from '@/lib/utils';

interface Attn {
  athleteId: string; name: string; avatarUrl: string | null; squad: string | null; squadColor: string | null;
  reasons: string[]; painTimes: number; painDetail: string | null; when: string;
}
interface Celeb {
  athleteId: string; name: string; avatarUrl: string | null; squadColor: string | null;
  kind: string; label: string; seconds: number; when: string;
}

// Coach Pulse — a coach-facing radar at the top of the coach dashboard: who needs
// attention (pain / wants-feedback / very hard) and who to celebrate (fresh PRs),
// from existing feedback + activity data. Staff-only; hidden when nothing to show.
interface PulseData { attention?: Attn[]; celebrate?: Celeb[]; }

const initials = (n: string) => (n.split(' ').map((x) => x[0]).join('').toUpperCase().slice(0, 2)) || '?';
// At module level on purpose: declared inside CoachPulse it was a new component type on
// every render, so React remounted each <img> and every face reloaded — the "flicker" on
// each background refresh (Ofer 10-23). Same rule in src/__tests__/noInnerComponents.test.ts.
function Avatar({ url, name }: { url: string | null; name: string }) {
  const src = usableAvatarUrl(url);
  return src ? <SizedImg src={src} px={32} alt="" className="w-8 h-8 rounded-full object-cover shrink-0" referrerPolicy="no-referrer" />
    : <span className="w-8 h-8 rounded-full bg-page flex items-center justify-center text-2xs font-bold text-ink-700 shrink-0">{initials(name)}</span>;
}

export function CoachPulse() {
  const t = useTranslations('coachPulse');
  const { data, error, mutate } = useApi<PulseData>('/api/coach/pulse?days=14');

  if (!data && error) return <LoadError className="mb-4" onRetry={() => { void mutate(); }} />;

  if (!data) return <SkeletonCard className="mb-4" />; // true first load → shaped skeleton

  const attention = data.attention || [];
  const celebrate = data.celebrate || [];

  if (attention.length === 0 && celebrate.length === 0) return null; // loaded but nothing to show → hide


  const reasonLabel = (a: Attn) => {
    const detail = a.painDetail ? ` · ${a.painDetail}` : '';
    if (a.painTimes >= 2) return `${t('painTimes', { n: a.painTimes })}${detail}`;
    if (a.reasons.includes('pain')) return `${t('pain')}${detail}`;
    if (a.reasons.includes('wants')) return t('wantsFeedback');
    return t('veryHard');
  };

  return (
    <Card variant="solid" className="mb-4" dir="rtl">
      <div className="flex items-center gap-2 mb-4">
        <Activity className="h-4 w-4 text-brand-600" />
        <h2 className="text-sm font-semibold text-ink-700 uppercase tracking-wider">{t('title')}</h2>
        <span className="ms-auto text-2xs text-ink-400">{t('window')}</span>
      </div>

      {attention.length > 0 && (
        <div className="mb-4">
          <div className="flex items-center gap-1.5 mb-2"><AlertTriangle className="h-3.5 w-3.5 text-band-3" /><span className="text-xs font-bold text-band-3-ink">{t('needsAttention')}</span></div>
          <div className="space-y-1.5">
            {/* Two links per row, side by side, where there used to be one around
                the whole thing. The row already went somewhere — the workout-feedback
                inbox, which is what a coach wants after reading "כאב ×2" — and that
                destination is worth keeping, but it meant that pressing a face here
                took you to a list instead of to the runner. Nesting a profile link
                inside the row link is not an option: an <a> inside an <a> is invalid
                markup and browsers un-nest it, so one of the two taps silently stops
                working. So the person (face + name) links to the person, and the
                reason line beside it keeps the route to the feedback. */}
            {attention.slice(0, 5).map((a) => (
              <div key={a.athleteId} className="flex items-center gap-3 bg-page/50 rounded-2xl p-2.5">
                {/* An 8px halo turns the 32px face into a 48px target (halos built
                    to exactly 44 measure 41.5). It stays inside the row's 10px
                    padding and 4px short of the name link across the 12px gap. */}
                <AthleteLink athleteId={a.athleteId} name={a.name} className="relative shrink-0 after:absolute after:-inset-2 after:content-['']">
                  <Avatar url={a.avatarUrl} name={a.name} />
                </AthleteLink>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    {/* Two stacked links in one row can't both be 44 without
                        doubling it, so both sit at the WCAG 2.5.8 floor of 24 (they
                        measured 20 and 16). The clipping lives on the inner <bdi>:
                        `truncate` on the link itself would clip its own box. */}
                    <AthleteLink
                      athleteId={a.athleteId}
                      name={a.name}
                      className="inline-flex min-h-[24px] min-w-0 items-center text-sm font-semibold text-ink-700 hover:underline"
                    >
                      <bdi className="truncate">{a.name}</bdi>
                    </AthleteLink>
                    {a.squad && <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: a.squadColor || GROUP_NEUTRAL_HEX }} />}
                  </div>
                  <Link
                    href="/dashboard/workout-feedback"
                    className="flex min-h-[24px] items-center text-xs text-band-3-ink rounded hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600"
                  >
                    {/* Two lines, not one: the pain detail ("כאב בגיד אכילס…") is
                        what the coach opens this for, and one line cut it at 215 of
                        250px on a 375 phone. */}
                    <span className="line-clamp-2">{reasonLabel(a)}</span>
                  </Link>
                </div>
                {a.reasons.includes('wants') && <Bell className="h-3.5 w-3.5 text-band-2-ink shrink-0" />}
              </div>
            ))}
          </div>
        </div>
      )}

      {celebrate.length > 0 && (
        <div>
          <div className="flex items-center gap-1.5 mb-2"><PartyPopper className="h-3.5 w-3.5 text-accent-600" /><span className="text-xs font-bold text-accent-900">{t('celebrate')}</span></div>
          <div className="space-y-1.5">
            {celebrate.slice(0, 5).map((c, i) => (
              <div key={`${c.athleteId}-${c.label}-${i}`} className="flex items-center gap-3 bg-page/50 rounded-2xl p-2.5">
                {/* Nothing else in a celebrate row is interactive, so the face and
                    the name (not the time on the far end, which is the datum being
                    read) carry the link straight to whoever just set the PR. */}
                <AthleteLink
                  athleteId={c.athleteId}
                  name={c.name}
                  // 44 tall inside the row's padding: -my-1 lends back the 8px it
                  // grows by, so the row stays the height it was (it measured 36).
                  className="-my-1 flex min-h-[44px] min-w-0 flex-1 items-center gap-3"
                >
                  <Avatar url={c.avatarUrl} name={c.name} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-ink-700 truncate" dir="auto">{c.name}</span>
                    <span className="block text-xs text-accent-900">{t('newRecord', { label: c.label })}</span>
                  </span>
                </AthleteLink>
                <span className="text-sm font-black text-ink-700 tabular-nums shrink-0">{formatTime(c.seconds)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}
