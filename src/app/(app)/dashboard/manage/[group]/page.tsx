'use client';

import { use } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { ChevronRight } from 'lucide-react';
import { InsetRow, InsetSection } from '@/components/ui';
import { MANAGE_GROUPS, shownItems } from '@/lib/admin/manage-groups';
import { placeText } from '@/lib/search/places-en';
import { useApi } from '@/lib/api';
import { mayWriteClubPlan } from '@/lib/auth/roles';
import { useFeatures } from '@/lib/features/use-feature';

/** One of ניהול's grouped rows, opened: the places it holds (lib/admin/manage-groups). */
export default function ManageGroupPage({ params }: { params: Promise<{ group: string }> }) {
  const t = useTranslations('nav');
  const locale = useLocale();
  const { group } = use(params);
  const features = useFeatures();
  const { data: me } = useApi<{ role?: string; roles?: string[]; isSuper?: boolean }>('/api/auth/me');
  const g = MANAGE_GROUPS.find((x) => x.key === group);
  return (
    <div className="pb-8" dir="rtl">
      <Link href="/dashboard/coach-tools" className="inline-flex min-h-[44px] items-center gap-1 px-1 text-[16px] text-brand-600">
        <ChevronRight className="h-4 w-4" />{t('coachTools')}
      </Link>
      <h1 className="px-1 pb-4 text-[30px] font-black tracking-tight text-ink-700">{g ? placeText(locale, g.title) : t('coachTools')}</h1>
      {g && (
        <InsetSection>
          {shownItems(g, features, mayWriteClubPlan(me && { ...me, isSuperUser: me.isSuper })).map((i) => <InsetRow key={i.href} label={placeText(locale, i.label)} tag={i.feature ? t('newItem') : undefined} sublabel={i.sub && placeText(locale, i.sub)} href={i.href} />)}
        </InsetSection>
      )}
    </div>
  );
}
