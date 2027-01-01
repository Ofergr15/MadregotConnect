'use client';

import { rememberReturnTo } from '@/lib/auth/return-to';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { Spinner } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useFeature } from '@/lib/features/use-feature';
import { ADMIN_BASE, ADMIN_JOBS } from './nav';

type Access = 'checking' | 'ok' | 'signedOut' | 'staffOnly' | 'notFound' | 'error';

/**
 * Desktop shell: side nav (RTL, so it sits on the right) + content. Nothing of the panel
 * renders until GET /api/admin/web-admin/access answers 200 — staff (JWT) and flag web_admin.
 * The door is only a door: every screen calls its own existing route, which keeps its own gate.
 */
export function AdminShell({ children }: { children: React.ReactNode }) {
  const t = useTranslations('webAdmin');
  const path = usePathname();
  const [access, setAccess] = useState<Access>('checking');
  const fromSite = useFeature('web_plan_table'); // the site's own links lead here, so there is a way back to it

  const check = useCallback(async () => {
    setAccess('checking');
    try {
      const res = await fetch('/api/admin/web-admin/access', { headers: await bearerHeaders(false), cache: 'no-store' });
      setAccess(res.ok ? 'ok' : res.status === 401 ? 'signedOut' : res.status === 403 ? 'staffOnly' : res.status === 404 ? 'notFound' : 'error');
    } catch {
      setAccess('error');
    }
  }, []);
  useEffect(() => { void check(); }, [check]);

  if (access !== 'ok') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-page p-8">
        <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-card bg-card p-10 text-center">
          {access === 'checking' ? (
            <>
              <Spinner />
              <p className="text-ink-500">{t('checking')}</p>
            </>
          ) : (
            <>
              <p className="text-lg text-ink-900">{t(access)}</p>
              {access === 'signedOut' && <Button asChild><Link href="/login" onClick={() => rememberReturnTo(window.location.pathname + window.location.search)}>{t('signIn')}</Link></Button>}
              {access === 'error' && <Button onClick={() => void check()}>{t('retry')}</Button>}
            </>
          )}
        </div>
      </div>
    );
  }

  const item = (href: string, label: string, active: boolean, ready = true) => ready ? (
    <Link key={href} href={href} aria-current={active ? 'page' : undefined}
      className={cn('block rounded-pill px-4 py-2 text-sm', active ? 'bg-ink-900 text-white font-bold' : 'text-ink-700 hover:bg-page')}>
      {label}
    </Link>
  ) : (
    <span key={href} aria-disabled="true" className="flex items-center justify-between gap-2 rounded-pill px-4 py-2 text-sm text-ink-400">
      <span className="min-w-0">{label}</span>
      <span className="shrink-0 whitespace-nowrap rounded-pill border border-ink-300 px-2 text-2xs">{t('soon')}</span>
    </span>
  );

  return (
    <div className="flex min-h-screen bg-page text-ink-900">
      <aside className="sticky top-0 flex h-screen w-64 shrink-0 flex-col gap-1 border-e border-ink-300/60 bg-card p-4">
        <Link href={ADMIN_BASE} className="mb-4 px-4 text-xl font-bold text-brand">{t('title')}</Link>
        {item(ADMIN_BASE, t('nav.home'), path === ADMIN_BASE)}
        {ADMIN_JOBS.map((j) => item(j.href, t(`nav.${j.key}`), path?.startsWith(j.href) ?? false, j.ready))}
        {fromSite && <Link href="/dashboard" className="mt-auto rounded-pill px-4 py-3 text-sm text-ink-700 hover:bg-page">{t('back')}</Link>}
      </aside>
      <main className="min-w-0 flex-1 p-8">{children}</main>
    </div>
  );
}
