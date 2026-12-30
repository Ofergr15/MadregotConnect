'use client';

import { useState, useEffect } from 'react';
import { Globe } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { apiHeaders } from '@/lib/api';

function getLocaleFromCookie(): string {
  const match = document.cookie.match(/NEXT_LOCALE=([^;]+)/);
  return match?.[1] || 'he';
}

/** `onPhoto` draws it for a dark picture, where the grey-on-light default cannot be read. */
export function LocaleSwitcher({ onPhoto = false }: { onPhoto?: boolean }) {
  // The labels name the OTHER language, in that language, so each catalogue
  // holds the opposite one ("EN" in he.json, the Hebrew in en.json). The rendered
  // locale is the same NEXT_LOCALE cookie read below (src/i18n/request.ts).
  const t = useTranslations('locale');
  const [locale, setLocaleState] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    setLocaleState(getLocaleFromCookie());
  }, []);

  if (!locale) return null;

  const switchLocale = async () => {
    const newLocale = locale === 'he' ? 'en' : 'he';
    setSwitching(true);
    try {
      // The app's language is this cookie; the NOTIFICATION language is a saved
      // athlete preference, because the crons and sync jobs that send almost
      // every push have no request and therefore no cookie (see
      // src/lib/notifications/locale.ts). Writing only the cookie here is what
      // left an athlete with an English app and Hebrew pushes — the exact split
      // the Settings language row exists to prevent, but reachable in one tap
      // from the header, which bypassed it entirely.
      //
      // Awaited before the reload below, which would otherwise abandon the
      // request mid-flight. Best-effort though: unlike the Settings row this
      // button has nowhere to report an error, it also renders on the public
      // landing page where there is no athlete to save anything for, and the
      // route answers 501 until migration 038 is applied — none of which should
      // block someone from reading the app in their own language.
      const athleteId = localStorage.getItem('athlete_id');
      if (athleteId) {
        await fetch('/api/athletes/notification-prefs', {
          method: 'PUT',
          headers: await apiHeaders(true),
          body: JSON.stringify({ athleteId, language: newLocale }),
        }).catch(() => {});
      }
    } finally {
      document.cookie = `NEXT_LOCALE=${newLocale};path=/;max-age=${60 * 60 * 24 * 365}`;
      window.location.reload();
    }
  };

  return (
    <button
      onClick={switchLocale}
      disabled={switching}
      // `min-h-[44px]`, not `py-1.5`: the padding drew a 28px-tall pill, well under
      // Apple's 44px floor, and this is the control a Hebrew-first app offers an
      // English reader in the top corner of the landing page — a target they miss
      // is a target they conclude does not work.
      className={`flex min-h-[44px] items-center gap-1.5 px-3 text-xs font-bold border transition-colors disabled:opacity-50 ${onPhoto ? 'rounded-pill border-white/60 bg-black/50 text-white active:bg-black/70' : 'rounded-lg border-ink-300 text-ink-500 hover:text-ink-900 hover:border-ink-300'}`}
      title={t('switchTitle')}
    >
      <Globe className="h-3.5 w-3.5" />
      {t('switchLabel')}
    </button>
  );
}
