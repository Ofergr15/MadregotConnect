'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useFeatures } from '@/lib/features/use-feature';
import { oldPlannerFor, plannerGaps, type PlannerGap } from '@/lib/web-admin/planner-door';

/** One line: what the table does not do, and where it is done today. The old page is a link while it is open; closed, what only it had is said as it is. */
export function PlannerGaps({ week, hasComplex, closed }: { week: string; hasComplex: boolean; closed: boolean }) {
  const t = useTranslations('webAdmin.week.gaps');
  const { app, old } = plannerGaps(useFeatures(), hasComplex);
  // The app opens these two from the page of a week that is out.
  const name = (g: PlannerGap, inApp: boolean) => (inApp && (g === 'boards' || g === 'matches') ? t('onceOut', { what: t(g) }) : t(g));
  const list = (gaps: PlannerGap[], inApp = false) => gaps.map((g) => name(g, inApp)).join(', ');
  return (
    <p role="note" className="mt-3 text-sm text-ink-700">
      {app.length > 0 && <>{t('app', { list: list(app, true) })} </>}
      {old.length > 0 && (closed ? t('nowhere', { list: list(old) })
        : <>{t('old', { list: list(old) })} <Link href={oldPlannerFor(week)} className="font-bold text-brand underline">{t('open')}</Link></>)}
    </p>
  );
}
