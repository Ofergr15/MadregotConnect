'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { OpenInAppLink } from '@/components/install/OpenInAppLink';
import { OLD_PLANNER } from '@/lib/web-admin/planner-door';

/** The old planner's address on a narrow screen, once it is closed. `inApp`: the app builds the week for this person; without it only the computer is named. */
export function PlannerClosed({ inApp }: { inApp: boolean }) {
  const t = useTranslations('webAdmin.week.closed');
  return (
    <section className="mx-auto max-w-md space-y-3 px-4 py-10 text-center">
      <h1 className="text-xl font-bold text-ink-900">{t('title')}</h1>
      <p className="text-base text-ink-700">{t(inApp ? 'textApp' : 'text')}</p>
      {inApp && <OpenInAppLink path={OLD_PLANNER} />}
      <Link href="/dashboard" className="inline-flex min-h-11 items-center font-bold text-brand underline">{t('home')}</Link>
    </section>
  );
}
