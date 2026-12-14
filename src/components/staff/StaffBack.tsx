'use client';

import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';

/** "‹ כלי צוות" — every round-9 staff page drills back to the one hub (Ofer: one place you drill into, not many windows). */
export function StaffBack({ href = '/dashboard/manage/staff' }: { href?: string }) {
  const t = useTranslations('staffHub');
  return (
    <Link href={href} className="inline-flex min-h-[44px] items-center gap-1 px-1 text-[16px] text-brand-600">
      <ChevronRight className="h-4 w-4" aria-hidden />{t('back')}
    </Link>
  );
}
