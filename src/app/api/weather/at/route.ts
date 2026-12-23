import { NextResponse } from 'next/server';
import { requireMember } from '@/lib/auth/self-or-staff';
import { israelToday } from '@/lib/utils';
import { inRange, parseAsk, weatherAt, weatherDaily } from '@/lib/weather/at';

/**
 * GET /api/weather/at?lat&lon&time=YYYY-MM-DDTHH:MM — weather at a session's start.
 * Member-only (verified JWT): it is a proxy to a public forecast and carries nothing
 * personal, but an open proxy is an open proxy. `weather: null` = not answerable
 * (out of the forecast range, or upstream failed) — the card simply shows no weather.
 *
 * Optional: `place` (the coach's meeting point), `src=club|lastRun`, and `time=YYYY-MM-DD` or `daily=1` for a workout
 * without a start time → `{ weather: null, daily }`. See parseAsk. Coordinates are rounded before use and never logged.
 *
 * Open-Meteo's free tier is for non-commercial use only; whether the club counts as that is the owner's open question.
 */
export const dynamic = 'force-dynamic';

const answer = (body: Record<string, unknown>, found: boolean) =>
  NextResponse.json(body, { headers: { 'Cache-Control': found ? 'private, max-age=1800' : 'private, no-store' } });

export async function GET(request: Request) {
  try {
    const denied = await requireMember(request);
    if (denied) return denied;
    const q = parseAsk(new URL(request.url).searchParams);
    if (typeof q === 'string') return NextResponse.json({ error: `invalid ${q}` }, { status: 400 });
    const { lat, lon, date, start, placeSource, placeName } = q;
    const ahead = inRange(date, israelToday());
    if (!start) {
      const daily = ahead ? await weatherDaily(lat, lon, date) : null;
      return answer({ weather: null, daily: daily && { ...daily, placeSource, placeName } }, daily !== null);
    }
    const weather = ahead ? await weatherAt(lat, lon, date, start.hour, fetch, Date.now(), start.minute) : null;
    return answer({ weather: weather && { ...weather, placeSource, placeName } }, weather !== null);
  } catch (error) {
    // The message only: never the request's URL, which carries the place.
    console.error('weather/at error:', error instanceof Error ? error.message : 'unknown');
    return NextResponse.json({ error: 'Failed to read weather' }, { status: 500 });
  }
}
