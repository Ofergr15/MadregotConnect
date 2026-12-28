'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

/** The U21 track on the registration page while `u21_contact_only` is on. The words are the owner's (28.12), as he wrote them. */
export function U21ContactCard({ className }: { className?: string }) {
  const t = useTranslations('u21Contact');
  return (
    <section aria-label="U21" className={cn('px-5 py-10', className)} data-testid="u21-contact-card">
      <div className="mx-auto w-full max-w-md rounded-2xl bg-white p-5 shadow-sm">
        <h2 className="text-xl font-bold text-ink-900">U21</h2>
        <p className="mt-1 text-sm text-ink-700">{t('trackWho')}</p>
        <ul className="mt-3 list-disc space-y-1 ps-5 text-sm text-ink-900">
          <li>{t('trackPlan')}</li>
          <li>{t('trackCoach')}</li>
          <li>{t('trackClub')}</li>
        </ul>
        <p className="mt-3 text-sm text-ink-700">{t('manual')}</p>
        <Link href="/u21" className="mt-4 flex min-h-[48px] items-center justify-center rounded-full bg-ink-900 px-5 font-bold text-white">{t('leaveDetails')}</Link>
      </div>
    </section>
  );
}
