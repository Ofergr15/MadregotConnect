/**
 * Weather at a session's start — for the native "next workout" card (Ofer, 2026-11-21: only on
 * group-practice days and the long run; the client decides which days ask).
 *
 * Open-Meteo forecast, no key (free tier: non-commercial use only). One upstream call per place
 * (lat/lon rounded to 0.01°, ~1 km) and DATE, cached for an hour: it carries the start hour, the hours around it,
 * sunrise / sunset and the day's range, so a whole squad opening the tab costs one call.
 * `time` is Israel wall-clock `YYYY-MM-DDTHH:MM` — the same shape as a plan's start time.
 *
 * Privacy: only a rounded cell reaches Open-Meteo, never who asked. Coordinates are not logged, stored or echoed back.
 * Unknown stays `null`, never 0.
 */
import { CLUB_SPOTS } from '@/lib/runs/meetups';

export interface WeatherHour {
  time: string;          // YYYY-MM-DDTHH:00, Israel local
  tempC: number;
  precipProb: number | null;
}

export interface WeatherAt {
  time: string;          // YYYY-MM-DDTHH:00, Israel local
  tempC: number;
  feelsC: number | null;
  humidity: number | null;
  precipProb: number | null;
  windKmh: number | null;
  /** WMO weather code (0 clear … 95 thunder). */
  code: number | null;
  /** YYYY-MM-DDTHH:MM, Israel local. */
  sunrise: string | null;
  sunset: string | null;
  /** The start is before sunrise or at / after sunset; null when either is unknown. */
  dark: boolean | null;
  /** When Open-Meteo was read (ISO, UTC) — a cached answer keeps its own time. */
  fetchedAt: string;
  /** The hour before the start through three hours after it (cut at the ends of the day). */
  hours: WeatherHour[];
}

/** A date with no start time: the day's range, no "at the start" number. */
export interface WeatherDaily {
  date: string;
  minC: number;
  maxC: number;
  precipProbMax: number | null;
  windMaxKmh: number | null;
  sunrise: string | null;
  sunset: string | null;
  fetchedAt: string;
}

/** Which rule picked the place: the plan's meeting point, the member's last-run area, the club's default. */
export type PlaceSource = 'plan' | 'lastRun' | 'club';
export interface WeatherPlace { lat: number; lon: number; placeSource: PlaceSource | null; placeName: string | null }

export function parseQuery(q: URLSearchParams): { lat: number; lon: number; date: string; hour: number } | string {
  const lat = Number(q.get('lat')), lon = Number(q.get('lon')), time = q.get('time') || '';
  if (!q.get('lat') || !Number.isFinite(lat) || lat < -90 || lat > 90) return 'lat';
  if (!q.get('lon') || !Number.isFinite(lon) || lon < -180 || lon > 180) return 'lon';
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):\d{2}$/.exec(time);
  if (!m || Number(m[2]) > 23) return 'time';
  return { lat: round(lat, 100), lon: round(lon, 100), date: m[1], hour: Number(m[2]) };
}

export interface WeatherAsk extends WeatherPlace {
  date: string;
  /** null = no start time is known: the day's range. */
  start: { hour: number; minute: number } | null;
}

/**
 * The whole question. On top of `lat`, `lon`, `time`:
 * - `time=YYYY-MM-DD`, or `daily=1` beside a full time: the day's range. (`daily=1` lets the app ask a server that
 *   doesn't know dates without a time and get an answer it can recognise, not a 400.)
 * - `place`: the meeting point as the coach wrote it; a club spot in it wins over lat/lon.
 * - `src=club | lastRun`: which rule the client used. A last-run area is rounded to 0.1° (~10 km) before anything else.
 */
export function parseAsk(q: URLSearchParams): WeatherAsk | string {
  const time = q.get('time') || '';
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(time);
  const full = new URLSearchParams(q);
  if (dateOnly) full.set('time', `${time}T12:00`);
  const base = parseQuery(full);
  if (typeof base === 'string') return base;
  if (!realDate(base.date)) return 'time';
  const minute = Number(time.slice(14, 16) || 0);
  if (minute > 59) return 'time';
  const place = resolvePlace(base, q.get('place'), q.get('src'));
  const daily = dateOnly || q.get('daily') === '1';
  return { ...place, date: base.date, start: daily ? null : { hour: base.hour, minute } };
}

function realDate(date: string): boolean {
  const d = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === date;
}

const round = (v: number, per: number) => Math.round(v * per) / per;
/** פארק הירקון: where the club trains when the plan names no meeting point. */
const DEFAULT_SPOT = CLUB_SPOTS[2];

export function resolvePlace(at: { lat: number; lon: number }, place: string | null, src: string | null): WeatherPlace {
  const spot = place ? CLUB_SPOTS.find((s) => place.includes(s.name)) : undefined;
  if (spot) return { ...cell(spot), placeSource: 'plan', placeName: spot.name };
  if (src === 'club') return { ...cell(DEFAULT_SPOT), placeSource: 'club', placeName: DEFAULT_SPOT.name };
  // Someone's own running area: coarse, and never given a name.
  if (src === 'lastRun') return { lat: round(at.lat, 10), lon: round(at.lon, 10), placeSource: 'lastRun', placeName: null };
  const known = CLUB_SPOTS.find((s) => cell(s).lat === round(at.lat, 100) && cell(s).lon === round(at.lon, 100));
  return { lat: round(at.lat, 100), lon: round(at.lon, 100), placeSource: null, placeName: known?.name ?? null };
}

function cell(s: { lat: number; lng: number }) {
  return { lat: round(s.lat, 100), lon: round(s.lng, 100) };
}

/** Forecast covers today … +15 days; anything else is not answerable. */
export function inRange(date: string, today: string): boolean {
  const d = Date.parse(`${date}T00:00:00Z`), t = Date.parse(`${today}T00:00:00Z`);
  return d >= t && d <= t + 15 * 86_400_000;
}

// MARK: one read of the provider per place and date

type Series = Record<string, unknown[] | undefined>;
interface DayForecast { hourly: Series; daily: Series; fetchedAt: string }

const TTL_MS = 60 * 60_000;
const cache = new Map<string, { at: number; value: DayForecast }>();
/** A squad opening the tab at once shares the first one's call. */
const reading = new Map<string, Promise<DayForecast | null>>();

export function cacheKey(lat: number, lon: number, date: string) {
  return `${lat.toFixed(2)},${lon.toFixed(2)}@${date}`;
}

const HOURLY = 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation_probability,wind_speed_10m,weather_code';
const DAILY = 'sunrise,sunset,temperature_2m_min,temperature_2m_max,precipitation_probability_max,wind_speed_10m_max';

async function dayForecast(lat: number, lon: number, date: string, fetcher: typeof fetch, now: number): Promise<DayForecast | null> {
  const k = cacheKey(lat, lon, date);
  const hit = cache.get(k);
  if (hit && now - hit.at < TTL_MS) return hit.value;
  const running = reading.get(k);
  if (running) return running;
  const read = readDay(lat, lon, date, fetcher, now).then((value) => {
    if (value) {                                     // upstream trouble is not cached
      cache.delete(k);
      cache.set(k, { at: now, value });
      if (cache.size > 500) cache.delete(cache.keys().next().value!);
    }
    return value;
  }).finally(() => { reading.delete(k); });
  reading.set(k, read);
  return read;
}

/** Never throws: a provider that is down, slow or answers something else is `null`. */
async function readDay(lat: number, lon: number, date: string, fetcher: typeof fetch, now: number): Promise<DayForecast | null> {
  const q = `latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}&hourly=${HOURLY}&daily=${DAILY}&timezone=Asia%2FJerusalem&start_date=${date}&end_date=${date}`;
  try {
    const res = await fetcher(`https://api.open-meteo.com/v1/forecast?${q}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const j: unknown = await res.json();
    const hourly = series(j, 'hourly'), daily = series(j, 'daily');
    if (!Array.isArray(hourly.time)) return null;
    return { hourly, daily, fetchedAt: new Date(now).toISOString() };
  } catch { return null; }
}

function series(j: unknown, key: string): Series {
  const v = j && typeof j === 'object' ? (j as Record<string, unknown>)[key] : null;
  if (!v || typeof v !== 'object') return {};
  return Object.fromEntries(Object.entries(v).filter(([, a]) => Array.isArray(a))) as Series;
}

function num(a: unknown[] | undefined, i: number): number | null {
  const v = a?.[i];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** "2026-12-24T06:36" of this very date, or null. */
function clock(a: unknown[] | undefined, i: number, date: string): string | null {
  const v = a?.[i];
  return typeof v === 'string' && v.startsWith(`${date}T`) && v.length >= 16 ? v.slice(0, 16) : null;
}

const pad = (n: number) => String(n).padStart(2, '0');

function pickHour(f: DayForecast, date: string, hour: number, minute: number): WeatherAt | null {
  const h = f.hourly, times = h.time ?? [];
  const time = `${date}T${pad(hour)}:00`;
  const i = times.indexOf(time);
  const tempC = num(h.temperature_2m, i);
  if (i < 0 || tempC === null) return null;
  const d = (f.daily.time ?? []).indexOf(date);
  const sunrise = clock(f.daily.sunrise, d, date), sunset = clock(f.daily.sunset, d, date);
  const start = `${date}T${pad(hour)}:${pad(minute)}`;
  const hours: WeatherHour[] = [];
  for (let at = hour - 1; at <= hour + 3; at++) {
    if (at < 0 || at > 23) continue;
    const key = `${date}T${pad(at)}:00`, n = times.indexOf(key), t = num(h.temperature_2m, n);
    if (t !== null) hours.push({ time: key, tempC: t, precipProb: num(h.precipitation_probability, n) });
  }
  return { time, tempC, feelsC: num(h.apparent_temperature, i), humidity: num(h.relative_humidity_2m, i),
    precipProb: num(h.precipitation_probability, i), windKmh: num(h.wind_speed_10m, i), code: num(h.weather_code, i),
    sunrise, sunset, dark: sunrise && sunset ? start < sunrise || start >= sunset : null, fetchedAt: f.fetchedAt, hours };
}

export async function weatherAt(lat: number, lon: number, date: string, hour: number,
  fetcher: typeof fetch = fetch, now = Date.now(), minute = 0): Promise<WeatherAt | null> {
  const f = await dayForecast(lat, lon, date, fetcher, now);
  return f && pickHour(f, date, hour, minute);
}

export async function weatherDaily(lat: number, lon: number, date: string,
  fetcher: typeof fetch = fetch, now = Date.now()): Promise<WeatherDaily | null> {
  const f = await dayForecast(lat, lon, date, fetcher, now);
  if (!f) return null;
  const d = f.daily, i = (d.time ?? []).indexOf(date);
  const minC = num(d.temperature_2m_min, i), maxC = num(d.temperature_2m_max, i);
  if (minC === null || maxC === null) return null;
  return { date, minC, maxC, precipProbMax: num(d.precipitation_probability_max, i), windMaxKmh: num(d.wind_speed_10m_max, i),
    sunrise: clock(d.sunrise, i, date), sunset: clock(d.sunset, i, date), fetchedAt: f.fetchedAt };
}

export function __resetWeatherCache() { cache.clear(); reading.clear(); }
