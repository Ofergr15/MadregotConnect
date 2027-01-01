'use client';

import Image from 'next/image';
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { signOutEverywhere } from '@/lib/auth/sign-out';
import { cn } from '@/lib/utils';
import { FOCUS, PRIMARY } from '@/components/join/door';

/**
 * A sign-in or personal link opened where somebody is signed in already: stay, or go in as the
 * other person, with no search for the sign-out button. `linkOf`: whose link it is, when known.
 * `next`: where the other person's sign-in goes on, loaded anew so nothing of this account stays.
 */
export function AccountChoice({ name, linkOf, next, onStay }: { name: string; linkOf?: string; next: string; onStay: () => void }) {
  const t = useTranslations('accountChoice');
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const bdi = (c: React.ReactNode) => <bdi>{c}</bdi>;
  const other = async () => {
    setBusy(true);
    await signOutEverywhere().catch(() => {});
    window.location.replace(next);
  };
  return (
    <main dir={locale === 'he' ? 'rtl' : 'ltr'} className="min-h-viewport bg-[#F6F5F1] text-ink-900">
      <div className="mx-auto flex min-h-viewport w-full max-w-[520px] flex-col justify-center px-6 py-[max(24px,env(safe-area-inset-bottom))]">
        <Image src="/images/madregot-club-logo.png" alt="MADREGOT CLUB" width={168} height={44} className="mx-auto h-11 w-auto" />
        <h1 className="mt-6 text-center text-[30px] font-bold leading-[1.15] tracking-tight">{name ? t.rich('title', { name, bdi }) : t('titleNoName')}</h1>
        <p className="mt-2 text-center text-[17px] leading-normal text-[#55555B]">
          {linkOf && <>{t.rich('linkOf', { who: linkOf, bdi })} </>}{t('note')}
        </p>
        <button type="button" onClick={other} disabled={busy} className={cn(linkOf ? 'order-1 mt-6' : 'order-2 mt-3', linkOf ? PRIMARY : SECOND)}>
          <span>{linkOf ? t.rich('enterAs', { who: linkOf, bdi }) : t('otherAccount')}</span>
        </button>
        <button type="button" onClick={onStay} disabled={busy} className={cn(linkOf ? 'order-2 mt-3' : 'order-1 mt-6', linkOf ? SECOND : PRIMARY)}>
          <span>{name ? t.rich('stay', { name, bdi }) : t('stayNoName')}</span>
        </button>
      </div>
    </main>
  );
}

const SECOND = cn('flex min-h-[56px] w-full items-center justify-center rounded-[18px] border-[1.5px] border-[#1D1E26] bg-white px-5 text-[17px] font-bold text-ink-900 disabled:opacity-60', FOCUS);
