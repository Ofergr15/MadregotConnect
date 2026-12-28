import { addDaysToDateStr, israelNow, israelToday } from '@/lib/utils';
import { defaultPublishAt } from './schedule';

// The day and hour a week goes out at, as the week table lets them be chosen (switch coach_plan_deadline). Israel's hours.

export interface Hour { day: string; hour: number }
const DAYS_AHEAD = 13;

const hourOf = (at: Date): Hour => ({ day: israelToday(at), hour: israelNow(at).hour });

/** `timed`: when it is timed for now. Else Saturday 18:00 of the week before it, and once that passed, the next round hour. */
export function startHour(week: string, timed: string | null, now: Date = new Date()): Hour {
  const at = [timed, defaultPublishAt(week, true)].map((x) => Date.parse(x ?? '')).find((x) => x > now.getTime());
  return hourOf(new Date(at ?? now.getTime() + 3_600_000));
}

/** Two weeks of days, and the hours of `day` that are still ahead. `day` itself is always among them. */
export function hourChoices(day: string, now: Date = new Date()): { days: string[]; hours: number[] } {
  const from = hourOf(new Date(now.getTime() + 3_600_000)); // the next round hour: today's last is 23:00
  const days = Array.from({ length: DAYS_AHEAD + 1 }, (_, i) => addDaysToDateStr(from.day, i));
  if (!days.includes(day)) days.push(day);
  const first = day === from.day ? from.hour : 0;
  // The night the clock goes forward has no 02:00.
  const hours = Array.from({ length: 24 - first }, (_, i) => first + i).filter((h) => h !== 2);
  return { days: days.sort(), hours: hours.length ? hours : [first] };
}
