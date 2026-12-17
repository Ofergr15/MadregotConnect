'use client';

import { useLocale, useTranslations } from 'next-intl';
import { CrashScreen, type CrashCopy } from '@/components/CrashScreen';

/**
 * `CrashScreen` with its copy from messages/ (`crashScreen.*`), for the error
 * boundaries that sit INSIDE the root layout's `NextIntlClientProvider` —
 * `app/error.tsx` and `app/(app)/error.tsx`. `global-error.tsx` sits above the
 * provider and must keep rendering `CrashScreen` directly, which falls back to the
 * inline Hebrew.
 */
export function LocalizedCrashScreen(props: Omit<Parameters<typeof CrashScreen>[0], 'copy' | 'dir'>) {
  const t = useTranslations('crashScreen');
  const locale = useLocale();
  const copy: CrashCopy = {
    staleTitle: t('staleTitle'),
    staleBody: t('staleBody'),
    title: t('title'),
    body: t('body'),
    retry: t('retry'),
    reload: t('reload'),
    reloading: t('reloading'),
    home: t('home'),
  };
  return <CrashScreen {...props} copy={copy} dir={locale === 'he' ? 'rtl' : 'ltr'} />;
}
