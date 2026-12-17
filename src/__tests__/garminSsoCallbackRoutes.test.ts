import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as webCallback } from '@/app/api/garmin/sso-callback/route';
import { GET as appCallback } from '@/app/api/garmin/sso-callback/app/route';
import { APP_URL } from '@/lib/constants';
import { NATIVE_GARMIN_RETURN } from '@/lib/data-sources/native';

const req = (path: string) => new NextRequest(`https://example.test${path}`);

describe('GET /api/garmin/sso-callback (web)', () => {
  it('redirects to the callback page with the ticket', async () => {
    const res = await webCallback(req('/api/garmin/sso-callback?ticket=ST-123'));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(`${APP_URL}/garmin-callback?ticket=ST-123`);
  });

  it('percent-encodes characters that would split or truncate the query', async () => {
    const res = await webCallback(req(`/api/garmin/sso-callback?ticket=${encodeURIComponent('a&b#c=d')}`));
    const loc = new URL(res.headers.get('location')!);
    expect(loc.searchParams.get('ticket')).toBe('a&b#c=d');
    expect(loc.hash).toBe('');
  });

  it('passes an empty ticket through so the callback page can report it', async () => {
    const res = await webCallback(req('/api/garmin/sso-callback'));
    expect(res.headers.get('location')).toBe(`${APP_URL}/garmin-callback?ticket=`);
  });
});

describe('GET /api/garmin/sso-callback/app (native)', () => {
  it('bounces to the app scheme with the ticket', async () => {
    const res = await appCallback(req('/api/garmin/sso-callback/app?ticket=ST-9'));
    expect(res.headers.get('location')).toBe(`${NATIVE_GARMIN_RETURN}?ticket=ST-9`);
  });

  it('encodes the ticket', async () => {
    const res = await appCallback(req(`/api/garmin/sso-callback/app?ticket=${encodeURIComponent('x&y#z')}`));
    const loc = res.headers.get('location')!;
    expect(loc).toBe(`${NATIVE_GARMIN_RETURN}?ticket=${encodeURIComponent('x&y#z')}`);
  });

  it('reports no_ticket instead of an empty ticket', async () => {
    const res = await appCallback(req('/api/garmin/sso-callback/app'));
    expect(res.headers.get('location')).toBe(`${NATIVE_GARMIN_RETURN}?error=no_ticket`);
  });
});
