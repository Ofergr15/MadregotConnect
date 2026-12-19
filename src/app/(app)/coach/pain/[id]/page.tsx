'use client';

import { use, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { apiHeaders } from '@/lib/api';
import { coachPainDestination } from '@/lib/feedback/coach-pain-web';

/**
 * Q-103: a pain-report push opens /coach/pain/<id> (lib/feedback/pain-server.ts). The native app has
 * that screen; the PWA did not, so a staff tap on the push landed on a 404. On the web the staff view of
 * a runner's pain reports is their profile's staff panel (StaffAthletePanel), so this page reads the
 * report through the existing, already-scoped GET /api/pain-reports/[id] (owner or scoped staff — the
 * same gate as native, which also marks it seen) and goes there. A caller the API refuses goes to the
 * inbox: nothing about the report is shown here, so no new exposure.
 */
export default function CoachPainRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const t = useTranslations('coachPainRedirect');
  useEffect(() => {
    let live = true;
    (async () => {
      let body: unknown = null; let ok = false;
      try {
        const res = await fetch(`/api/pain-reports/${encodeURIComponent(id)}`, { headers: await apiHeaders() });
        ok = res.ok; body = ok ? await res.json() : null;
      } catch { ok = false; }
      if (live) router.replace(coachPainDestination(ok, body));
    })();
    return () => { live = false; };
  }, [id, router]);
  return <p role="status" className="py-10 text-center text-sm text-ink-400">{t('opening')}</p>;
}
