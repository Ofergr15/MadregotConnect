import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import { authErrorCode } from '@/lib/auth-session';
import { gpxPathOf, gpxRef, gpxHref } from '@/lib/strava/gpx-store';

// Legal item 4 (2026-10-21): a member's GPX — where they run — is in a private bucket,
// and only its owner downloads it, through a link that lasts a minute.
describe('where a GPX lives', () => {
  it('a reference, or an old public link, both read as the same path', () => {
    expect(gpxPathOf(gpxRef('a1/123.gpx'))).toBe('a1/123.gpx');
    expect(gpxPathOf('https://x.supabase.co/storage/v1/object/public/run-chat/a1/123.gpx')).toBe('a1/123.gpx');
    expect(gpxPathOf('https://elsewhere/file.gpx')).toBeNull();
    expect(gpxPathOf(null)).toBeNull();
  });
  it('nothing writes or links a public GPX any more', () => {
    expect(fs.readFileSync('src/lib/strava/enrich.ts', 'utf8')).not.toMatch(/getPublicUrl\(gpxPath\)/);
    expect(fs.readFileSync('src/components/run-chat/GpxButton.tsx', 'utf8')).toMatch(/fetch\(gpxHref\(activityId\)/);
    expect(fs.readFileSync('src/components/run-chat/StravaRunCard.tsx', 'utf8')).not.toMatch(/href=\{[^}]*gpx/);
    expect(gpxHref('abc')).toBe('/api/activities/gpx?activityId=abc');
  });
});

type Err = { message: string; status?: number; statusCode?: string } | null;
const fails = { row: null as Err, link: null as Err };
let stored: string | null = gpxRef('owner/9.gpx');
let caller: { athleteId: string; isSuperUser: boolean; viewingAsBy?: string };
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => (fails.row ? { data: null, error: fails.row } : { data: { athlete_id: 'owner', strava_gpx_url: stored }, error: null }) }) }) }),
    storage: { from: () => ({ createSignedUrl: async (path: string, sec: number) => (fails.link ? { data: null, error: fails.link } : { data: { signedUrl: `https://signed/${path}?t=${sec}` }, error: null }) }) },
  }),
}));
const { GET } = await import('@/app/api/activities/gpx/route');
const ID = '11111111-2222-3333-4444-555555555555';
const req = (headers?: Record<string, string>) => new Request(`http://x/api/activities/gpx?activityId=${ID}`, { headers });

describe('the download', () => {
  it('the owner gets a link that lasts a minute', async () => {
    caller = { athleteId: 'owner', isSuperUser: false };
    const res = await GET(req());
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://signed/owner/9.gpx?t=60');
  });
  it('the same link as an answer, for a page that asks with its session', async () => {
    caller = { athleteId: 'owner', isSuperUser: false };
    const res = await GET(req({ accept: 'application/json' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({ url: 'https://signed/owner/9.gpx?t=60' });
    caller = { athleteId: 'teammate', isSuperUser: false };
    expect((await GET(req({ accept: 'application/json' }))).status).toBe(404);
  });
  it('a teammate, or a coach, gets nothing', async () => {
    caller = { athleteId: 'teammate', isSuperUser: false };
    expect((await GET(req())).status).toBe(404);
  });
  it('an admin who views the app as the owner gets no link', async () => {
    caller = { athleteId: 'owner', isSuperUser: false, viewingAsBy: 'admin@x.test' };
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'view_as_read_only' });
  });
});

describe('no file to give: always a coded answer, never a link', () => {
  const answer = async () => {
    caller = { athleteId: 'owner', isSuperUser: false };
    const res = await GET(req({ accept: 'application/json' }));
    const body = await res.json();
    expect(body.url).toBeUndefined();
    return [res.status, body.code];
  };
  beforeEach(() => { fails.row = null; fails.link = null; stored = gpxRef('owner/9.gpx'); vi.spyOn(console, 'error').mockImplementation(() => undefined); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('the run has none', async () => { stored = null; expect(await answer()).toEqual([404, 'no_gpx']); });
  it('the file is gone from the storage', async () => { fails.link = { message: 'Object not found', status: 400, statusCode: '404' }; expect(await answer()).toEqual([404, 'no_gpx']); });
  it('the bucket is not found: not "no file"', async () => { fails.link = { message: 'Bucket not found', status: 400, statusCode: '404' }; expect(await answer()).toEqual([503, 'gpx_unread']); });
  it('the storage does not answer: try again, not "no file"', async () => { fails.link = { message: 'fetch failed' }; expect(await answer()).toEqual([503, 'gpx_unread']); });
  it('the run could not be read: the same', async () => { fails.row = { message: 'timeout' }; expect(await answer()).toEqual([503, 'gpx_unread']); });
  it("somebody else's run", async () => {
    caller = { athleteId: 'teammate', isSuperUser: false };
    expect(await (await GET(req())).json()).toMatchObject({ code: 'not_found' });
  });
  it('a session that ended has its own code', () => {
    expect(authErrorCode({ status: 401, error: 'Invalid or expired session' })).toBe('session_invalid');
  });
});
