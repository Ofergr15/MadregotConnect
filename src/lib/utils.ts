import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Local-timezone YYYY-MM-DD. Deliberately NOT `d.toISOString().split('T')[0]`
// — that re-expresses the date in UTC first, which silently rolls a date back
// by one day for positive-UTC-offset timezones (e.g. Israel) during the
// window right after local midnight up to the offset (e.g. 00:00–03:00 IDT).
export function toISODate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Start of the ACTIVITY week — **Monday**, matching Garmin's and Strava's own
 * weekly-mileage boundary. Use this for anything that sums real activity
 * distance (leaderboard, runner weekly km, volume charts, streaks).
 *
 * ── Why this is NOT `getPlanWeekStart` ───────────────────────────────────────
 * It was, briefly: the two were merged onto Sunday on 2026-08-21 so every
 * week-boundary concept agreed. That re-split on 2026-09-09, because the number
 * an athlete reads off the app is the same number they read off their watch and
 * the two have to match. A runner reported a 180 km week their watch had already
 * told them about; the app said 174.5 for the same rows, because it was showing
 * them a Sunday-anchored week. Both figures were arithmetically right and that is
 * exactly the problem — a weekly total nobody can reconcile against their own
 * device gets treated as broken.
 *
 * The plan week stays Sunday (`weekly_plans.week_start_date` is Sunday–Saturday
 * and the coach publishes against it), so the two windows now overlap by six of
 * seven days. Anywhere a screen puts activity km next to plan content, BOTH
 * helpers are needed — one for the km, one for the plan lookup. The places that
 * do: `api/academy/me`, `api/academy/members`, `api/feed/highlight`. Feeding one
 * variable to both is silent breakage, not a type error: `activityWeekStart(...)
 * === planWeekStart` simply never matches and the km read zero.
 *
 * `weekly_km_snapshots` is unaffected because nothing reads it — see
 * lib/weekly-snapshots.ts.
 *
 * Returns a YYYY-MM-DD string for the Monday on/before `date`.
 */
export function getActivityWeekStart(date: Date): string {
  return weekStartOn(date, MONDAY_WEEK);
}

/**
 * The day a week begins on, as `Date.getDay()` gives it: 0 = Sunday, 1 = Monday.
 * Only these two — see migration 119 for why a Wednesday week is not a feature.
 */
export type WeekStartDay = 0 | 1;

/** Garmin's week, and this app's default. */
export const MONDAY_WEEK: WeekStartDay = 1;
/** Israel's week, and the club's plan week. */
export const SUNDAY_WEEK: WeekStartDay = 0;

/**
 * The start of the seven-day window containing `date`, for a week that begins on
 * `startDay` — YYYY-MM-DD.
 *
 * The generalisation of `getActivityWeekStart`, added for feedback 75cb7ec7: the
 * app anchors activity weeks on Monday because that is what a watch reports, and
 * the club reads its calendar starting Sunday. Both are right, so a member picks
 * (`athletes.week_start_day`) and that choice moves the numbers on their OWN
 * screens only.
 *
 * NOT for anything that ranks people against each other. The leaderboard and the
 * pack war call `getActivityWeekStart` directly and always will: twenty-five
 * people measured over twenty-five different seven-day windows is not a table,
 * and the fix for a total that looks wrong there is the label saying which week it
 * is — not a per-reader window.
 */
export function weekStartOn(date: Date, startDay: WeekStartDay): string {
  const d = new Date(date);
  // ((getDay() - startDay) + 7) % 7 = how many days INTO the week `date` is.
  d.setDate(d.getDate() - ((d.getDay() - startDay + 7) % 7));
  return toISODate(d);
}

/**
 * `week_start_day` off an athlete row, narrowed to the two legal values.
 *
 * A null, an absent column (the row was selected before migration 119 landed) and
 * anything the CHECK would have rejected all fall back to Monday — which is what
 * every member saw before the preference existed, so a missing value can never
 * silently re-cut somebody's weekly km.
 */
export function weekStartDayOf(value: unknown): WeekStartDay {
  return value === 0 || value === '0' ? SUNDAY_WEEK : MONDAY_WEEK;
}

/**
 * The PLAN week start: the Sunday on/before `date`, as YYYY-MM-DD. This matches
 * `weekly_plans.week_start_date` (Sunday–Saturday). Use it for anything keyed to
 * a scheduled workout (e.g. pre-workout attendance RSVP).
 *
 * NOT `getActivityWeekStart`, which is Monday-anchored: the club plans Sunday to
 * Saturday while watches report Monday to Sunday, and since 2026-09-09 the app
 * says both instead of picking one. The two agreed for three weeks (2026-08-21 to
 * 2026-09-09) and picking the wrong one was only a readability problem in that
 * window; it is a bug again now.
 *
 * For "which week is it now?" don't call this with a bare `new Date()` on a
 * server — use `planWeekStartOf`, which anchors on Israel's calendar day.
 */
export function getPlanWeekStart(date: Date): string {
  const d = new Date(date);
  d.setDate(d.getDate() - d.getDay()); // getDay() 0=Sun → subtract to land on Sunday
  return toISODate(d);
}

/**
 * The ACTIVITY week (Monday) that belongs to a given PLAN week (Sunday).
 *
 * For screens that show "what the coach asked for this week" next to "how far you
 * actually ran this week". Those are two different windows now (see
 * `getActivityWeekStart`), and the caller navigates plan weeks — the ← → arrows on
 * the academy screens step `weekly_plans.week_start_date` — so the plan week is
 * the input and the activity week has to be derived from it.
 *
 * Of the two Monday weeks that touch a Sunday–Saturday plan week, this returns the
 * one that overlaps it by six days rather than by one: the Monday INSIDE the plan
 * week, not the Monday before it. So the km column covers Mon–Sun where the plan
 * covered Sun–Sat — the same seven-day count, shifted by a day, and identical to
 * what the athlete's watch reports for that week.
 */
export function activityWeekOfPlanWeek(planWeekStart: string): string {
  return getActivityWeekStart(new Date(`${addDaysToDateStr(planWeekStart, 1)}T12:00:00`));
}

/**
 * Consecutive-week run streak: counts back week-by-week (7-day steps, keyed by
 * `getActivityWeekStart`) from the current activity-week — or the previous one
 * if the current week has no qualifying run yet, so the streak doesn't read 0
 * early in a new week before you've run — stopping at the first gap.
 *
 * `weekKeys` is the set of activity-week keys (YYYY-MM-DD Mondays) that have
 * ≥1 qualifying run, or Sundays when `startDay` is SUNDAY_WEEK (`week=plan`): keys and
 * `startDay` must be the same week, or nothing matches and the streak reads 0. Shared by the personal momentum card (one athlete) and
 * the streak leaderboard (many athletes) so streak math is defined ONCE — see
 * /api/athletes/summary and /api/groups/leaderboard.
 */
export function computeWeekStreak(
  weekKeys: Set<string>, now: Date = new Date(), startDay: WeekStartDay = MONDAY_WEEK,
): number {
  let streak = 0;
  // Anchored to Israel's calendar date at local noon, not the raw instant: the
  // week helpers below read local date parts, so on Vercel's UTC clock a bare
  // `new Date()` answers for the UTC date — which is still YESTERDAY between
  // 00:00 and 03:00 Israel, and on a Monday that's a whole week off.
  let cursor = israelDateAnchor(now);
  const thisWeekKey = weekStartOn(cursor, startDay);
  // Step back from the ANCHOR, not from `now`: between 00:00 and 03:00 Israel on a
  // Monday the raw instant is still Sunday in UTC, so `now − 7 d` fell in the week
  // BEFORE last and the streak skipped last week (two runs in a row read as 1).
  if (!weekKeys.has(thisWeekKey)) cursor = new Date(cursor.getTime() - 7 * 86400_000);
  for (let i = 0; i < 260; i++) { // cap ~5 years
    const key = weekStartOn(cursor, startDay);
    if (weekKeys.has(key)) { streak++; cursor = new Date(cursor.getTime() - 7 * 86400_000); }
    else break;
  }
  return streak;
}

/**
 * Israel's current calendar date (YYYY-MM-DD), DST-aware. This is what "today"
 * means everywhere in this app — the club is entirely in Israel, while every
 * server this runs on has a UTC clock.
 */
export function israelToday(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

/**
 * Israel's current calendar date as a Date pinned to local noon. Feed THIS to
 * `getActivityWeekStart`/`getPlanWeekStart`/`toISODate` instead of `new Date()`:
 * those read local date parts, so on a UTC server a raw `new Date()` gives the
 * UTC date, which between 00:00 and 03:00 Israel is still yesterday. Noon leaves
 * ±12h of slack, so the date can't drift again no matter where it's evaluated.
 *
 * Note this deliberately does NOT preserve the time of day — it answers "which
 * day is it in Israel", nothing finer. For the hour/minute use `israelNow`.
 */
export function israelDateAnchor(date: Date = new Date()): Date {
  return new Date(`${israelToday(date)}T12:00:00`);
}

/**
 * The plan week (Sunday, YYYY-MM-DD) that a date falls in — the one helper every
 * "which week is this?" call should use.
 *
 * There were SEVEN hand-rolled versions of this before it existed: five named
 * `sundayOf` (lib/academy/report, api/academy/segments, AcademyPlanComposer,
 * AcademyCompliance, components/academy/types) and two `getCurrentWeekSunday`
 * (dashboard/plan/new, dashboard/activities). The two families disagreed. The
 * `sundayOf` copies anchored on `Date.UTC(...getUTCFullYear(), ...)` and
 * subtracted `getUTCDay()`, i.e. they answered for the UTC calendar date — which
 * between 00:00 and 03:00 in Israel is still YESTERDAY, and when yesterday was a
 * Saturday that is a whole week off. So an athlete opening the app at 00:30 saw
 * the academy screens on last week while the planner and the activities page
 * (local-date based) were on this one. `israelDateAnchor` and `toISODate` above
 * were written to prevent exactly this and the copies simply predate them.
 *
 * Argument forms: omitted/null for "now"; a bare `YYYY-MM-DD`, which is already a
 * calendar date and so is pinned to local noon rather than re-resolved through a
 * timezone; a longer ISO string or a `Date`, both instants, resolved in Israel.
 */
export function planWeekStartOf(date?: string | Date | null): string {
  const anchor =
    date instanceof Date ? israelDateAnchor(date)
    : typeof date === 'string' && date.length >= 10
      ? (date.length === 10 ? new Date(`${date}T12:00:00`) : israelDateAnchor(new Date(date)))
      : israelDateAnchor();
  return getPlanWeekStart(anchor);
}

/** `weeks` whole weeks after (or before) a YYYY-MM-DD week start. */
export function shiftWeekStart(weekStart: string, weeks: number): string {
  return addDaysToDateStr(weekStart, weeks * 7);
}

/**
 * `days` days after (or before) a YYYY-MM-DD date, as YYYY-MM-DD.
 *
 * Local noon in, local date parts out, so a DST switch inside the span moves the
 * clock by an hour and never the date — which `toISOString().split('T')[0]` on a
 * midnight anchor would.
 */
export function addDaysToDateStr(dateStr: string, days: number): string {
  const d = new Date(`${dateStr.slice(0, 10)}T12:00:00`);
  d.setDate(d.getDate() + days);
  return toISODate(d);
}

/**
 * The seven days a week start covers, as a human date range ("8 בספט׳ – 14 בספט׳").
 *
 * Shared rather than local because the app now has TWO week windows on purpose —
 * the activity week (Monday) and the plan week (Sunday) — and the whole point of
 * printing the range is that a reader can tell which one they're looking at. Two
 * screens formatting the range two different ways would defeat that: the reason
 * report 66cd0d25 was filed is that the feed said 99.2 and the activities page
 * said 123.3 for "this week" and neither screen said which seven days it meant.
 *
 * `weekStart` is a YYYY-MM-DD week start of either flavour — the range is derived
 * from it, so this helper never needs to know which.
 */
export function formatWeekRange(weekStart: string, locale: string): string {
  const start = new Date(`${weekStart.slice(0, 10)}T12:00:00`);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  const dateLocale = locale === 'he' ? 'he-IL' : 'en-US';
  const opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
  return `${start.toLocaleDateString(dateLocale, opts)} – ${end.toLocaleDateString(dateLocale, opts)}`;
}

/**
 * Israel wall-clock parts (Asia/Jerusalem, DST-aware via Intl). weekday 0=Sun..6=Sat.
 * Used by the reminder scheduler so 'Mon 08:00' etc. resolve in Israel local time
 * regardless of the server's UTC clock or the IDT/IST switch.
 */
export function israelNow(date: Date = new Date()): { weekday: number; hour: number; minute: number } {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jerusalem',
    hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short',
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map(p => [p.type, p.value]));
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    weekday: weekdayMap[parts.weekday as string] ?? 0,
    hour: Number(parts.hour === '24' ? '0' : parts.hour),
    minute: Number(parts.minute),
  };
}

/**
 * Activity start_time is Garmin's `startTimeLocal` (the athlete's own wall-clock,
 * e.g. "2026-07-12 06:01:40") stored in a TIMESTAMPTZ column, which Postgres
 * reads as UTC. So the CORRECT local time is the timestamp's UTC wall-clock —
 * reading it in the viewer's zone double-shifts it (e.g. +3h in Israel).
 *
 * These helpers format/inspect an activity time by its UTC parts, giving back
 * the athlete's real local time regardless of where it's viewed.
 */
/**
 * Parses an activity start_time as UTC, whatever shape it arrives in.
 *
 * Postgres hands back `2026-07-12T06:01:40+00:00`, which `new Date()` reads as
 * UTC — but Garmin's own `startTimeLocal` is `2026-07-12 06:01:40`, with a space
 * and no offset, and JS parses THAT as the viewer's local time. In an Israel
 * browser that silently turns a 06:01 run into 03:01, which every helper below
 * then reports as the athlete's "local" time. Since both forms flow through the
 * app (the sync writes the raw Garmin string), normalise before reading parts.
 */
function parseActivityInstant(startTime: string): Date {
  const s = startTime.trim().replace(' ', 'T');
  return new Date(/(Z|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}Z`);
}

/**
 * The activity's start time on a 24-hour clock — "6:01", "18:30".
 *
 * Built from the parts rather than through a locale, because there is no locale
 * to ask: this runs in FeedCard, ActivityFeed, GroupRunCard and the plan
 * importer, and it used to hardcode `en-US`, which put an English "AM"/"PM"
 * inside otherwise-Hebrew lines on five screens ("היום ב-8:21 AM"). Israel reads
 * a 24-hour clock, so dropping the meridiem is not a compromise — it is the
 * right format, and it needs no locale plumbing to be correct.
 */
export function formatActivityTime(startTime: string): string {
  const d = parseActivityInstant(startTime);
  return `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/**
 * The activity's date as "Sat, Sep 5" / "שבת, 5 בספט׳".
 *
 * `locale` is threaded in because a date DOES need one — unlike the time above,
 * the weekday and month are words. Defaults to en-US so the server-side and
 * test callers keep their old output; every UI caller passes the viewer's.
 */
export function formatActivityDate(startTime: string, locale: string = 'en-US'): string {
  return parseActivityInstant(startTime).toLocaleDateString(locale, {
    weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC',
  });
}

/**
 * An activity's date in any `toLocaleDateString` shape — the caller's options, with
 * the timezone pinned to UTC because the athlete's wall clock IS the stored UTC
 * parts (CLAUDE.md). Without the pin an Israel browser reads a 22:30 run three
 * hours later, on the NEXT day.
 */
export function formatActivityDateWith(startTime: string, locale: string, options: Intl.DateTimeFormatOptions): string {
  return parseActivityInstant(startTime).toLocaleDateString(locale, { ...options, timeZone: 'UTC' });
}

/** Athlete-local hour (0-23) of an activity, for morning/evening labels etc. */
export function activityLocalHour(startTime: string): number {
  return parseActivityInstant(startTime).getUTCHours();
}

/** Athlete-local minutes since midnight (0..1439) of an activity, by its UTC parts. */
export function activityLocalMinutes(startTime: string): number {
  const d = parseActivityInstant(startTime);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** Athlete-local weekday (0=Sun..6=Sat) of an activity. */
export function activityLocalDay(startTime: string): number {
  return parseActivityInstant(startTime).getUTCDay();
}

/** Athlete-local calendar day (YYYY-MM-DD) of an activity, by its UTC parts. */
export function activityLocalDateStr(startTime: string): string {
  return parseActivityInstant(startTime).toISOString().split('T')[0];
}

/**
 * Activity-week (Monday) key for an activity's start_time — the Convention-A
 * counterpart to `getActivityWeekStart`, which must only ever be handed a real
 * calendar Date. Using that one here would double-shift: the athlete's local
 * time is already the timestamp's UTC wall-clock, so a 22:30 Sunday run read
 * through local getters in an Israel browser becomes 01:30 Monday and lands in
 * the WRONG WEEK. All arithmetic here stays in UTC parts, which makes it give
 * the same answer on the server and in any viewer's timezone.
 *
 * Monday by default because this is the watch's week — see `getActivityWeekStart`.
 * `startDay` exists for the member's own screens only (`athletes.week_start_day`,
 * migration 119); pass nothing anywhere numbers from two people meet. Never
 * compare the result against a PLAN week (`getPlanWeekStart`, `planWeekStartOf`,
 * `weekly_plans.week_start_date`): they are different Mondays/Sundays and the
 * equality just never holds.
 */
export function activityWeekStart(startTime: string, startDay: WeekStartDay = MONDAY_WEEK): string {
  const d = parseActivityInstant(startTime);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() - startDay + 7) % 7));
  return d.toISOString().split('T')[0];
}

/**
 * Which day word belongs in front of an activity's clock time — the "Today" in
 * Strava's "Today at 8:00 AM" feed header.
 *
 * This is the one place the two conventions meet on purpose: the activity side
 * is Convention A (its own wall-clock, read via UTC parts) while "today" is a
 * real Israeli calendar date. That's also why it can't be a date subtraction on
 * two Dates — one of them isn't a real instant. All arithmetic here is in UTC
 * parts off a noon anchor, so the answer doesn't depend on where it's evaluated.
 */
export function activityDayRelation(
  startTime: string,
  now: Date = new Date(),
): 'today' | 'yesterday' | 'older' {
  return dayKeyRelation(activityLocalDateStr(startTime), now);
}

/**
 * Same question as `activityDayRelation`, asked about a calendar day key
 * (YYYY-MM-DD) that has already been resolved — e.g. by `feedDayKey` below,
 * which has to fold activities and posts onto one axis first.
 */
export function dayKeyRelation(
  dayKey: string,
  now: Date = new Date(),
): 'today' | 'yesterday' | 'older' {
  const today = israelToday(now);
  if (dayKey === today) return 'today';
  const yesterday = new Date(`${today}T12:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  return dayKey === yesterday.toISOString().split('T')[0] ? 'yesterday' : 'older';
}

/**
 * Which calendar day a feed item belongs under, as an Israel-local YYYY-MM-DD.
 *
 * The feed is the one screen that stacks both timestamp conventions in a single
 * list, so grouping it needs both readings: an activity's `start_time` is
 * Convention A (the athlete's wall clock stored as if UTC, read via UTC parts),
 * while a post/achievement/announcement's `occurred_at` is a genuine instant and
 * has to be converted to the Israeli calendar date. Reading either one the
 * other's way puts a late-evening item under the wrong heading.
 */
export function feedDayKey(occurredAt: string, activityStartTime?: string | null): string {
  return activityStartTime ? activityLocalDateStr(activityStartTime) : israelToday(new Date(occurredAt));
}

/** Noon anchor for a YYYY-MM-DD key, safe to hand to a UTC-timezone formatter. */
export function dayKeyToDate(dayKey: string): Date {
  return new Date(`${dayKey}T12:00:00Z`);
}

export type GroupLevel = 'fast' | 'medium' | 'slow';

// The light system's three group hues: green / yellow / orange. Group 2 was sky
// blue here until 28.12 (ticket 164): it is the app's yellow now, so a pack has one
// colour everywhere. Kept at three unmistakably different hues rather than one ramp,
// because these are identity colours (which squad?), not a severity scale.
const groupColorMap = {
  fast: {
    bg: 'bg-accent-600/20',
    text: 'text-accent-900',
    border: 'border-accent-600/30',
    dot: 'bg-accent-600',
    badge: 'bg-accent-600/20 text-accent-900 border-accent-600/30',
    card: 'border-accent-600/40 bg-accent-600/10 hover:bg-accent-600/20',
    chip: { bg: 'bg-accent-600/15', text: 'text-accent-900', border: 'border-accent-600/20' },
    panel: { bg: 'bg-accent-600/10', border: 'border-accent-600/30', text: 'text-accent-900', badge: 'bg-accent-600/20', dot: 'bg-accent-600' },
  },
  medium: {
    bg: 'bg-pack-2/20',
    text: 'text-pack-2-ink',
    border: 'border-pack-2/30',
    dot: 'bg-pack-2',
    badge: 'bg-pack-2/20 text-pack-2-ink border-pack-2/30',
    card: 'border-pack-2/40 bg-pack-2/10 hover:bg-pack-2/20',
    chip: { bg: 'bg-pack-2/15', text: 'text-pack-2-ink', border: 'border-pack-2/20' },
    panel: { bg: 'bg-pack-2/10', border: 'border-pack-2/30', text: 'text-pack-2-ink', badge: 'bg-pack-2/20', dot: 'bg-pack-2' },
  },
  slow: {
    bg: 'bg-band-3/20',
    text: 'text-band-3-ink',
    border: 'border-band-3/30',
    dot: 'bg-band-3',
    badge: 'bg-band-3/20 text-band-3-ink border-band-3/30',
    card: 'border-band-3/40 bg-band-3/10 hover:bg-band-3/20',
    chip: { bg: 'bg-band-3/15', text: 'text-band-3-ink', border: 'border-band-3/20' },
    panel: { bg: 'bg-band-3/10', border: 'border-band-3/30', text: 'text-band-3-ink', badge: 'bg-band-3/20', dot: 'bg-band-3' },
  },
} as const;

/** The fourth pack's (lib/plans/pace-group). By the pack and not by a level: it is a slow pack too, and not pack 3. */
const fourthGroupColor = {
  bg: 'bg-pack-4/20',
  text: 'text-pack-4-ink',
  border: 'border-pack-4/30',
  dot: 'bg-pack-4',
  badge: 'bg-pack-4/20 text-pack-4-ink border-pack-4/30',
  card: 'border-pack-4/40 bg-pack-4/10 hover:bg-pack-4/20',
  chip: { bg: 'bg-pack-4/15', text: 'text-pack-4-ink', border: 'border-pack-4/20' },
  panel: { bg: 'bg-pack-4/10', border: 'border-pack-4/30', text: 'text-pack-4-ink', badge: 'bg-pack-4/20', dot: 'bg-pack-4' },
};

const defaultGroupColor = {
  bg: 'bg-ink-300/20',
  text: 'text-ink-500',
  border: 'border-ink-300/40',
  dot: 'bg-ink-300',
  badge: 'bg-ink-300/20 text-ink-500 border-ink-300/40',
  card: 'border-ink-300/50 bg-ink-300/10 hover:bg-ink-300/20',
  // A squad we don't recognise gets neutral ink, not a fourth hue — the three
  // above are the only group colours the app means anything by.
  chip: { bg: 'bg-ink-300/20', text: 'text-ink-500', border: 'border-ink-300/40' },
  panel: { bg: 'bg-ink-300/10', border: 'border-ink-300/30', text: 'text-ink-500', badge: 'bg-ink-300/20', dot: 'bg-ink-300' },
};

export function getGroupColors(level?: GroupLevel | null) {
  if (!level) return defaultGroupColor;
  return groupColorMap[level] || defaultGroupColor;
}

// ── Single source of truth for group identity, name → color/label ────────────
// Group 1 = green (fast), 2 = yellow (medium), 3 = orange (slow), and the one fourth pack teal. Any place
// that needs a group's display name or color MUST use this — do not re-derive
// inline (that's how two color schemes drifted apart).

// The hex twins of the class sets above (accent-600 / pack-2 / band-3 / pack-4), for dots
// and chart series that take an inline color rather than a class. These two lists
// have to move together.
export const GROUP_HEX = ['#16a34a', '#EAB308', '#FF5315', '#0E7490'] as const; // 1,2,3,4
// Yellow is 1.9:1 on white and white is 1.9:1 on it, so group 2 is never drawn as letters or as a thin line, and never carries
// white. The app's own answers (ios ThemePalette club2Ink, inkOnColor); groups 1 and 3 stay as they were.
/** A group's colour as text or as a thin line on a light surface. */
export const GROUP_INK_HEX = [GROUP_HEX[0], '#854D0E', GROUP_HEX[2], GROUP_HEX[3]] as const;
/** What is written on a fill of a group's colour. */
export const GROUP_ON_HEX = ['#ffffff', '#1D1E26', '#ffffff', '#ffffff'] as const;
const GROUP_LEVELS: GroupLevel[] = ['fast', 'medium', 'slow', 'slow'];

export interface ResolvedGroup {
  index: number;        // 0-based (0=Group 1); -1 if unknown
  displayName: string;  // "Group 1" | original name
  level: GroupLevel;
  hex: string;          // brand hex for dots/inline styles
  inkHex: string;       // the same as text or a thin line
  onHex: string;        // text on a fill of `hex`
  colors: ReturnType<typeof getGroupColors>; // Tailwind class set
}

// Hex for a squad resolveGroup doesn't recognise: ink-300, the same neutral the
// class set (defaultGroupColor.dot = bg-ink-300) already uses, so a dot drawn
// from `hex` and a chip drawn from `colors` agree instead of the dot turning
// group 2's blue.
export const GROUP_NEUTRAL_HEX = '#BBBBBB';

// Lowercase, strip accents and Hebrew niqqud, and fold any run of whitespace
// (incl. NBSP), hyphens or underscores into one space.
function normaliseGroupName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u0591-\u05c7]/g, '')
    .toLowerCase()
    .replace(/[\s\u00a0_-]+/g, ' ')
    .trim();
}

// A token only counts when it stands on its own: not glued to a letter or digit
// on either side, so "Group 10", "Group Academy" and "Subgroup B" don't match.
const NOT_WORD_BEFORE = '(?<![a-z0-9\u05d0-\u05ea])';
const NOT_WORD_AFTER = '(?![a-z0-9\u05d0-\u05ea])';
// group|דבוקה|קבוצה + 1-4 / a-c / א-ג, optional space between ("Group1" too).
const GROUP_TOKEN = new RegExp(`${NOT_WORD_BEFORE}(?:group|\u05d3\u05d1\u05d5\u05e7\u05d4|\u05e7\u05d1\u05d5\u05e6\u05d4) ?([1-4a-c\u05d0-\u05d2])${NOT_WORD_AFTER}`, 'g');
// SUB 2:30 / 2:35 / 2:45 / 2:50, with ':' or '.' or nothing, optional space after SUB.
const SUB_TOKEN = new RegExp(`${NOT_WORD_BEFORE}sub ?2[:.]?(30|35|45|50)${NOT_WORD_AFTER}`, 'g');
const GROUP_KEY: Record<string, number> = {
  '1': 0, a: 0, '\u05d0': 0,
  '2': 1, b: 1, '\u05d1': 1,
  '3': 2, c: 2, '\u05d2': 2,
  '4': 3,
  '30': 0, '35': 1, '45': 2, '50': 3,
};

const colorsOfIndex = (index: number) => (index === 3 ? fourthGroupColor : index >= 0 && GROUP_LEVELS[index] ? getGroupColors(GROUP_LEVELS[index]) : defaultGroupColor);

/**
 * Which of a plan's three lists goes with a pack's index (`resolveGroup().index`), 1-3; null = no pack. The fourth pack reads pack 3's.
 * For a list or a pace only: a label, a colour or a count is by `index + 1`, which is 4 there.
 */
export const listOfIndex = (index: number): 1 | 2 | 3 | null => (index < 0 ? null : (Math.min(index + 1, 3) as 1 | 2 | 3));

/**
 * Map a raw group name (e.g. "Group A - SUB 2:30", "דבוקה 2", "קבוצה ג") to
 * canonical group identity. Matches whole tokens only, after normalising case,
 * spacing and niqqud. When a name carries aliases for two different groups
 * ("Group A - SUB 2:35") the lowest group wins, as it always has.
 */
export function resolveGroup(name?: string | null): ResolvedGroup {
  const n = normaliseGroupName(name || '');
  const found = new Set<number>();
  for (const re of [GROUP_TOKEN, SUB_TOKEN]) {
    for (const m of n.matchAll(re)) found.add(GROUP_KEY[m[1]]);
  }
  const index = found.size ? Math.min(...found) : -1;

  // An unknown squad still reports level 'medium' (the type has no "none"), but
  // its hex and classes are both the neutral ink.
  const level = index >= 0 ? GROUP_LEVELS[index] : 'medium';
  return {
    index,
    displayName: index >= 0 ? `Group ${index + 1}` : (name || '').trim(),
    level,
    hex: index >= 0 ? GROUP_HEX[index] : GROUP_NEUTRAL_HEX,
    inkHex: index >= 0 ? GROUP_INK_HEX[index] : GROUP_NEUTRAL_HEX,
    onHex: index >= 0 ? GROUP_ON_HEX[index] : '#ffffff',
    colors: colorsOfIndex(index),
  };
}

/** Convenience: canonical display name only. */
export function groupDisplayName(name?: string | null): string {
  return resolveGroup(name).displayName;
}

/**
 * A squad's chip colours, resolved from its NAME.
 *
 * Three pages (athletes, academy, groups) each carried their own copy of this
 * table. Two of them keyed it on the literal string `'Group 1'`, so the moment a
 * coach renames a squad to anything real the chip fell through to neutral grey —
 * and the club's squads are in fact named "SUB 2:30" and friends. Going through
 * resolveGroup means every alias the rest of the app understands works here too.
 *
 * Returns null for no name at all, which is the "render no chip" signal those
 * pages already used.
 */
export function getGroupChip(name?: string | null) {
  if (!name) return null;
  return resolveGroup(name).colors.chip;
}

/**
 * A squad's panel colours by 0-based index, for the callers that already know
 * which of the squads they're drawing and have no name to hand.
 */
export function getGroupPanel(index: number) {
  return colorsOfIndex(index).panel;
}

/**
 * ASCII slug from a free-text name — lowercase, non-alphanumerics collapsed to
 * a single underscore, leading/trailing underscores trimmed. Used to derive a
 * stable machine `code` (e.g. badges.code) from an admin-typed display name
 * instead of asking the admin to type one. Hebrew (or any non-Latin) input
 * slugifies to '' — callers should fall back to a generic prefix + suffix in
 * that case.
 */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // strip accents (combining diacritical marks)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

// A plan is "new" for a couple of days after it's first pushed \u2014 long enough
// to catch someone who doesn't open the app daily, short enough that it
// doesn't linger once everyone's had a chance to see it. Not athlete-specific
// (no per-athlete read state exists), but a reasonable proxy since a coach
// typically pushes a given week's plan once.
const NEW_PLAN_WINDOW_MS = 48 * 60 * 60 * 1000;
export function isRecentlyPublished(publishedAt?: string | null): boolean {
  if (!publishedAt) return false;
  return Date.now() - new Date(publishedAt).getTime() < NEW_PLAN_WINDOW_MS;
}

/** The club group as the app, the mails and the WhatsApp approval text name packs: "Group 2" / "SUB 2:35" → "דבוקה 2"; anything else as written. */
export function memberPackName(name?: string | null): string {
  const g = resolveGroup(name);
  return g.index >= 0 ? `דבוקה ${g.index + 1}` : (name || '').trim();
}

/**
 * The pack chip on a profile: "דבוקה 1"–"דבוקה 4" for the club's groups, the same
 * numbering the feed's standings use and the academy's bands continue ("דבוקה 4"–"דבוקה 9").
 * It used to print the roster's "Group 2" in English. An academy trainee shows their
 * band instead: "דבוקה 1 · דבוקה 6" side by side would contradict itself.
 */
export function profilePackChip(groupName: string | null | undefined, academyBandName: string | null | undefined): string | null {
  if (academyBandName) return null;
  return groupName ? memberPackName(groupName) : null;
}

