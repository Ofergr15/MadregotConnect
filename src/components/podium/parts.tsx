'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { Minus, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { englishName, hebrewName, type PodiumProduct } from '@/lib/podium/model';

/** ₪8 · ₪12.5 — whole shekels stay whole. */
export const shekel = (n: number) => `₪${Number.isInteger(n) ? n : n.toFixed(2).replace(/\.?0+$/, '')}`;
export const shekelRound = (n: number) => `₪${Math.round(n).toLocaleString('he-IL')}`;

export const whenIL = (iso: string, locale: 'he-IL' | 'en-GB' = 'he-IL') => new Intl.DateTimeFormat(locale, {
  timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(iso));

type PartsT = ReturnType<typeof useTranslations<'podiumParts'>>;

/** "עוד יומיים ושעה" / "עוד 3 ימים ו-5 שעות" / "עוד שעתיים" / "עוד 20 דקות" until `iso`; null once passed. */
export function timeLeftWith(t: PartsT, iso: string, now = Date.now()): string | null {
  const ms = new Date(iso).getTime() - now;
  if (ms <= 0) return null;
  const m = Math.floor(ms / 60000); const h = Math.floor(m / 60); const d = Math.floor(h / 24); const rh = h % 24;
  // "ו" joins straight onto a word ("ושעה", "ושעתיים") and takes a hyphen before a digit
  // ("ו-5 שעות") — that rule lives in podiumParts.andHours.
  if (d >= 1) return rh ? t('leftDaysHours', { days: t('days', { count: d }), andHours: t('andHours', { count: rh }) }) : t('left', { span: t('days', { count: d }) });
  if (h >= 1) return t('left', { span: t('hours', { count: h }) });
  return m <= 1 ? t('leftMinute') : t('leftMinutes', { count: m });
}

/** `timeLeft(iso, now?)` in the viewer's locale. */
export function useTimeLeft() {
  const t = useTranslations('podiumParts');
  return useCallback((iso: string, now?: number) => timeLeftWith(t, iso, now), [t]);
}

export function Stepper({ qty, onChange, disabled, size = 'md', floating }: {
  qty: number; onChange: (q: number) => void; disabled?: boolean; size?: 'md' | 'sm'; floating?: boolean;
}) {
  const t = useTranslations('podiumParts');
  const btn = size === 'sm' ? 'h-8 w-8' : 'h-9 w-9';
  if (disabled && qty === 0) return null;
  return (
    <div
      className={cn('flex items-center rounded-pill', floating ? 'bg-white shadow-[0_4px_14px_rgb(0_0_0/0.16)]' : 'bg-page', disabled && 'opacity-70')}
      onClick={(e) => e.stopPropagation()}
    >
      {qty > 0 && (
        <>
          <button type="button" aria-label={t('fewer')} disabled={disabled} onClick={() => onChange(qty - 1)} className={cn(btn, 'grid place-items-center rounded-pill text-ink-900 active:scale-90 transition-transform')}>
            <Minus className="h-4 w-4" strokeWidth={3} />
          </button>
          <bdi className="min-w-[22px] text-center text-[15px] font-black tabular-nums text-ink-900">{qty}</bdi>
        </>
      )}
      {!disabled && (
        <button type="button" aria-label={t('oneMore')} onClick={() => onChange(Math.min(99, qty + 1))}
          className={cn(btn, 'grid place-items-center rounded-pill text-white active:scale-90 transition-transform', qty > 0 ? 'bg-brand-600' : 'bg-ink-900')}>
          <Plus className="h-4 w-4" strokeWidth={3} />
        </button>
      )}
    </div>
  );
}

export function Price({ p, big }: { p: PodiumProduct; big?: boolean }) {
  const t = useTranslations('podiumParts');
  if (p.price == null) return <span className="text-13 font-bold text-ink-400">{t('noPriceOnSite')}</span>;
  return (
    <span className="flex items-baseline gap-1.5">
      <b className={cn('font-black tabular-nums text-ink-900', big ? 'text-[28px]' : 'text-[17px]')}>{shekel(p.price)}</b>
    </span>
  );
}

export function ProductImage({ p, className }: { p: PodiumProduct; className?: string }) {
  const t = useTranslations('podiumParts');
  return p.imageUrl
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={p.imageUrl} alt="" loading="lazy" className={cn('h-full w-full object-contain', className)} />
    : <div className="grid h-full w-full place-items-center text-xs text-ink-300">{t('noImage')}</div>;
}

export function ProductCard({ p, qty, onQty, onOpen, locked }: {
  p: PodiumProduct; qty: number; onQty: (q: number) => void; onOpen: () => void; locked?: boolean;
}) {
  const t = useTranslations('podiumParts');
  return (
    <div role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(); }}
      className={cn('overflow-hidden rounded-[20px] bg-card text-start transition-shadow', qty > 0 ? 'ring-2 ring-brand-600' : 'ring-1 ring-black/[0.04]')}>
      <div className="relative aspect-square bg-white p-3">
        <ProductImage p={p} className={p.unavailable ? 'opacity-40 grayscale' : undefined} />
        {p.unavailable ? (
          <span className="absolute bottom-2 start-2 rounded-pill bg-ink-900/80 px-2.5 py-1 text-2xs font-bold text-white">{t('unavailable')}</span>
        ) : (
          <div className="absolute bottom-2 start-2">
            <Stepper qty={qty} onChange={onQty} disabled={locked} floating />
          </div>
        )}
      </div>
      <div className="px-3 pb-3 pt-2">
        <span dir="ltr" className="block h-[32px] overflow-hidden text-left text-[12.5px] font-bold leading-tight text-ink-700">{englishName(p.name)}</span>
        <div className={cn('mt-1.5', p.unavailable && 'opacity-40')}><Price p={p} /></div>
      </div>
    </div>
  );
}

export function ProductLine({ p, qty, onQty, locked, right }: {
  p: PodiumProduct; qty: number; onQty?: (q: number) => void; locked?: boolean; right?: React.ReactNode;
}) {
  const t = useTranslations('podiumParts');
  return (
    <div className="flex items-center gap-3 py-2.5">
      <div className="h-12 w-12 shrink-0 overflow-hidden rounded-xl bg-white p-1 ring-1 ring-black/5"><ProductImage p={p} /></div>
      <div className="min-w-0 flex-1">
        <span dir="ltr" className="block truncate text-left text-13 font-bold text-ink-900">{englishName(p.name)}</span>
        <span className="block truncate text-2xs text-ink-400">{p.unavailable ? `${t('unavailable')} · ` : ''}{p.price != null ? t('perUnit', { price: shekel(p.price) }) : t('noPrice')}{hebrewName(p.name) ? ` · ${hebrewName(p.name)}` : ''}</span>
      </div>
      {onQty ? <Stepper qty={qty} onChange={onQty} disabled={locked} size="sm" /> : <bdi className="text-base font-black tabular-nums">×{qty}</bdi>}
      {right}
    </div>
  );
}
