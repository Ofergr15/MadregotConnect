'use client';

import { useEffect, useMemo, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { Sheet } from '@/components/ui';
import { useApi } from '@/lib/api';
import { useFeatureKnown } from '@/lib/features/use-feature';
import type { ShelterList } from '@/lib/shelters/city';
import { googleMapsUrl, nearest, VAGUE_M, type Near, type River } from '@/lib/shelters/nearest';
import { cn } from '@/lib/utils';
import { useElsewhere } from './use-elsewhere';
import { useSpot, type SpotState } from './use-spot';

/** The emergency map of every town. Ours is Tel Aviv's list only. */
const NATIONAL_MAP = 'https://www.govmap.gov.il/sites/emergency-services/index.html';
/** Google's documented search link: around wherever the phone is, so our link doesn't say where. In Ramat Gan it listed the town's numbered shelters (2.1.2027). */
const GOOGLE_SEARCH = 'https://www.google.com/maps/search/?api=1&query=%D7%9E%D7%A7%D7%9C%D7%98%20%D7%A6%D7%99%D7%91%D7%95%D7%A8%D7%99';
/** Good only with Waze installed: on a computer the same link opened the map of Beer Sheva (2.1.2027). */
const WAZE_SEARCH = 'https://waze.com/ul?q=%D7%9E%D7%A7%D7%9C%D7%98';
const LAST_ANSWER = 'shelter_button_on';

/** The switch. When it cannot be read (no network is likely just then), the last answer this device had. */
export function useShelterSwitch(): boolean {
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
 * The small red button in the header, for a time of emergency (switch `shelter_button`): a tap opens the nearest public
 * shelters in Tel Aviv-Yafo, the first one on top with its distance, direction and the way there in Google Maps.
 *
 * It is always there and waits for no alert: the website cannot know about one (the alerts file answers only inside Israel).
 * It asks for the location on the tap, never before. Where no shelter can be reached in time it says first what to do instead.
 */
export function ShelterButton({ className }: { className?: string }) {
  return useShelterSwitch() ? <Pill className={className} /> : null;
}

function Pill({ className }: { className?: string }) {
  const t = useTranslations('shelter');
  const [open, setOpen] = useState(false);
  const { state, spot, start } = useSpot(open);
  const { data, error } = useApi<ShelterList>(open ? '/api/shelters' : null, { revalidateOnFocus: false });
  const [carried, setCarried] = useState<{ list: ShelterList; river: River } | null>(null);
  useEffect(() => {
    // The river, and a copy of the list that needs no answer from anybody. Before the tap: there may be no network by then.
    void Promise.all([import('@/lib/shelters/snapshot.json'), import('@/lib/shelters/yarkon.json')])
      .then(([s, r]) => setCarried({ list: { ...(s.default as Omit<ShelterList, 'source'>), source: 'saved' }, river: r.default as River }))
      .catch(() => { /* The answer of the server is enough; the way may then ignore the river. */ });
  }, []);
  const list = data?.shelters?.length ? data : carried?.list;
  const ours = useMemo(
    () => (spot && list ? nearest(spot, list.shelters, carried?.river ?? { banks: [], bridges: [] }) : null),
    [spot, list, carried],
  );
  const outside = ours?.length === 0;
  // The key comes with the server's list: until that answer is in, the search is not given up.
  const waiting = outside && !data && !error;
  const elsewhere = useElsewhere(outside ? spot : null, data?.googleKey, useLocale());
  const near = outside ? (waiting ? null : elsewhere) : ours;
  return (
    <>
      <button
        type="button"
        aria-label={t('sheetTitle')}
        data-testid="shelter-button"
        onClick={() => { setOpen(true); start(); }}
        className={cn('flex h-11 shrink-0 items-center rounded-full bg-accent-red px-3 text-[14px] font-bold text-white transition-transform active:scale-95', className)}
      >
        {t('button')}
      </button>
      <Sheet open={open} onOpenChange={setOpen} title={t('sheetTitle')}>
        <First near={near} outside={outside} state={state} start={start} />
        <More near={near} outside={outside} list={list} vague={!!spot && spot.accuracy > VAGUE_M} />
      </Sheet>
    </>
  );
}

/** The nearest one, or why there is none, on red: one tap to go there. */
function First({ near, outside, state, start }: { near: Near[] | null; outside: boolean; state: SpotState; start: () => void }) {
  const t = useTranslations('shelter');
  const first = near?.[0];
  const words = first
    ? first.inTime
      ? { title: first.shelter.name, sub: [t('way', { m: first.walkM }), t(first.heading), t(first.shelter.opens)].join(' · ') }
      : { title: t('farTitle', { m: first.walkM, to: t(first.heading) }), sub: t('farSub') }
    : near ? { title: t('outside'), sub: t('outsideSub') }
    : state === 'denied' ? { title: t('denied'), sub: t('deniedSub') }
    : state === 'failed' ? { title: t('failed'), sub: t('failedSub') }
    : { title: t(outside ? 'searching' : 'locating'), sub: '' };
  const box = 'mb-5 flex min-h-[72px] w-full items-center gap-3 rounded-[20px] bg-accent-red p-4 text-start text-white';
  const text = (
    <span className="min-w-0 flex-1" aria-live="polite">
      <span className="block text-[19px] font-bold leading-snug">{words.title}</span>
      {words.sub && <span className="mt-0.5 block text-[14px] leading-snug">{words.sub}</span>}
    </span>
  );
  if (!near) {
    return <button type="button" className={box} onClick={start} disabled={state !== 'failed' && state !== 'denied'} data-testid="shelter-first">{text}</button>;
  }
  return (
    <a
      className={box} data-testid="shelter-first"
      href={first ? googleMapsUrl(first.shelter) : GOOGLE_SEARCH} target="_blank" rel="noopener noreferrer"
      aria-label={first ? `${t('goTo', { name: first.shelter.name })}. ${words.sub}` : undefined}
    >
      {text}
      <span className="flex min-h-[44px] shrink-0 items-center rounded-[14px] bg-white px-4 text-[16px] font-bold text-accent-red">{first ? t('go') : t('openMap')}</span>
    </a>
  );
}

function More({ near, outside, list, vague }: { near: Near[] | null; outside: boolean; list: ShelterList | undefined; vague: boolean }) {
  const t = useTranslations('shelter');
  const format = useFormatter();
  const link = 'flex min-h-[48px] items-center text-[16px] font-bold text-brand-600';
  return (
    <div className="space-y-4 pb-6 text-ink-900" data-testid="shelter-more">
      <div>
        <h3 className="text-[16px] font-bold">{t('alertTitle')}</h3>
        <p className="mt-1 text-[16px] leading-relaxed">{!outside && `${t('alertTime')} `}{t('alertTown')}</p>
        <p className="mt-1 text-[16px] leading-relaxed">{t('alertOpen')}</p>
      </div>
      {!outside && !!near?.length && <p className="text-[14px] text-ink-700">{t('cityOnly')}</p>}
      {vague && <p className="text-[14px] font-bold text-accent-red">{t('vague')}</p>}
      {near && near.length > 1 && (
        <ul className="divide-y divide-ink-200 border-y border-ink-200">
          {near.slice(1).map(({ shelter, walkM, heading }) => (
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
        <a className={link} href={GOOGLE_SEARCH} target="_blank" rel="noopener noreferrer">{t('google')}</a>
        <a className={link} href={WAZE_SEARCH} target="_blank" rel="noopener noreferrer">{t('waze')}</a>
      </div>
      <p className="text-[13px] leading-relaxed text-ink-500">
        {t('estimate')} {t('official')} {t(outside ? 'privacyGoogle' : 'privacy')}{' '}
        {outside ? !!near?.length && t('creditGoogle') : list && t('credit', { when: format.dateTime(new Date(list.at), { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' }) })}
      </p>
    </div>
  );
}
