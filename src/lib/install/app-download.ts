'use client';

import { useEffect, useState } from 'react';

/** The same two places the approval mail may send a person to (lib/onboarding/app-link.ts). */
const DOWNLOAD_HOSTS = ['testflight.apple.com', 'apps.apple.com'];

export function downloadLink(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && DOWNLOAD_HOSTS.includes(url.hostname) ? url.toString() : null;
  } catch { return null; }
}

/**
 * Where the iPhone app is downloaded from: `updateUrl` of GET /api/config, which comes from the app
 * setting `native_min_version`. undefined until it answers, null with no link and on any failure, so
 * a button drawn from it appears by itself once the link is open and is never a dead one.
 */
export function useAppDownload(wanted = true): string | null | undefined {
  const [link, setLink] = useState<string | null>();
  useEffect(() => {
    if (!wanted) return;
    let gone = false;
    fetch('/api/config')
      .then((res) => (res.ok ? res.json() : null))
      .then((config) => { if (!gone) setLink(downloadLink(config?.updateUrl)); })
      .catch(() => { if (!gone) setLink(null); });
    return () => { gone = true; };
  }, [wanted]);
  return wanted ? link : null;
}
