'use client';

import { useTranslations } from 'next-intl';
import { useFeature } from '@/lib/features/use-feature';

/** After a request to delete the account was sent (`self_delete_form_note`). The same for everybody: nothing is asked about a form. */
export function DeleteFormNote() {
  const t = useTranslations('profile');
  return useFeature('self_delete_form_note') ? <p className="text-sm leading-relaxed text-ink-500">{t('deleteFormNote')}</p> : null;
}
