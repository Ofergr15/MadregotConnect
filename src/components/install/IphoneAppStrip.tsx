'use client';

import { useEffect, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useAppDownload } from '@/lib/install/app-download';
import { isIosDevice } from '@/lib/pwa';

const HIDE_KEY = 'mc-iphone-app-strip-hidden-until';
const DAY = 24 * 3600 * 1000;

/**
 * For a member who uses the website on an iPhone, in the browser or from the home screen: the real app
 * can be downloaded. Nothing while there is no link (lib/install/app-download). "×" hides it for a
 * week, a tap on the download for a month.
 */
export function IphoneAppStrip() {
  const t = useTranslations('install');
  const [show, setShow] = useState(false);
  useEffect(() => {
    let until = 0;
    try { until = Number(localStorage.getItem(HIDE_KEY) || 0); } catch { /* private mode */ }
    setShow(isIosDevice() && until <= Date.now());
  }, []);
  const link = useAppDownload(show);
  if (!show || !link) return null;
  const hideFor = (days: number) => {
    try { localStorage.setItem(HIDE_KEY, String(Date.now() + days * DAY)); } catch { /* ignore */ }
  };
  return (
    <div className="mx-auto mb-3 flex max-w-xl items-center gap-2 rounded-[20px] bg-card ps-4" data-testid="iphone-app-strip">
      <Smartphone aria-hidden className="h-5 w-5 shrink-0 text-ink-700" />
      <p className="min-w-0 flex-1 text-[15px] font-bold text-ink-700">{t('iphoneAppTitle')}</p>
      <a href={link} onClick={() => hideFor(30)} className="flex min-h-[52px] items-center px-2 text-[15px] font-bold text-brand-600">
        {t('iphoneAppGet')}
      </a>
      <button type="button" onClick={() => { hideFor(7); setShow(false); }} aria-label={t('stripHide')} className="min-h-[52px] min-w-[44px] text-lg text-ink-500">×</button>
    </div>
  );
}
