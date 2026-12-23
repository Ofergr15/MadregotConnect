import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { __resetWeatherCache, parseAsk, resolvePlace, weatherAt, weatherDaily } from '@/lib/weather/at';

const requireMember = vi.fn<(r: Request) => Promise<Response | null>>(async () => null);
vi.mock('@/lib/auth/self-or-staff', () => ({ requireMember: (r: Request) => requireMember(r) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-12-23' }));

const DATE = '2026-12-24';
const hours = Array.from({ length: 24 }, (_, h) => `${DATE}T${String(h).padStart(2, '0')}:00`);
const day = {
  hourly: { time: hours, temperature_2m: hours.map((_, h) => h), apparent_temperature: hours.map((_, h) => h - 2),
    relative_humidity_2m: hours.map(() => 60), precipitation_probability: hours.map(() => 20), wind_speed_10m: hours.map(() => 14), weather_code: hours.map(() => 1) },
  daily: { time: [DATE], sunrise: [`${DATE}T06:36`], sunset: [`${DATE}T16:41`], temperature_2m_min: [11], temperature_2m_max: [17],
    precipitation_probability_max: [20], wind_speed_10m_max: [18] },
};
const ok = (body: unknown = day) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body)));
const url = (f: ReturnType<typeof ok>) => String(f.mock.calls[0][0]);
const ask = (s: string) => parseAsk(new URLSearchParams(s));

beforeEach(() => { __resetWeatherCache(); requireMember.mockResolvedValue(null); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the start hour', () => {
  it('knows whether the start is dark, to the minute', async () => {
    const f = ok();
    const dark = async (h: number, m: number) => (await weatherAt(32.1, 34.81, DATE, h, f, 0, m))?.dark;
    expect(await dark(6, 35)).toBe(true);
    expect(await dark(6, 36)).toBe(false);
    expect(await dark(16, 40)).toBe(false);
    expect(await dark(16, 41)).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);   // one read answers every start on that day
  });

  it('gives the hour before through three hours after, cut at the ends of the day', async () => {
    const f = ok();
    const at = async (h: number) => (await weatherAt(32.1, 34.81, DATE, h, f, 0))?.hours.map((x) => x.time.slice(11, 13));
    expect(await at(18)).toEqual(['17', '18', '19', '20', '21']);
    expect(await at(0)).toEqual(['00', '01', '02', '03']);
    expect(await at(22)).toEqual(['21', '22', '23']);
  });

  it('keeps the time of the read on a cached answer, and reads again after an hour', async () => {
    const f = ok(), t0 = Date.parse('2026-12-23T12:05:00Z');
    const first = await weatherAt(32.1, 34.81, DATE, 18, f, t0);
    const later = await weatherAt(32.1, 34.81, DATE, 18, f, t0 + 59 * 60_000);
    expect(first?.fetchedAt).toBe('2026-12-23T12:05:00.000Z');
    expect(later?.fetchedAt).toBe(first?.fetchedAt);
    const next = await weatherAt(32.1, 34.81, DATE, 18, f, t0 + 61 * 60_000);
    expect(next?.fetchedAt).toBe('2026-12-23T13:06:00.000Z');
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('shares one call between readers that arrive together', async () => {
    const f = ok();
    await Promise.all([18, 19, 20].map((h) => weatherAt(32.1, 34.81, DATE, h, f, 0)));
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('says null, never 0 or a guess, for what the provider left out', async () => {
    const w = await weatherAt(32.1, 34.81, DATE, 18, ok({ hourly: { time: hours, temperature_2m: hours.map(() => 15) } }), 0);
    expect(w).toMatchObject({ tempC: 15, feelsC: null, precipProb: null, windKmh: null, sunrise: null, sunset: null, dark: null });
  });
});

describe('a date without a start time', () => {
  it('gives the range of the day', async () => {
    expect(await weatherDaily(32.1, 34.81, DATE, ok(), 0)).toMatchObject({ date: DATE, minC: 11, maxC: 17, precipProbMax: 20, windMaxKmh: 18 });
    __resetWeatherCache();
    expect(await weatherDaily(32.1, 34.81, DATE, ok({ hourly: day.hourly }), 0)).toBeNull();
  });
  it('is asked by a bare date, or by daily=1 beside a full time', () => {
    expect(ask(`lat=32.1&lon=34.81&time=${DATE}`)).toMatchObject({ date: DATE, start: null });
    expect(ask(`lat=32.1&lon=34.81&time=${DATE}T12:00&daily=1`)).toMatchObject({ date: DATE, start: null });
    expect(ask(`lat=32.1&lon=34.81&time=${DATE}T18:30`)).toMatchObject({ start: { hour: 18, minute: 30 } });
    expect(ask('lat=32.1&lon=34.81&time=2026-02-30')).toBe('time');
  });
});

describe('the place', () => {
  it('says which rule won', () => {
    const at = { lat: 32.0998, lon: 34.8115 };
    expect(resolvePlace(at, 'פארק הרצליה, החניון', null)).toEqual({ lat: 32.17, lon: 34.82, placeSource: 'plan', placeName: 'פארק הרצליה' });
    expect(resolvePlace(at, 'בית של דנה', 'club')).toEqual({ lat: 32.1, lon: 34.81, placeSource: 'club', placeName: 'פארק הירקון' });
    expect(resolvePlace(at, null, null)).toEqual({ lat: 32.1, lon: 34.81, placeSource: null, placeName: 'פארק הירקון' });
  });
  it("rounds a runner's own area to 0.1 and gives it no name", async () => {
    const q = ask(`lat=32.08531&lon=34.78179&time=${DATE}T18:30&src=lastRun`);
    expect(q).toMatchObject({ lat: 32.1, lon: 34.8, placeSource: 'lastRun', placeName: null });
  });
});

describe('GET /api/weather/at', () => {
  const get = async (q: string) => {
    const { GET } = await import('@/app/api/weather/at/route');
    return GET(new Request(`https://x.test/api/weather/at?${q}`));
  };
  const Q = `lat=32.08531&lon=34.78179&time=${DATE}T18:30`;

  it('answers with the additive fields, and only rounded coordinates leave the server', async () => {
    const f = ok(); vi.stubGlobal('fetch', f);
    const res = await get(Q);
    expect(res.headers.get('cache-control')).toBe('private, max-age=1800');
    const { weather } = await res.json();
    expect(weather).toMatchObject({ time: `${DATE}T18:00`, tempC: 18, feelsC: 16, sunset: `${DATE}T16:41`, dark: true, placeSource: null });
    expect(JSON.stringify(weather)).not.toContain('32.0');
    const sent = new URL(url(f));
    expect([sent.searchParams.get('latitude'), sent.searchParams.get('longitude')]).toEqual(['32.09', '34.78']);
    expect([...sent.searchParams.keys()].sort()).toEqual(['daily', 'end_date', 'hourly', 'latitude', 'longitude', 'start_date', 'timezone']);
    expect(Object.keys(f.mock.calls[0][1] ?? {})).toEqual(['signal']);   // no header, no id
  });

  it('answers a date with the range and no hour', async () => {
    vi.stubGlobal('fetch', ok());
    const j = await (await get(`lat=32.1&lon=34.81&time=${DATE}&src=club`)).json();
    expect(j.weather).toBeNull();
    expect(j.daily).toMatchObject({ minC: 11, maxC: 17, placeSource: 'club' });
  });

  it.each([
    ['down', async () => { throw new Error('ECONNREFUSED'); }],
    ['rate limited', async () => new Response('slow down', { status: 429 })],
    ['answering a page', async () => new Response('<html>')],
    ['answering something else', async () => new Response('null')],
  ])('a provider that is %s is a calm null, and nothing is logged', async (_, f) => {
    vi.stubGlobal('fetch', vi.fn(f));
    const spies = (['log', 'warn', 'error'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    for (const q of [Q, `lat=32.1&lon=34.81&time=${DATE}`]) {
      const res = await get(q);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect((await res.json()).weather).toBeNull();
    }
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });

  it('asks nobody for a date out of range, or for a caller who is not a member', async () => {
    const f = ok(); vi.stubGlobal('fetch', f);
    expect((await (await get('lat=32.1&lon=34.81&time=2027-03-01T18:00')).json()).weather).toBeNull();
    requireMember.mockResolvedValue(new Response('{}', { status: 401 }));
    expect((await get(Q)).status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });
});
