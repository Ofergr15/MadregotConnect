'use client';

import { Trophy } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { InsetRow } from '@/components/ui';
import { useFeature } from '@/lib/features/use-feature';

/** ניהול's door to the results that wait for an admin (item 135). For an admin's page only; nothing while `club_result_approval` is off or not read. */
export function ResultApprovalsRow() {
  const t = useTranslations('controlRoom');
  if (!useFeature('club_result_approval')) return null;
  return <InsetRow icon={Trophy} iconBg="bg-band-2" label={t('resultApprovals')} sublabel={t('resultApprovalsHint')} href="/dashboard/result-approvals" />;
}
