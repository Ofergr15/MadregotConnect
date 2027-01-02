'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { isIosDevice, isStandalone } from '@/lib/pwa';
import { nativeAppHref } from '@/lib/open-in-app';

/**
 * n3 (22.12, Patrick on 46.3: "the mail link opens the browser, not the app"): on an iPhone, outside the home-screen
 * web app, a mail-link page also offers to open the same screen in the native app (madregot://). Only when the club
 * switch `open_in_app_link` is on (GET /api/features/public, default off): most members have no native app yet, and
 * a button to an app they don't have would be a dead end. Without the app, they simply carry on here.
 *
 * Hardcoded Hebrew like /open: the mail-link pages have no locale switcher.
 */
export function OpenInAppLink({ path }: { path?: string }) {
  const pathname = usePathname();
  const [on, setOn] = useState(false);

  useEffect(() => {
    if (!isIosDevice() || isStandalone()) return;
    let live = true;
    fetch('/api/features/public')
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { features?: Record<string, boolean> } | null) => { if (live) setOn(j?.features?.open_in_app_link === true); })
      .catch(() => { /* off */ });
    return () => { live = false; };
  }, []);

  if (!on) return null;
  return (
    <div dir="rtl" lang="he" className="mx-auto w-full max-w-sm px-4 pt-4" data-testid="open-in-app-link">
      <div className="rounded-[20px] bg-white p-4 text-center">
        <a
          href={nativeAppHref(path ?? pathname)}
          className="inline-flex min-h-[56px] w-full items-center justify-center rounded-[18px] bg-ink-900 px-5 text-[17px] font-bold text-white"
        >
          פתיחה באפליקציה של מדרגות
        </a>
        <p className="mt-2 text-[13px] text-[#55555B]">
          לאפליקציה לאייפון (בבטא, דרך TestFlight). אם היא לא מותקנת, ממשיכים כאן בדפדפן.
        </p>
      </div>
    </div>
  );
}
