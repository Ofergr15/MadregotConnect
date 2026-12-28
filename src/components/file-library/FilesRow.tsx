'use client';

import { FolderOpen } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { InsetRow } from '@/components/ui';
import { useFeature } from '@/lib/features/use-feature';

/** ניהול's door to the file library (item 136). For an admin's page only; nothing while `file_library` is off or not read. */
export function FilesRow() {
  const t = useTranslations('fileLibrary');
  if (!useFeature('file_library')) return null;
  return <InsetRow icon={FolderOpen} iconBg="bg-ink-400" label={t('title')} sublabel={t('rowHint')} href="/dashboard/files" />;
}
