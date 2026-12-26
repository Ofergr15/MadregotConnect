'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ApproveRefusal } from '@/lib/academy/approve-refusal';

/** Why an approval was refused, inside the line where the screen says that it failed. */
export function ApproveRefused({ refusal }: { refusal: ApproveRefusal }) {
  const t = useTranslations('entryQueue');
  if (refusal.kind === 'said') return <span dir="auto">{refusal.text}</span>;
  return (
    <span>
      {t('twoAddresses')}{' '}
      <Link href="/dashboard/academy?tab=funnel" className="inline-block py-1 underline">{t('twoAddressesLink')}</Link>
    </span>
  );
}
