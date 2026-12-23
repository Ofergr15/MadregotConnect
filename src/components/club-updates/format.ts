import type { useTranslations } from 'next-intl';

type PageT = ReturnType<typeof useTranslations<'clubUpdatesPage'>>;
type CardT = ReturnType<typeof useTranslations<'clubUpdatesCard'>>;

const TZ = 'Asia/Jerusalem';

/** 08:41 in Israel. */
export const clock = (at: string) =>
  new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ });

/** The Israeli calendar day of a moment, YYYY-MM-DD. */
export const dayOf = (at: string) => new Date(at).toLocaleDateString('en-CA', { timeZone: TZ });

const DAY_KEYS = ['day0', 'day1', 'day2', 'day3', 'day4', 'day5', 'day6'] as const;

/** "היום · ראשון 18.10" / "אתמול · שבת 17.10" / "חמישי 15.10", in the reader's language. */
export function dayLabel(day: string, today: string, t: PageT): string {
  const d = new Date(`${day}T12:00:00Z`);
  const base = `${t(DAY_KEYS[d.getUTCDay()])} ${d.getUTCDate()}.${d.getUTCMonth() + 1}`;
  const diff = Math.round((Date.parse(`${today}T12:00:00Z`) - d.getTime()) / 86_400_000);
  return diff === 0 ? `${t('today')} · ${base}` : diff === 1 ? `${t('yesterday')} · ${base}` : base;
}

/** "עכשיו" / "לפני 5 דק׳" / "לפני 3 שעות" — the stream's header and the feed card's quiet row. */
export function agoLabel(at: string, now: number, t: CardT): string {
  const min = Math.max(0, Math.round((now - Date.parse(at)) / 60_000));
  if (min < 1) return t('agoNow');
  if (min < 60) return t('agoMin', { n: min });
  const h = Math.round(min / 60);
  if (h < 24) return h === 1 ? t('agoHour1') : h === 2 ? t('agoHour2') : t('agoHours', { n: h });
  const d = Math.round(h / 24);
  return d === 1 ? t('agoYesterday') : t('agoDays', { n: d });
}

/**
 * The API answers a writer's role as a Hebrew label (`roleLabel` in lib/club-updates/server,
 * which native prints as is); this is its key in `clubUpdatePost`. Unknown = print it raw.
 */
const ROLE_KEYS: Record<string, 'roleAdmin' | 'roleCoach' | 'roleStaff'> = {
  'מנהל': 'roleAdmin',
  'מאמן': 'roleCoach',
  'צוות': 'roleStaff',
};
export const roleKey = (label: string) => ROLE_KEYS[label] ?? null;
