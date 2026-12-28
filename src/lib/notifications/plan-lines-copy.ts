import type { PushCopy } from './copy';

// The club week's message with the coach's own lines in it, when it waits for the owner's yes (lib/watch/group-message). Apart from
// catalog.ts, so that the week table shows the coach the very same words without the whole catalog in the web bundle. The fixed words are
// the catalog's (planWeekCopy of a pack, planChangedCopyFor); coachLineGate.test.ts holds the two together.

/** The coach's own words for a day of a week that went to the watches (0 = Sunday). */
export interface CoachLine { day: number; text: string }

const WORDS = {
  he: { up: 'יש תוכנית חדשה לשבוע', changed: 'עדכון בתוכנית', week: 'השבוע שמתחיל ב-', days: ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'], quote: (s: string) => `״${s}״` },
  en: { up: "There's a new plan for the week", changed: 'Plan update', week: 'The week that starts on ', days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], quote: (s: string) => `“${s}”` },
};

/** The lines in quotes, word for word: never cut here, for the owner approves these very words. */
export function planLinesCopy(locale: unknown, p: { week: string; changed: boolean; lines: CoachLine[] }): PushCopy {
  const w = WORDS[locale === 'en' ? 'en' : 'he'], date = p.week.slice(5, 10).split('-').reverse().map(Number).join('.');
  return { title: p.changed ? w.changed : w.up, body: [`${w.week}${date}`, ...p.lines.map((l) => `${w.days[l.day]}: ${w.quote(l.text)}`)].join(' · ') };
}
