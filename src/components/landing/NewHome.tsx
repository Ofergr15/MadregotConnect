'use client';

import { useTranslations } from 'next-intl';
import { LocaleSwitcher } from '@/components/LocaleSwitcher';
import { LandingSections } from './LandingSections';

// The home page owns signing in; this page only sends members there.
const SIGN_IN_HREF = '/?signin=1';

export function NewHome() {
  const t = useTranslations('landing');
  return (
    <div className="min-h-screen bg-page text-ink-900">
      <header className="relative flex min-h-[88svh] flex-col justify-between overflow-hidden bg-black text-white">
        <img src="/images/hero-running.jpg" alt={t('heroAlt')} fetchPriority="high" className="absolute inset-0 h-full w-full object-cover" />
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-black/40" aria-hidden="true" />
        <nav className="relative safe-top safe-inline-start safe-inline-end">
          <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-2 px-4 sm:px-6">
            <div className="flex items-center gap-2.5">
              <img src="/images/logo-white.png" alt="" className="h-8 w-8 object-contain" />
              <span className="text-base font-black">{t('madregot')}</span>
            </div>
            <div className="flex items-center gap-1.5 text-ink-900">
              <LocaleSwitcher />
              <a href={SIGN_IN_HREF} className="inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-pill bg-card px-5 text-sm font-bold text-ink-900 transition active:scale-[0.98]">
                {t('signIn')}
              </a>
            </div>
          </div>
        </nav>
        <div className="relative px-5 pb-10 text-center sm:pb-16">
          <img src="/images/wordmark-white.png" alt={t('madregot')} className="mx-auto w-full max-w-sm" />
          <h1 dir="ltr" className="mt-3 text-lg font-light uppercase tracking-[0.2em] sm:text-2xl">
            Train like professionals.<br />Live real life.
          </h1>
        </div>
      </header>

      <nav aria-label={t('madregot')} className="sticky top-0 z-10 border-b border-ink-900 bg-page">
        <ul className="mx-auto flex max-w-5xl justify-between px-5 sm:justify-start sm:gap-8 sm:px-8">
          {([['pro', 'navPro'], ['academy', 'navAcademy'], ['app', 'navApp'], ['partners', 'navPartners']] as const).map(([id, label]) => (
            <li key={id}>
              <a href={`#${id}`} className="flex min-h-12 items-center px-1 text-base font-bold active:text-brand-600">{t(label)}</a>
            </li>
          ))}
        </ul>
      </nav>

      <main>
        <LandingSections />
        <section className="flex flex-col items-center gap-2 bg-black px-4 py-14 text-center text-white">
          <h2 className="text-3xl font-normal sm:text-5xl">{t('readyToRun')}</h2>
          <a href="#tracks" className="mt-2 flex min-h-[52px] w-full max-w-xs items-center justify-center rounded-pill bg-brand-600 px-7 font-bold active:scale-[0.98]">
            {t('chooseTrack')}
          </a>
          <a href={SIGN_IN_HREF} className="inline-flex min-h-11 items-center px-2 text-sm font-bold underline underline-offset-2">
            {t('alreadyMember')}
          </a>
        </section>
      </main>
    </div>
  );
}
