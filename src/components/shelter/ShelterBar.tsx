'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { Sheet } from '@/components/ui';
import { useApi } from '@/lib/api';
import { useFeatureKnown } from '@/lib/features/use-feature';
import type { ShelterList } from '@/lib/shelters/city';
import { googleMapsUrl, nearest, VAGUE_M, type Near, type River } from '@/lib/shelters/nearest';
import { cn } from '@/lib/utils';
import { useSpot } from './use-spot';

/** The emergency map of every town. Ours is Tel Aviv's list only. */
const NATIONAL_MAP = 'https://www.govmap.gov.il/sites/emergency-services/index.html';
const WAZE_SEARCH = 'https://waze.com/ul?q=%D7%9E%D7%A7%D7%9C%D7%98';
const LAST_ANSWER = 'shelter_button_on';

/** The switch. When it cannot be read (no network is likely just then), the last answer this device had. */
function useShelterSwitch(): boolean {
  const known = useFeatureKnown('shelter_button');
  const [before, setBefore] = useState(false);
  useEffect(() => {
    try {
      if (known == null) setBefore(localStorage.getItem(LAST_ANSWER) === '1');
      else if (known) localStorage.setItem(LAST_ANSWER, '1');
      else localStorage.removeItem(LAST_ANSWER);
    } catch { /* private mode */ }
  }, [known]);
  return known ?? before;
}

/**
 * The red button at the top of every screen, for a time of emergency (switch `shelter_button`): the nearest public shelter
 * in Tel Aviv-Yafo with its distance and direction, and one tap to walk there in Google Maps.
 *
 * It does not know about alerts and does not wait for one: a button that failed to appear would be worse than one that is
 * always there. Where no shelter can be reached in time it says what to do instead, first.
 * `bare` = no app header above it, so it keeps clear of the clock itself and gives that space back to the screen below.
 */
export function ShelterBar({ bare = false }: { bare?: boolean }) {
  return useShelterSwitch() ? <Bar bare={bare} /> : null;
}

function Bar({ bare }: { bare: boolean }) {
  const t = useTranslations('shelter');
  const [open, setOpen] = useState(false);
  const { state, spot, start } = useSpot(true);
  const { data } = useApi<ShelterList>('/api/shelters', { revalidateOnFocus: false });
  const [carried, setCarried] = useState<{ list: ShelterList; river: River } | null>(null);
  useEffect(() => {
    // The river, and a copy of the list that needs no answer from anybody.
    void Promise.all([import('@/lib/shelters/snapshot.json'), import('@/lib/shelters/yarkon.json')])
      .then(([s, r]) => setCarried({ list: { ...(s.default as Omit<ShelterList, 'source'>), source: 'saved' }, river: r.default as River }))
      .catch(() => { /* The answer of the server is enough; the way may then ignore the river. */ });
  }, []);
  const list = data?.shelters?.length ? data : carried?.list;
  const near = useMemo(
    () => (spot && list ? nearest(spot, list.shelters, carried?.river ?? { banks: [], bridges: [] }) : null),
    [spot, list, carried],
  );
  const first = near?.[0];
  const outside = near?.length === 0;

  const words = first
    ? first.inTime
      ? { title: first.shelter.name, sub: [t('way', { m: first.walkM }), t(first.heading), t(first.shelter.opens)].join(' · ') }
      : { title: t('farTitle', { m: first.walkM, to: t(first.heading) }), sub: t('farSub') }
    : outside ? { title: t('outside'), sub: t('outsideSub') }
    : state === 'denied' ? { title: t('denied'), sub: t('deniedSub') }
    : state === 'failed' ? { title: t('failed'), sub: t('failedSub') }
    : state === 'idle' ? { title: t('find'), sub: t('findSub') }
    : { title: t('locating'), sub: '' };
  const text = (
    <span className="min-w-0 flex-1 text-start">
      <span className="block truncate text-[17px] font-bold leading-snug">{words.title}</span>
      {words.sub && <span className="block text-[13px] leading-snug">{words.sub}</span>}
    </span>
  );
  const row = 'flex min-h-[60px] min-w-0 flex-1 items-center gap-3 py-2 ps-4';
  const pill = 'flex min-h-[44px] shrink-0 items-center rounded-[14px] bg-white px-4 text-[16px] font-bold text-accent-red';

  return (
    <section
      aria-label={t('label')}
      data-testid="shelter-bar"
      className={cn('relative z-30 shrink-0 bg-accent-red text-white', bare && 'safe-top mb-[calc(-1*env(safe-area-inset-top))] md:mb-0 md:pt-0')}
    >
      <div className="mx-auto flex max-w-7xl items-center sm:px-2 lg:px-4">
        {first || outside ? (
          <a
            className={row}
            href={first ? googleMapsUrl(first.shelter) : NATIONAL_MAP}
            target="_blank" rel="noopener noreferrer"
            aria-label={first ? `${t('goTo', { name: first.shelter.name })}. ${words.sub}` : undefined}
          >
            {text}
            <span className={pill}>{first ? t('go') : t('openMap')}</span>
          </a>
        ) : (
          <button type="button" className={row} onClick={start} disabled={state === 'locating' || state === 'ok'}>{text}</button>
        )}
        <button type="button" onClick={() => setOpen(true)} className="min-h-[60px] shrink-0 px-4 text-[15px] font-bold underline underline-offset-4">
          {t('more')}
        </button>
      </div>
      <Sheet open={open} onOpenChange={setOpen} title={t('sheetTitle')}>
        <More near={near} list={list} vague={!!spot && spot.accuracy > VAGUE_M} />
      </Sheet>
    </section>
  );
}

function More({ near, list, vague }: { near: Near[] | null; list: ShelterList | undefined; vague: boolean }) {
  const t = useTranslations('shelter');
  const format = useFormatter();
  const link = 'flex min-h-[48px] items-center text-[16px] font-bold text-brand-600';
  return (
    <div className="space-y-4 pb-6 text-ink-900" data-testid="shelter-more">
      <div>
        <h3 className="text-[16px] font-bold">{t('alertTitle')}</h3>
        <p className="mt-1 text-[16px] leading-relaxed">{t('alertTime')} {t('alertTown')}</p>
        <p className="mt-1 text-[16px] leading-relaxed">{t('alertOpen')}</p>
      </div>
      {vague && <p className="text-[14px] font-bold text-accent-red">{t('vague')}</p>}
      {!!near?.length && (
        <ul className="divide-y divide-ink-200 border-y border-ink-200">
          {near.map(({ shelter, walkM, heading }) => (
            <li key={shelter.id} className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-[16px] font-bold">{shelter.name}</p>
                <p className="text-[14px]">{[t('way', { m: walkM }), t(heading), t(shelter.opens)].join(' · ')}</p>
                {shelter.address && <p className="text-[14px] text-ink-500">{shelter.address}</p>}
                {shelter.hint && <p className="mt-1 text-[14px] leading-snug text-ink-500">{shelter.hint}</p>}
              </div>
              <a href={googleMapsUrl(shelter)} target="_blank" rel="noopener noreferrer" aria-label={t('goTo', { name: shelter.name })}
                className="flex min-h-[44px] shrink-0 items-center rounded-[14px] bg-accent-red px-4 text-[15px] font-bold text-white">{t('go')}</a>
            </li>
          ))}
        </ul>
      )}
      <div>
        <a className={link} href={NATIONAL_MAP} target="_blank" rel="noopener noreferrer">{t('national')}</a>
        <a className={link} href={WAZE_SEARCH} target="_blank" rel="noopener noreferrer">{t('waze')}</a>
      </div>
      <p className="text-[13px] leading-relaxed text-ink-500">
        {t('estimate')} {t('official')} {t('privacy')}{' '}
        {list && t('credit', { when: format.dateTime(new Date(list.at), { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' }) })}
      </p>
    </div>
  );
}
