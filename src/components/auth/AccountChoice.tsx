'use client';

import Image from 'next/image';
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { signOutEverywhere } from '@/lib/auth/sign-out';
import { cn } from '@/lib/utils';
import { FOCUS, PRIMARY } from '@/components/join/door';

/** The photo on top and the logo under it, as on every page of the way in. */
function Page({ children }: { children: React.ReactNode }) {
  const locale = useLocale();
  return (
    <main dir={locale === 'he' ? 'rtl' : 'ltr'} className="min-h-viewport bg-[#F6F5F1] text-ink-900">
      <div className="mx-auto w-full max-w-[520px]">
        <div className="relative h-[calc(84px+env(safe-area-inset-top))] overflow-hidden">
          <Image src="/images/signup-stairs.jpg" alt="" fill priority sizes="520px" className="object-cover object-[50%_40%]" />
        </div>
        <div className="relative -mt-6 flex flex-col rounded-t-[28px] bg-[#F6F5F1] px-6 pb-[max(24px,env(safe-area-inset-bottom))] pt-[26px]">
          <Image src="/images/madregot-club-logo.png" alt="MADREGOT CLUB" width={168} height={44} className="mx-auto h-11 w-auto" />
          {children}
        </div>
      </div>
    </main>
  );
}

/**
 * A sign-in or personal link opened where somebody is signed in already: stay, or go in as the
 * other person, with no search for the sign-out button. `linkOf`: whose link it is, when known.
 * `next`: where the other person's sign-in goes on, loaded anew so nothing of this account stays.
 */
export function AccountChoice({ name, linkOf, next, onStay }: { name: string; linkOf?: string; next: string; onStay: () => void }) {
  const t = useTranslations('accountChoice');
  const [busy, setBusy] = useState(false);
  const bdi = (c: React.ReactNode) => <bdi>{c}</bdi>;
  const other = async () => {
    setBusy(true);
    await signOutEverywhere().catch(() => {});
    window.location.replace(next);
  };
  return (
    <Page>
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
    </Page>
  );
}

const SECOND = cn('flex min-h-[56px] w-full items-center justify-center rounded-[18px] border-[1.5px] border-[#1D1E26] bg-white px-5 text-[17px] font-bold text-ink-900 disabled:opacity-60', FOCUS);

/** The sign-up form opened where somebody is signed in: go on as them, or fill it for somebody else. Nobody is signed out. */
export function AlreadyIn({ name, onStay, onForm }: { name: string; onStay: () => void; onForm: () => void }) {
  const t = useTranslations('accountChoice');
  const bdi = (c: React.ReactNode) => <bdi>{c}</bdi>;
  return (
    <Page>
      <h1 className="mt-6 text-center text-[30px] font-bold leading-[1.15] tracking-tight">{name ? t.rich('title', { name, bdi }) : t('titleNoName')}</h1>
      <p className="mt-2 text-center text-[17px] leading-normal text-[#55555B]">{t('signupNote')}</p>
      <button type="button" onClick={onStay} className={cn('mt-6', PRIMARY)}><span>{name ? t.rich('stay', { name, bdi }) : t('stayNoName')}</span></button>
      <button type="button" onClick={onForm} className={cn('mt-3', SECOND)}>{t('signupForm')}</button>
    </Page>
  );
}
