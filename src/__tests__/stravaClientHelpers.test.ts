import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatDistance,
  formatDuration,
  getStravaActivityUrl,
  resolveAppOrigin,
  streamsToGpx,
  streamsToGpsPoints,
  stravaAuthEmail,
  tokenNeedsRefresh,
} from '@/lib/strava/client';

describe('formatDuration', () => {
  it('formats minutes and hours', () => {
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3725)).toBe('1:02:05');
    expect(formatDuration(0)).toBe('0:00');
  });

  it('never prints 60 in the seconds slot', () => {
    expect(formatDuration(59.6)).toBe('1:00');
    expect(formatDuration(3599.7)).toBe('1:00:00');
    expect(formatDuration(119.5)).toBe('2:00');
  });

  it('shows a dash for a hidden (non-finite) value', () => {
    expect(formatDuration(NaN)).toBe('—');
    expect(formatDuration(Infinity)).toBe('—');
  });
});

describe('formatDistance', () => {
  it('uses metres under a kilometre and km with two decimals above', () => {
    expect(formatDistance(999.6)).toBe('1000 m');
    expect(formatDistance(450)).toBe('450 m');
    expect(formatDistance(1000)).toBe('1.00 km');
    expect(formatDistance(10234)).toBe('10.23 km');
  });
});

describe('ids and urls', () => {
  it('builds the activity url and synthetic auth email', () => {
    expect(getStravaActivityUrl(42)).toBe('https://www.strava.com/activities/42');
    expect(stravaAuthEmail(7)).toBe('strava_7@strava.madregot.local');
  });
});

describe('tokenNeedsRefresh', () => {
  afterEach(() => vi.useRealTimers());

  it('refreshes inside the 5 minute margin and not before', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const now = Date.now() / 1000;
    expect(tokenNeedsRefresh(now + 301)).toBe(false);
    expect(tokenNeedsRefresh(now + 299)).toBe(true);
    expect(tokenNeedsRefresh(now - 10)).toBe(true);
  });
});

describe('resolveAppOrigin', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('stays on localhost even with a production app url configured', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://example.test');
    expect(resolveAppOrigin(new Request('http://localhost:3000/api/x'))).toBe('http://localhost:3000');
  });

  it('prefers the configured origin (trailing slash stripped) elsewhere', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://example.test/');
    expect(resolveAppOrigin(new Request('https://other.test/api/x'))).toBe('https://example.test');
  });

  it('falls back to the request origin without config', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
    expect(resolveAppOrigin(new Request('https://other.test/api/x'))).toBe('https://other.test');
  });
});

describe('streams', () => {
  const streams = {
    latlng: { data: [[32.1, 34.8], [32.2, 34.9]] },
    time: { data: [0, 10] },
    altitude: { data: [12.34, NaN] },
  } as never;

  it('maps latlng pairs to points and tolerates none', () => {
    expect(streamsToGpsPoints(streams)).toEqual([{ lat: 32.1, lng: 34.8 }, { lat: 32.2, lng: 34.9 }]);
    expect(streamsToGpsPoints({} as never)).toEqual([]);
  });

  it('writes a GPX with escaped name, times and elevation only where finite', () => {
    const gpx = streamsToGpx(streams, { name: 'A & <B>', startTimeIso: '2026-01-01T06:00:00.000Z', activityId: 5 });
    expect(gpx).toContain('<name>A &amp; &lt;B&gt;</name>');
    expect(gpx).toContain('<trkpt lat="32.1" lon="34.8"><ele>12.3</ele><time>2026-01-01T06:00:00.000Z</time></trkpt>');
    expect(gpx).toContain('<trkpt lat="32.2" lon="34.9"><time>2026-01-01T06:00:10.000Z</time></trkpt>');
    expect(gpx).toContain('https://www.strava.com/activities/5');
  });
});
