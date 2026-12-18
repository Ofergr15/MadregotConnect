'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { FeedAvatar } from '@/components/FeedAvatar';
import { useQualitySessionAccess } from '@/lib/quality-session/use-access';
import { LastLine, TypeBlock } from '@/components/content/hub-ui';
import type { ShareDays } from '@/app/api/quality-session/days/route';

// ═════════════════════════════════════════════════════════════════════════════
// Content › "שיתוף האימון" (mockups/content-share.html, Ofer 10-23: "why isn't it in
// Content?"). The morning's pack cards used to live only in the feed row, 07:00–11:00.
// Here they are always: on a quality or long-run day "מחכה לך" with each pack's
// suggested runner, until the day ends; the last session under it. Every door opens
// the existing share screen (/dashboard/quality-session).
// ═════════════════════════════════════════════════════════════════════════════

export type ShareT = ReturnType<typeof useTranslations<'shareUi'>>;

const dayIndex = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
const DOW_KEYS = ['dow0', 'dow1', 'dow2', 'dow3', 'dow4', 'dow5', 'dow6'] as const;
export const dowOf = (d: string, t: ShareT) => t(DOW_KEYS[dayIndex(d)]);
export const dm = (d: string) => `${Number(d.slice(8, 10))}.${Number(d.slice(5, 7))}`;
export const kindOf = (x: { long: boolean }, t: ShareT) => (x.long ? t('kindLong') : t('kindQuality'));

// The coach writes session names in Hebrew whatever the viewer's locale, so "is this
// name just the weekday" is asked of the Hebrew weekday ("יום שלישי" and "שלישי"),
// read from the platform's Hebrew calendar names rather than the viewer's messages.
const HE_WEEKDAY = new Intl.DateTimeFormat('he', { weekday: 'long', timeZone: 'UTC' });
const isWeekdayName = (n: string, d: string) => {
  const full = HE_WEEKDAY.format(new Date(`${d}T12:00:00Z`)); // "יום שלישי"
  return n === full || n === full.split(' ').slice(1).join(' ');
};
/** The session's own name, unless it is just the weekday ("שלישי") — then its kind. */
export const titleOf = (x: { date: string; name: string; long: boolean }, t: ShareT) => {
  const n = (x.name || '').trim();
  return !n || isWeekdayName(n, x.date) ? kindOf(x, t) : n;
};
export const shareHref = (date: string, all = false) => `/dashboard/quality-session?date=${date}${all ? '&all=1' : ''}`;

export function useShareDays() {
  const access = useQualitySessionAccess();
  const res = useApi<ShareDays>(access ? '/api/quality-session/days' : null, { refreshInterval: 60_000 });
  return { access, ...res };
}

/** The suggested runners' faces, overlapping. */
export function Faces({ packs, ring = 'var(--c2)' }: { packs: NonNullable<ShareDays['today']>['packs']; ring?: string }) {
  return (
    <span className="flex shrink-0">
      {packs.filter((x) => x.top).map((x, i) => (
        <span key={x.pack} className="block h-[30px] w-[30px] overflow-hidden rounded-full border-2" style={{ borderColor: ring, marginInlineStart: i ? -8 : 0 }}>
          <FeedAvatar name={x.top!.name} url={x.top!.avatarUrl} className="h-full w-full text-[10px]" />
        </span>
      ))}
    </span>
  );
}

/** The hub's block: nothing for whoever cannot open the share screen. */
export function ShareBlock() {
  const tr = useTranslations('shareUi');
  const { access, data } = useShareDays();
  if (!access) return null;
  const t = data?.today;
  const last = data?.past[0];
  return (
    <TypeBlock type="share">
      {t && (
        <div className="mx-2.5 mb-2.5 flex items-center gap-2.5 rounded-[13px] py-[9px] pe-[9px] ps-2.5" style={{ background: 'var(--c2)' }}>
          <Faces packs={t.packs} />
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] font-extrabold tracking-[0.2px]" style={{ color: 'var(--ci)' }}>
              {tr.rich('today', { kind: kindOf(t, tr), runs: t.runs, n: (c) => <bdi dir="ltr">{c}</bdi> })}
            </span>
            <span className="mt-px block truncate text-[14px] font-semibold text-ink-900">{tr('ready')}</span>
          </span>
          <Link href={shareHref(t.date, true)} className="inline-flex min-h-[36px] shrink-0 items-center rounded-full px-[13px] text-[13px] font-bold text-white" style={{ background: 'var(--c)' }}>{tr('share')}</Link>
        </div>
      )}
      {last && <LastLine first={!t} label={tr('last')} title={tr('lastTitle', { dow: dowOf(last.date, tr), date: dm(last.date), title: titleOf(last, tr), runs: last.runs })} href={shareHref(last.date)} />}
    </TypeBlock>
  );
}
