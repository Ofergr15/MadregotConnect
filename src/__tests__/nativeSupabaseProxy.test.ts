import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { POST as refresh } from '@/app/api/native/auth/refresh/route';
import { GET as storage } from '@/app/api/native/storage/program-plans/[folder]/[file]/route';
import { nativePdfUrl, programPlanKeyFromStored } from '@/lib/native/supabase-proxy';
import { __resetRateLimit, rateLimited, SHARED_ADDRESS_LIMIT } from '@/lib/onboarding/signup-status';
import { GET as programWeeks } from '@/app/api/program-weeks/route';

// The program-weeks route is imported with the file, not inside its test: a
// `vi.resetModules()` + `await import(route)` inside the test re-transformed the
// whole route graph (next/server, auth, cache …) within the 5 s test timeout, which
// passed alone and timed out when the full suite loaded the machine (task 211).
const programWeekRows = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('@/lib/supabase/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/supabase/server')>()),
  createServerClient: () => ({ from: () => ({ select: () => ({ order: async () => ({ data: programWeekRows.rows, error: null }) }) }) }),
}));

const EU = 'https://euproject123.supabase.co';
const RT = 'rt-SECRET-refresh-token-value';
const req = (body: unknown, ip = '1.2.3.4') =>
  new Request('https://www.madregot.app/api/native/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });

let fetchMock: ReturnType<typeof vi.fn>;
let logs: string[];
beforeEach(() => {
  __resetRateLimit();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', EU + '/');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key');
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  logs = [];
  for (const m of ['log', 'error', 'warn', 'info', 'debug'] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')); });
  }
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const upstream = (status: number, body: unknown) =>
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

describe('POST /api/native/auth/refresh', () => {
  it('forwards to the configured project refresh grant with the anon key and relays the fields the app reads', async () => {
    const session = { access_token: 'at-new', refresh_token: 'rt-new', expires_in: 3600, expires_at: 1900000000, token_type: 'bearer',
      user: { id: 'u1', email: 'a@b.c', user_metadata: { athlete_id: 'ath-1' } }, provider_token: 'x' };
    upstream(200, session);
    const res = await refresh(req({ refresh_token: RT }));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${EU}/auth/v1/token?grant_type=refresh_token`);
    expect(init.method).toBe('POST');
    expect(init.headers.apikey).toBe('anon-key');
    expect(JSON.parse(init.body)).toEqual({ refresh_token: RT });
    const out = await res.json();
    expect(out).toEqual({ access_token: 'at-new', refresh_token: 'rt-new', expires_in: 3600, expires_at: 1900000000, token_type: 'bearer', user: session.user });
  });

  it.each([400, 401])('passes %i through', async (status) => {
    upstream(status, { error: 'invalid_grant', error_description: 'Invalid Refresh Token: Already Used' });
    const res = await refresh(req({ refresh_token: RT }));
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe('invalid_grant');
  });

  it.each([
    ['the key is wrong', { message: 'Invalid API key', hint: 'Double check your API key.' }],
    ['there is no key', { message: 'No API key found in request' }],
    ['no body', null],
  ])('a 401 of the gateway is our fault, not a spent token: 502 (%s)', async (_n, body) => {
    upstream(401, body);
    const res = await refresh(req({ refresh_token: RT }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream-unavailable' });
  });

  it.each([
    [401, { code: 401, error_code: 'session_expired', msg: 'Session expired' }, 'session_expired'],
    [400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }, 'refresh_token_not_found'],
    [401, { code: 401, msg: 'Invalid Refresh Token' }, 'refresh-failed'],
    [400, { message: 'bad' }, 'refresh-failed'],
    [403, { message: 'no' }, 'refresh-failed'],
  ])('every other refusal is as it was (%i %o)', async (status, body, error) => {
    upstream(status, body);
    const res = await refresh(req({ refresh_token: RT }));
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe(error);
  });

  it('400 without calling upstream when refresh_token is missing', async () => {
    const res = await refresh(req({}));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never logs a token, on success, error or upstream failure', async () => {
    upstream(200, { access_token: 'at-new', refresh_token: 'rt-new', user: {} });
    await refresh(req({ refresh_token: RT }));
    upstream(500, { error: 'boom', refresh_token: 'rt-leak' });
    await refresh(req({ refresh_token: RT }));
    fetchMock.mockRejectedValueOnce(new Error(`fetch failed ${RT}`));
    expect((await refresh(req({ refresh_token: RT }))).status).toBe(502);
    const all = logs.join('\n');
    for (const t of [RT, 'rt-new', 'at-new', 'rt-leak']) expect(all).not.toContain(t);
  });

  it('60 phones on one address all renew; the 301st in a minute is refused, and another address is not', async () => {
    const renew = async (ip: string) => {
      upstream(200, { access_token: 'a', refresh_token: 'b' });
      return (await refresh(req({ refresh_token: RT }, ip))).status;
    };
    const statuses: number[] = [];
    for (let i = 0; i < 301; i++) statuses.push(await renew('9.9.9.9'));
    expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
    expect(statuses.slice(0, 300).every((s) => s === 200)).toBe(true);
    expect(statuses[300]).toBe(429);
    expect(await renew('8.8.8.8')).toBe(200);
  });

  describe('logs the numeric status, once, on every exit', () => {
    const EMAIL = 'runner@example.com';
    const USER_ID = 'user-id-SECRET';
    const leaky = { access_token: 'at-new', refresh_token: 'rt-new', error: 'boom', error_description: `${EMAIL} ${RT}`, user: { id: USER_ID, email: EMAIL } };
    const sent = { refresh_token: RT, email: EMAIL };
    const notJson = (status: number) => fetchMock.mockResolvedValueOnce(new Response(`<p>${EMAIL}</p>`, { status }));
    const exits: [name: string, status: number, body: unknown, arrange: () => void][] = [
      ['success', 200, sent, () => { upstream(200, leaky); }],
      ['rate limited', 429, sent, () => { for (let i = 0; i < SHARED_ADDRESS_LIMIT; i++) rateLimited('native-refresh:1.2.3.4'); }],
      ['missing refresh_token', 400, { email: EMAIL }, () => {}],
      ['not configured', 503, sent, () => { vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', ''); }],
      ['upstream unreachable', 502, sent, () => { fetchMock.mockRejectedValueOnce(new Error(`fetch failed ${RT} ${EMAIL}`)); }],
      ['upstream 400', 400, sent, () => { upstream(400, leaky); }],
      ['upstream 401', 401, sent, () => { upstream(401, leaky); }],
      ['gateway 401', 502, sent, () => { upstream(401, { message: `Invalid API key ${EMAIL}` }); }],
      ['upstream 500', 500, sent, () => { upstream(500, leaky); }],
      ['upstream error, not JSON', 503, sent, () => { notJson(503); }],
      ['upstream 200, not JSON', 502, sent, () => { notJson(200); }],
    ];

    it.each(exits)('%s → %i', async (_name, status, body, arrange) => {
      arrange();
      const res = await refresh(req(body));
      expect(res.status).toBe(status);
      // Exact arguments: the prefix and the number, so nothing else can ride along.
      expect(vi.mocked(console.info).mock.calls).toEqual([['[native/auth/refresh]', status]]);
      // And no other console line (the 5xx `console.error`s) carries anything private.
      const all = logs.join('\n');
      for (const s of [RT, 'rt-new', 'at-new', EMAIL, USER_ID, '1.2.3.4']) expect(all).not.toContain(s);
    });

    it('has no exit that bypasses the logging helper', () => {
      const src = readFileSync('src/app/api/native/auth/refresh/route.ts', 'utf8');
      const returns = src.slice(src.indexOf('export async function POST')).match(/\breturn\b.*/g) ?? [];
      expect(returns.length).toBeGreaterThan(0);
      for (const r of returns) expect(r).toMatch(/^return json\(/);
    });
  });
});

describe('program-plans storage via our domain', () => {
  const tokyo = 'https://njzldypndkicpsmdtyll.supabase.co/storage/v1/object/public/program-plans/training-program/week-2026-11-22.pdf';

  it('the program-weeks native URL is on our domain, whatever host the row was written under', () => {
    expect(nativePdfUrl(tokyo)).toBe('/api/native/storage/program-plans/training-program/week-2026-11-22.pdf');
    expect(nativePdfUrl('/plans/nutrition-plan/week1.pdf')).toBe('/plans/nutrition-plan/week1.pdf');
    for (const bad of [null, '', 'http://x.supabase.co/storage/v1/object/public/program-plans/training-program/a.pdf',
      'https://x.supabase.co/storage/v1/object/public/other-bucket/training-program/a.pdf',
      'https://x.supabase.co/storage/v1/object/sign/program-plans/training-program/a.pdf?token=t',
      'https://x.supabase.co/storage/v1/object/public/program-plans/secret/a.pdf',
      'https://x.supabase.co/storage/v1/object/public/program-plans/training-program/../a.pdf',
      'https://x.supabase.co/storage/v1/object/public/program-plans/training-program/a.exe']) {
      expect(nativePdfUrl(bad)).toBeNull();
    }
    expect(programPlanKeyFromStored(tokyo)).toBe('training-program/week-2026-11-22.pdf');
  });

  const get = (folder: string, file: string) => storage(new Request('https://www.madregot.app/x'), { params: Promise.resolve({ folder, file }) });

  it('redirects to the CONFIGURED project public object, not a hardcoded host', async () => {
    const res = await get('training-program', 'week-2026-11-22.pdf');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${EU}/storage/v1/object/public/program-plans/training-program/week-2026-11-22.pdf`);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://another.supabase.co');
    expect((await get('nutrition-plan', 'w.pdf')).headers.get('location')).toBe('https://another.supabase.co/storage/v1/object/public/program-plans/nutrition-plan/w.pdf');
  });

  it('access rule unchanged: only the public bucket objects, never another folder/bucket or a signed path', async () => {
    for (const [f, n] of [['secret', 'a.pdf'], ['training-program', '..pdf'], ['training-program', 'a.txt'], ['..', 'a.pdf']]) {
      expect((await get(f, n)).status).toBe(404);
    }
  });
});

describe('GET /api/program-weeks', () => {
  it('adds *_native_url next to the unchanged stored URLs', async () => {
    const rows = [{ week_start_date: '2026-11-22',
      training_pdf_url: 'https://old.supabase.co/storage/v1/object/public/program-plans/training-program/week-2026-11-22.pdf',
      nutrition_pdf_url: null }];
    programWeekRows.rows = rows;
    const out = await (await programWeeks()).json();
    expect(out[0].training_pdf_url).toBe(rows[0].training_pdf_url);
    expect(out[0].training_pdf_native_url).toBe('/api/native/storage/program-plans/training-program/week-2026-11-22.pdf');
    expect(out[0].nutrition_pdf_native_url).toBeNull();
  });
});
