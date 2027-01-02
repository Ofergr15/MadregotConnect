'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { ChevronLeft, MessageCircle, Phone } from 'lucide-react';
import { LoadError, Spinner } from '@/components/ui';
import { whatsappNumber } from '@/lib/academy/intake-display';
import { SIGNUP_SEARCH_MIN, signupHref, type SignupHit, type SignupState } from '@/lib/admin/signup-search';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { cn } from '@/lib/utils';

interface Answer { hits: SignupHit[]; total: number; scope: { club: boolean; academy: boolean; u21: boolean } }

/** Green: in. Red: refused or out. Everything else is plain ink. */
const STATE_CLS: Partial<Record<SignupState, string>> = {
  in: 'text-accent-900', joined: 'text-accent-900', rejected: 'text-accent-red', removed: 'text-accent-red',
};
const ROUND = 'grid h-11 w-11 shrink-0 place-items-center rounded-full bg-page text-ink-700 active:opacity-70';

/**
 * Everybody who signed up and answers what was typed, in every track and every state. `shown`: athlete and request ids the
 * screen already lists by itself, left out here. `empty`: what that screen says when nobody was found, or when the search is not theirs.
 */
export function SignupResults({ query, shown, empty = null }: { query: string; shown?: ReadonlySet<string>; empty?: ReactNode }) {
  const t = useTranslations('signupSearch');
  const locale = useLocale();
  const typed = query.trim();
  // Each answer with the words it is about, so that it never stands under other words. Kept nowhere else.
  const [read, setRead] = useState<{ q: string; data?: Answer; status?: number } | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (typed.length < SIGNUP_SEARCH_MIN) return;
    const stop = new AbortController();
    const timer = setTimeout(async () => {
      try {
        // In the body: a phone or an address typed here must not be written in request logs.
        const res = await fetch('/api/admin/signup-search', { method: 'POST', headers: await bearerHeaders(), body: JSON.stringify({ q: typed }), signal: stop.signal });
        const data = res.ok ? ((await res.json()) as Answer) : undefined;
        if (!stop.signal.aborted) setRead({ q: typed, data, status: res.status });
      } catch {
        if (!stop.signal.aborted) setRead({ q: typed, status: 0 });
      }
    }, 300);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [typed, round]);
  const now = read?.q === typed ? read : null;
  const data = now?.data;
  // Not theirs to search: the screen stays as it was.
  if (typed.length < SIGNUP_SEARCH_MIN || now?.status === 403) return <>{empty}</>;

  const hits = (data?.hits ?? []).filter((h) => !shown || !((h.athleteId && shown.has(h.athleteId)) || h.refs.some((r) => shown.has(r.split(':')[1]))));
  if (shown && data && !hits.length) return <>{empty}</>;
  const when = (iso: string) => new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'numeric', year: '2-digit', timeZone: 'Asia/Jerusalem' });

  return (
    <section aria-label={t('title')} className="mb-5">
      <h2 className="px-4 pb-1.5 text-[13px] font-semibold text-ink-400">{t(shown ? 'titleMore' : 'title')}</h2>
      {data ? (
        <div className="divide-y divide-page overflow-hidden rounded-card bg-card">
          {hits.length === 0 && (
            <div className="px-4 py-4">
              <p className="text-[15px] font-semibold text-ink-700">{t('none')}</p>
              <p className="mt-0.5 text-[13px] text-ink-400">{t('noneHint')}</p>
            </div>
          )}
          {hits.map((h) => {
            const wa = whatsappNumber(h.phone);
            return (
              <div key={h.ref} className="flex items-center gap-1.5 pe-3">
                <Link href={signupHref(h)} className="flex min-h-[64px] min-w-0 flex-1 items-center gap-2 py-2.5 ps-4 active:opacity-70">
                  <span className="min-w-0 flex-1">
                    <span className="block text-[16px] font-bold text-ink-700"><bdi>{h.name}</bdi></span>
                    <span className="block text-[13px] text-ink-500">
                      <bdi>{h.tracks.map((x) => t(`track_${x}`)).join(' + ')}</bdi>
                      {' · '}
                      <span className={cn('font-semibold', STATE_CLS[h.state])}>{h.state === 'step' ? t(`step_${h.step}` as never) : t(h.track === 'u21' && h.state === 'joined' ? 'state_u21Approved' : `state_${h.state}`)}</span>
                      {h.since && <>{' '}<span className="whitespace-nowrap">· {when(h.since)}</span></>}
                    </span>
                    {/* Whole, never cut: a letter typed wrong is why a code does not arrive. */}
                    {h.email && <span className="block break-all text-[13px] text-ink-400"><bdi dir="ltr">{h.email}</bdi></span>}
                    {h.phone && <span className="block text-[13px] text-ink-400"><bdi dir="ltr">{h.phone}</bdi></span>}
                  </span>
                  {!h.phone && <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300 ltr:rotate-180" />}
                </Link>
                {h.phone && <a href={`tel:${h.phone.replace(/[^\d+]/g, '')}`} aria-label={t('call', { name: h.name })} className={ROUND}><Phone className="h-[18px] w-[18px]" /></a>}
                {wa && <a href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer" aria-label={t('whatsapp', { name: h.name })} className={ROUND}><MessageCircle className="h-[18px] w-[18px]" /></a>}
              </div>
            );
          })}
        </div>
      ) : now ? (
        <LoadError onRetry={() => { setRead(null); setRound((n) => n + 1); }} className="py-6" />
      ) : (
        <div className="flex justify-center py-6"><Spinner size={22} /></div>
      )}
      {data && data.total > data.hits.length && <p className="px-4 pt-1.5 text-[13px] text-ink-400">{t('more', { shown: data.hits.length, total: data.total })}</p>}
      {data && !data.scope.u21 && <p className="px-4 pt-1.5 text-[13px] text-ink-400">{t('noU21')}</p>}
    </section>
  );
}
