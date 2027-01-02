'use client';

// תובנות (mockup "יאיר · אימונים" › תובנות): the charts, drawn with the club-numbers chart kit
// (components/club-numbers/charts). Weekly km by pack and runners per week come from
// /api/coach/volume; group-practice confirmations from /api/attendance?calendar=1.

import { useTranslations } from 'next-intl';
import { addDaysToDateStr, israelToday, GROUP_INK_HEX } from '@/lib/utils';
import { useApi } from '@/lib/api';
import { LoadError } from '@/components/ui';
import { Columns, CountColumns, Legend, WeekLines } from '@/components/club-numbers/charts';
import { HE_DAY_NAMES, packSeries, shortDay } from '@/lib/coach-space/model';
import { B, Card, CardHead, Loading, ScreenHeader, usePeople, useVolume } from './shared';

// Pack A/B/C are groups 1/2/3, so they take the club's group colours (resolveGroup's
// GROUP_HEX). This used to be its own palette with A orange and C green, the reverse
// of every other screen.
export const PACK_COLORS = { A: GROUP_INK_HEX[0], B: GROUP_INK_HEX[1], C: GROUP_INK_HEX[2], D: GROUP_INK_HEX[3] };
const PRACTICES_SHOWN = 12;

export function CoachInsights() {
  const t = useTranslations('coachSpaceInsights');
  const people = usePeople();
  const volume = useVolume(10);
  const today = people.data?.today ?? israelToday();
  const from = addDaysToDateStr(today, -70);
  const cal = useApi<{ days: Record<string, { going: number; notGoing: number; total: number }> }>(`/api/attendance?calendar=1&from=${from}&to=${today}`);

  if (!volume.data) return <><ScreenHeader title={t('title')} />{volume.error ? <LoadError onRetry={() => { void volume.mutate(); }} /> : <Loading />}</>;

  const weeks = volume.data.weeks;
  const rows = volume.data.athletes;
  const series = packSeries(rows, weeks.length);
  // The fourth pack only once somebody in it ran.
  const packs = (['A', 'B', 'C', 'D'] as const).filter((k) => k !== 'D' || series.D.some((v) => v > 0));
  const total = Math.round(rows.reduce((s, r) => s + r.series.reduce((a, b) => a + b, 0), 0));
  const active = weeks.map((_, i) => rows.filter((r) => (r.series[i] ?? 0) > 0).length);
  const practices = Object.entries(cal.data?.days ?? {}).sort(([a], [b]) => a.localeCompare(b)).slice(-PRACTICES_SHOWN);
  const avgGoing = practices.length ? Math.round(practices.reduce((s, [, d]) => s + d.going, 0) / practices.length) : 0;
  const bold = (c: React.ReactNode) => <B>{c}</B>;

  return (
    <>
      <ScreenHeader title={t('title')} />

      <Card>
        <CardHead title={t('kmByPack')} side={<>{t.rich('kmTotal', { total: total.toLocaleString('en-US'), weeks: weeks.length, b: bold })}</>} />
        <WeekLines weeks={weeks} series={packs.map((k) => ({ label: k, color: PACK_COLORS[k], values: series[k] }))} height={170} />
        <Legend items={packs.map((k) => ({ label: t('pack', { pack: k }), color: PACK_COLORS[k] }))} />
      </Card>

      <Card>
        <CardHead title={t('activeTitle')} side={<>{t.rich('outOf', { n: rows.length, b: bold })}</>} />
        <CountColumns weeks={weeks} values={active} color="#1525FF" track="#EEF0FF" lead={10} />
        <p className="mt-2 text-[12px] text-ink-400">{t('activeNote')}</p>
      </Card>

      <Card>
        <CardHead title={t('rsvpTitle')} side={practices.length ? <>{t.rich('average', { n: avgGoing, b: bold })}</> : undefined} />
        {!cal.data ? <div className="h-28 animate-pulse rounded-[14px] bg-page" />
          : practices.length === 0 ? <p className="text-[14px] text-ink-400">{t('rsvpEmpty')}</p>
            : (
              <>
                <Columns values={practices.map(([, d]) => d.going)} labels={practices.map(([d]) => shortDay(d))} height={130} showValues={practices.map((_, i) => i)} />
                <p className="mt-2 text-[12px] text-ink-400">
                  {[...new Set(practices.map(([d]) => HE_DAY_NAMES[new Date(`${d}T12:00:00`).getDay()]))].join(' · ')} · {t('rsvpNote')}
                </p>
              </>
            )}
      </Card>
    </>
  );
}
