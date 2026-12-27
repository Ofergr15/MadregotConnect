'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ADMIN_JOBS } from './nav';

/** The overview: the five jobs as cards; only the built ones open. */
export function AdminHome() {
  const t = useTranslations('webAdmin');
  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="text-2xl font-bold text-brand">{t('title')}</h1>
      <p className="mt-1 text-ink-500">{t('home.lead')}</p>
      <div className="mt-6 grid grid-cols-2 gap-4 xl:grid-cols-3">
        {ADMIN_JOBS.map((j) => (
          <div key={j.key} className="flex flex-col gap-2 rounded-card bg-card p-6">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-ink-900">{t(`nav.${j.key}`)}</h2>
              {!j.ready && <span className="shrink-0 whitespace-nowrap rounded-pill border border-ink-300 px-2 text-2xs text-ink-500">{t('soon')}</span>}
            </div>
            <p className="flex-1 text-sm text-ink-500">{t(`home.${j.key}`)}</p>
            {j.ready && <Link href={j.href} className="self-start rounded-2xl bg-brand-600 px-5 py-3 text-sm font-extrabold text-white hover:bg-brand-700">{t('home.open')}</Link>}
          </div>
        ))}
      </div>
    </div>
  );
}
