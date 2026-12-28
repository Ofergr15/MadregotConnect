'use client';

import { Handshake } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { InsetRow } from '@/components/ui';
import { useFeature } from '@/lib/features/use-feature';

/** ניהול's door to the sponsors (item 138). For an admin's page only; nothing while `club_sponsors` is off or not read. */
export function SponsorsRow() {
  const t = useTranslations('clubSponsors');
  if (!useFeature('club_sponsors')) return null;
  return <InsetRow icon={Handshake} iconBg="bg-ink-400" label={t('title')} sublabel={t('rowHint')} href="/dashboard/sponsors" />;
}
