'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { apiHeaders } from '@/lib/api';
import { downloadLink } from '@/lib/install/app-download';
import { appOfferAway, putAppOfferAway } from '@/lib/install/app-offer';
import { isIosDevice } from '@/lib/pwa';
import { IphoneAppStep } from '@/components/setup/SetupGate';

/** The offer stands on the two first screens only, never above a workout, a chat or a profile. */
const SCREENS = ['/feed', '/dashboard'];

/**
 * For an approved member who uses the website on an iPhone and does not have the app yet: one card on the first screen,
 * which opens the written steps (the same screen a new member gets). Who gets it is the server's answer
 * (GET /api/setup?app=1). "×" and "ממשיכים בדפדפן" put it away for a week.
 */
export function IphoneAppStrip() {
  const t = useTranslations('install');
  const pathname = usePathname();
  const here = SCREENS.includes(pathname ?? '');
  const [link, setLink] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!here || !isIosDevice() || appOfferAway()) return;
    let gone = false;
    void (async () => {
      const res = await fetch('/api/setup?app=1', { headers: await apiHeaders() });
      const answer = res.ok ? ((await res.json()) as { link?: unknown }) : null;
      if (!gone) setLink(downloadLink(answer?.link));
    })().catch(() => { /* nothing is offered */ });
    return () => { gone = true; };
  }, [here]);
  if (!here || !link) return null;
  const away = () => { putAppOfferAway(); setOpen(false); setLink(null); };
  if (open) return <IphoneAppStep link={link} onSkip={away} member />;
  return (
    <div className="mx-auto mb-4 flex max-w-xl items-center gap-3 rounded-[20px] bg-card py-3 pe-1 ps-3.5" data-testid="iphone-app-strip">
      {/* eslint-disable-next-line @next/next/no-img-element -- the app's own icon, as it sits on the phone */}
      <img src="/images/icon-192.png" alt="" className="h-11 w-11 shrink-0 rounded-[11px]" />
      <p className="min-w-0 flex-1 text-[16px] font-bold leading-snug text-ink-900">{t('iphoneAppTitle')}</p>
      <button type="button" onClick={() => setOpen(true)} className="flex min-h-[44px] shrink-0 items-center rounded-[14px] bg-ink-900 px-4 text-[15px] font-bold text-white">
        {t('iphoneAppGet')}
      </button>
      <button type="button" onClick={away} aria-label={t('stripHide')} className="min-h-[44px] w-10 shrink-0 text-xl text-ink-500">×</button>
    </div>
  );
}
