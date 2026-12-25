/**
 * T94b — the runner's weekly summary ("השבוע שלך") for the native week screen, its editor and
 * the Saturday/Sunday push. Pure: no DB, no clock reads (server.ts / sender.ts feed it).
 *
 * The week range here is the FEATURE's own anchor, chosen per runner (club default Sunday–Saturday,
 * the plan week; or Monday–Sunday, the watch's week). It does NOT touch the app's activity-week
 * rule (leaderboards, weekly km — CLAUDE.md "Week starts — TWO anchors"): nothing outside
 * lib/week-summary reads these settings.
 *
 * Rules (owner, 11.12):
 *  - The push goes out on the range's LAST day: Sunday–Saturday → Saturday, Monday–Sunday → Sunday,
 *    at the runner's time (default 10:00, Israel time).
 *  - The runner's own setting beats the club default field by field; a reset drops the runner's
 *    row so the club default shows again.
 *  - A number the server has no data for is null and its row is hidden — never 0.
 *  - Strava-only weeks carry runs + km only (no time, no calories, no wellness).
 */
import { addDays } from '@/lib/week-story/model';

export type WeekRange = 'sunSat' | 'monSun';
export const WEEK_RANGES: readonly WeekRange[] = ['sunSat', 'monSun'];

/** The card on the week screen. */
export type CardStyle = 'list' | 'tiles' | 'share' | 'rows';
export const CARD_STYLES: readonly CardStyle[] = ['list', 'tiles', 'share', 'rows'];

/** The share image's look. */
export type ImageStyle = 'dark' | 'light' | 'group' | 'rows';
export const IMAGE_STYLES: readonly ImageStyle[] = ['dark', 'light', 'group', 'rows'];

/** Optional rows. Runs + km are always shown and are not switchable. */
export interface SummaryRows {
  time: boolean;
  delta: boolean;
  calories: boolean;
  sleep: boolean;
  restingHR: boolean;
}
export const ROW_KEYS: readonly (keyof SummaryRows)[] = ['time', 'delta', 'calories', 'sleep', 'restingHR'];

export interface WeekSummarySettings {
  cardStyle: CardStyle;
  imageStyle: ImageStyle;
  /** What the card on the week screen shows. */
  rows: SummaryRows;
  /** What goes on the share image. Sleep and resting HR are off by default (health data). */
  shareRows: SummaryRows;
  range: WeekRange;
  /** Israel wall clock, "HH:MM". */
  notifyAt: string;
  notify: boolean;
}

/** A partial setting as stored (runner: athletes.notification_prefs.weekSummary; club: app_settings). */
export type StoredSettings = Partial<Omit<WeekSummarySettings, 'rows' | 'shareRows'>> & {
  rows?: Partial<SummaryRows>;
  shareRows?: Partial<SummaryRows>;
};

export const DEFAULT_SETTINGS: WeekSummarySettings = {
  cardStyle: 'list',
  imageStyle: 'dark',
  rows: { time: true, delta: true, calories: false, sleep: true, restingHR: true },
  shareRows: { time: true, delta: true, calories: false, sleep: false, restingHR: false },
  range: 'sunSat',
  notifyAt: '10:00',
  notify: true,
};

/** The app_settings key of the club default (JSON text, StoredSettings). */
export const CLUB_DEFAULT_KEY = 'week_summary_default';
/** The app_settings key that turns the push LIVE. Anything but exactly 'on' = dry run. */
export const PUSH_LIVE_KEY = 'week_summary_push';
export const FEATURE_KEY = 'native_week_summary' as const;
/** Push kind, and the URL the push opens (the native app routes it to the editor). */
export const PUSH_KIND = 'week_summary';
/** With the week the summary is about: tapped a week later, the link must not open the next one. Phones read `summary` alone and ignore the rest. */
export const editorUrl = (weekStart: string) => `/dashboard/my-week?summary=edit&weekStart=${weekStart}`;
/** Rows the server does not have today; the client hides them rather than showing a placeholder. */
export const UNSUPPORTED_FIELDS = ['sleepScore', 'steps', 'stress'] as const;

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const isTime = (v: unknown): v is string => typeof v === 'string' && TIME.test(v);
export const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

const isRange = (v: unknown): v is WeekRange => typeof v === 'string' && (WEEK_RANGES as readonly string[]).includes(v);
const isCardStyle = (v: unknown): v is CardStyle => typeof v === 'string' && (CARD_STYLES as readonly string[]).includes(v);
const isImageStyle = (v: unknown): v is ImageStyle => typeof v === 'string' && (IMAGE_STYLES as readonly string[]).includes(v);

/** 0 = Sunday … 6 = Saturday: the weekday a range's week starts on. */
export const startWeekday = (r: WeekRange) => (r === 'sunSat' ? 0 : 1);
/** The weekday the push goes out: the range's last day. */
export const sendWeekday = (r: WeekRange) => (r === 'sunSat' ? 6 : 0);

const weekdayOf = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay();

export interface RangeWindow { range: WeekRange; weekStart: string; weekEnd: string }

/** The week of `range` that contains `day` (YYYY-MM-DD). */
export function windowContaining(range: WeekRange, day: string): RangeWindow {
  const back = (weekdayOf(day) - startWeekday(range) + 7) % 7;
  const weekStart = addDays(day, -back);
  return { range, weekStart, weekEnd: addDays(weekStart, 6) };
}

/** A window from a client's `weekStart`: it must fall on the range's first weekday. */
export function windowFrom(range: WeekRange, weekStart: string): RangeWindow | null {
  if (weekdayOf(weekStart) !== startWeekday(range)) return null;
  return { range, weekStart, weekEnd: addDays(weekStart, 6) };
}

function rowsFrom(v: unknown): Partial<SummaryRows> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Partial<SummaryRows> = {};
  for (const k of ROW_KEYS) {
    const x = (v as Record<string, unknown>)[k];
    if (typeof x === 'boolean') out[k] = x;
  }
  return Object.keys(out).length ? out : undefined;
}

/** What is valid of a stored or posted setting; anything unknown or malformed is dropped. */
export function cleanStored(v: unknown): StoredSettings {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const o = v as Record<string, unknown>;
  const out: StoredSettings = {};
  if (isCardStyle(o.cardStyle)) out.cardStyle = o.cardStyle;
  if (isImageStyle(o.imageStyle)) out.imageStyle = o.imageStyle;
  if (isRange(o.range)) out.range = o.range;
  if (isTime(o.notifyAt)) out.notifyAt = o.notifyAt;
  if (typeof o.notify === 'boolean') out.notify = o.notify;
  const rows = rowsFrom(o.rows);
  if (rows) out.rows = rows;
  const shareRows = rowsFrom(o.shareRows);
  if (shareRows) out.shareRows = shareRows;
  return out;
}

/**
 * Validates a PUT body. Returns the clean setting, or the first problem found — a body that
 * names a field must name it correctly (a typo is a 400, not a silent no-op).
 */
export function parseSettingsBody(v: unknown): { ok: true; value: StoredSettings } | { ok: false; error: string } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: 'body must be an object' };
  const o = v as Record<string, unknown>;
  if ('cardStyle' in o && !isCardStyle(o.cardStyle)) return { ok: false, error: `cardStyle must be one of ${CARD_STYLES.join('|')}` };
  if ('imageStyle' in o && !isImageStyle(o.imageStyle)) return { ok: false, error: `imageStyle must be one of ${IMAGE_STYLES.join('|')}` };
  if ('range' in o && !isRange(o.range)) return { ok: false, error: 'range must be sunSat|monSun' };
  if ('notifyAt' in o && !isTime(o.notifyAt)) return { ok: false, error: 'notifyAt must be HH:MM' };
  if ('notify' in o && typeof o.notify !== 'boolean') return { ok: false, error: 'notify must be true or false' };
  for (const k of ['rows', 'shareRows'] as const) {
    if (!(k in o)) continue;
    const r = o[k];
    if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, error: `${k} must be an object` };
    for (const [rk, rv] of Object.entries(r as Record<string, unknown>)) {
      if (!(ROW_KEYS as readonly string[]).includes(rk) || typeof rv !== 'boolean') return { ok: false, error: `${k}.${rk} must be a known row with true or false` };
    }
  }
  const value = cleanStored(o);
  if (!Object.keys(value).length) return { ok: false, error: 'nothing to change' };
  return { ok: true, value };
}

/** Built-in ← club default ← the runner's own, field by field. The runner always wins. */
export function effectiveSettings(club: StoredSettings | null, mine: StoredSettings | null): WeekSummarySettings {
  const c = club ?? {}, m = mine ?? {};
  return {
    ...DEFAULT_SETTINGS,
    ...withoutRows(c),
    ...withoutRows(m),
    rows: { ...DEFAULT_SETTINGS.rows, ...c.rows, ...m.rows },
    shareRows: { ...DEFAULT_SETTINGS.shareRows, ...c.shareRows, ...m.shareRows },
  };
}

function withoutRows(s: StoredSettings): Partial<WeekSummarySettings> {
  const { rows: _r, shareRows: _s, ...rest } = s;
  void _r; void _s;
  return rest;
}

/** Merge a change into a stored setting (rows merged key by key). */
export function mergeStored(prev: StoredSettings | null, change: StoredSettings): StoredSettings {
  const p = prev ?? {};
  const out: StoredSettings = { ...p, ...withoutRows(change) };
  if (change.rows || p.rows) out.rows = { ...p.rows, ...change.rows };
  if (change.shareRows || p.shareRows) out.shareRows = { ...p.shareRows, ...change.shareRows };
  return out;
}

/**
 * Is the push due for this runner at this Israel moment? On the range's send day, from
 * notifyAt to the end of that day — so a missed tick only delays it; the ledger keeps it to one.
 * Returns the week it is about (the one closing that day), or null.
 */
export function dueWindow(s: WeekSummarySettings, today: string, minuteOfDay: number): RangeWindow | null {
  if (!s.notify) return null;
  if (weekdayOf(today) !== sendWeekday(s.range)) return null;
  if (minuteOfDay < minutesOf(s.notifyAt)) return null;
  return windowContaining(s.range, today);
}

export const ledgerTag = (athleteId: string, w: RangeWindow) => `weekSummary:${athleteId}:${w.weekEnd}`;

// ── The numbers ───────────────────────────────────────────────────────────────

export interface SummaryActivity {
  /** The run's own local date (start_time is wall clock, CLAUDE.md). */
  day: string;
  meters: number;
  seconds: number;
  calories: number | null;
  source: string | null;
}
export interface WellnessDay { date: string; sleep_seconds: number | null; resting_hr: number | null }

export interface MeWeekSummary {
  window: RangeWindow;
  runs: number;
  km: number;
  /** Per day of the window, first day first. */
  dayKm: number[];
  /** Null on a Strava-only week. */
  runSeconds: number | null;
  /** Sum over the week's Garmin runs that reported calories; null when none did. */
  runCalories: number | null;
  /** Average per recorded night, hours (1 decimal); null without a recorded night. */
  sleepHours: number | null;
  /** The same average in whole minutes (the card prints h:mm); null with sleepHours. */
  sleepMinutes: number | null;
  /** Per night of the window, hours, null for a night with no record; null when no night at all. */
  sleepNights: (number | null)[] | null;
  restingHr: number | null;
  lastWeek: { km: number | null; runs: number; restingHr: number | null };
  sources: { garmin: boolean; strava: boolean };
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const inWindow = (day: string, w: { weekStart: string; weekEnd: string }) => day >= w.weekStart && day <= w.weekEnd;

/**
 * `acts`: qualifying runs from the week before the window through its last day.
 * `wellness`: the athlete's nights over the same span. Null when the window has no run.
 */
export function buildMeSummary(w: RangeWindow, acts: SummaryActivity[], wellness: WellnessDay[]): MeWeekSummary | null {
  const mine = acts.filter((a) => inWindow(a.day, w));
  if (!mine.length) return null;
  const prevW = { weekStart: addDays(w.weekStart, -7), weekEnd: addDays(w.weekEnd, -7) };
  const prev = acts.filter((a) => inWindow(a.day, prevW));

  const garminRuns = mine.filter((a) => a.source === 'garmin');
  const garmin = garminRuns.length > 0;
  const strava = mine.some((a) => a.source === 'strava');
  const days = Array.from({ length: 7 }, (_, i) => addDays(w.weekStart, i));
  const cal = garminRuns.map((a) => a.calories).filter((c): c is number => c != null && Number.isFinite(c) && c > 0);

  // Wellness comes off the watch: a week with no Garmin run has none on the card either.
  const secs = garmin ? days.map((d) => {
    const s = wellness.find((x) => x.date === d)?.sleep_seconds;
    return s != null && s > 0 ? s : null;
  }) : [];
  const nights = secs.map((s) => (s == null ? null : r1(s / 3600)));
  const recordedSecs = secs.filter((n): n is number => n != null);
  const hrOf = (span: { weekStart: string; weekEnd: string }) => {
    const v = avg(wellness.filter((x) => inWindow(x.date, span) && x.resting_hr != null && x.resting_hr > 0).map((x) => x.resting_hr as number));
    return v == null ? null : Math.round(v);
  };
  const lastKm = r1(prev.reduce((s, a) => s + a.meters, 0) / 1000);

  return {
    window: w,
    runs: mine.length,
    km: r1(mine.reduce((s, a) => s + a.meters, 0) / 1000),
    dayKm: days.map((d) => r1(mine.filter((a) => a.day === d).reduce((s, a) => s + a.meters, 0) / 1000)),
    runSeconds: garmin ? Math.round(mine.reduce((s, a) => s + a.seconds, 0)) : null,
    runCalories: cal.length ? Math.round(cal.reduce((s, c) => s + c, 0)) : null,
    sleepHours: recordedSecs.length ? r1((avg(recordedSecs) as number) / 3600) : null,
    sleepMinutes: recordedSecs.length ? Math.round((avg(recordedSecs) as number) / 60) : null,
    sleepNights: recordedSecs.length ? nights : null,
    restingHr: garmin ? hrOf(w) : null,
    lastWeek: { km: lastKm > 0 ? lastKm : null, runs: prev.length, restingHr: garmin ? hrOf(prevW) : null },
    sources: { garmin, strava },
  };
}

/** The push text. Gender-neutral Hebrew; English for an English-locale runner. */
export function pushCopy(locale: 'he' | 'en', s: MeWeekSummary): { title: string; body: string } {
  const km = s.km.toFixed(1);
  if (locale === 'en') {
    return { title: 'Your week is ready', body: `${km} km, ${s.runs} ${s.runs === 1 ? 'run' : 'runs'}. Tap to edit and share.` };
  }
  return { title: 'השבוע שלך מוכן', body: `${km} ק״מ, ${s.runs === 1 ? 'ריצה אחת' : `${s.runs} ריצות`}. לחיצה לעריכה ושיתוף.` };
}
