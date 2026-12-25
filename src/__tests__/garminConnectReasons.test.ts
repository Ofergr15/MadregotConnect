import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Each way the app's Garmin connect can fail answers its own code and reaches Sentry, with no ticket in it. */
const h = vi.hoisted(() => ({ exchange: vi.fn(), store: vi.fn(), sent: [] as Array<{ msg: string; tags: Record<string, string> }>, gate: { ok: true, user: { athleteId: 'ath-1' } } as unknown }));
vi.mock('@sentry/nextjs', () => ({ captureMessage: (msg: string, o: { tags: Record<string, string> }) => { h.sent.push({ msg, tags: o.tags }); } }));
vi.mock('@/lib/auth/garmin-connect-gate', () => ({
  requireAthleteOrPending: async () => h.gate,
  requireAthleteOrPendingError: (r: { status: number; error: string; code?: string }) => Response.json({ error: r.error, code: r.code }, { status: r.status }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/garmin/auth-mfa', () => ({ exchangeTicketForTokens: h.exchange }));
vi.mock('@/lib/data-sources/server', () => ({ storeGarminTokens: h.store, loadDataSourcesStatus: async () => ({}) }));
vi.mock('@/lib/data-sources/after-connect', () => ({ afterGarminConnect: async () => ({ watchResent: 0 }) }));

const { POST } = await import('@/app/api/me/data-sources/garmin/ticket/route');
const { GET: sso } = await import('@/app/api/me/data-sources/garmin/sso/route');
const { GET: callback } = await import('@/app/api/garmin/sso-callback/app/route');
const { NextRequest } = await import('next/server');
const { resetGarminBrake } = await import('@/lib/garmin/auth-guard');

const TICKET = 'ST-12345678-secretticket';
const connect = async () => {
  const res = await POST(new Request('https://x/t', { method: 'POST', body: JSON.stringify({ ticket: TICKET }) }));
  return { status: res.status, body: await res.json() };
};
const http = (status?: number) => Object.assign(new Error('x'), status ? { response: { status } } : { code: 'ECONNABORTED' });
const logs: string[] = [];

beforeEach(() => {
  resetGarminBrake(); h.exchange.mockReset(); h.store.mockReset(); h.sent.length = 0; logs.length = 0;
  h.gate = { ok: true, user: { athleteId: 'ath-1' } };
  for (const m of ['error', 'info', 'warn'] as const) vi.spyOn(console, m).mockImplementation((...a) => { logs.push(a.map(String).join(' ')); });
});

describe('the ticket exchange', () => {
  it("asks with Garmin's own address, the one the ticket was issued for", async () => {
    h.exchange.mockResolvedValueOnce({ t: 1 });
    expect((await connect()).status).toBe(200);
    expect(h.exchange.mock.calls).toEqual([[TICKET, 'https://sso.garmin.com/sso/embed', { quiet: true }]]);
  });
  it('no answer is tried once more', async () => {
    h.exchange.mockRejectedValueOnce(http()).mockResolvedValueOnce({ t: 1 });
    expect((await connect()).status).toBe(200);
  });
  it.each([
    ['Garmin refuses the ticket', [401], 401, 'garmin_rejected'],
    ['Garmin limits us', [429], 429, 'garmin_busy'],
    ['no answer, then a refusal', [undefined, 403], 401, 'garmin_rejected'],
    ['no answer twice', [undefined, undefined], 502, 'garmin_unreachable'],
    ['Garmin is down', [503, 500], 502, 'garmin_unreachable'],
    ['down, then limited', [503, 429], 429, 'garmin_busy'],
  ] as Array<[string, Array<number | undefined>, number, string]>)('%s', async (_n, answers, status, code) => {
    for (const a of answers) h.exchange.mockRejectedValueOnce(http(a));
    const r = await connect();
    expect(r.status).toBe(status);
    expect(r.body).toMatchObject({ error: code, code, ...(status === 429 ? { retryAfter: 60 } : {}) });
    expect(h.exchange).toHaveBeenCalledTimes(answers.length);   // a refusal is never sent again
  });
  it('a credential that could not be saved is ours, and is reported with the athlete id', async () => {
    h.exchange.mockResolvedValueOnce({ t: 1 });
    h.store.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '42501' }));
    expect(await connect()).toMatchObject({ status: 500, body: { code: 'save_failed' } });
    expect(h.sent).toEqual([{ msg: 'Garmin auth connect_save 500', tags: { garmin_step: 'connect_save', garmin_status: '500', garmin_path: '42501', garmin_athlete: 'ath-1' } }]);
  });
});

describe('before and after Garmin', () => {
  it("the page comes back to Garmin's own address: its token service refuses a ticket for any other", async () => {
    const res = await sso(new Request('https://x/s?return=garmin'));
    expect(res.status).toBe(200);
    const page = new URL((await res.json()).signInUrl);
    expect(page.origin + page.pathname).toBe('https://sso.garmin.com/sso/signin');
    expect(page.searchParams.get('service')).toBe('https://sso.garmin.com/sso/embed');
  });
  it('an app from before 23.12 is told to update, in words it shows', async () => {
    const res = await sso(new Request('https://x/s'));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'כדי לחבר את Garmin צריך לעדכן את האפליקציה לגרסה החדשה.', code: 'update_app' });
    expect(h.sent).toEqual([]);
  });
  it('a caller who is refused is reported with the reason; an expired session is not', async () => {
    h.gate = { ok: false, status: 403, error: 'Account is not active', code: 'account_not_active' };
    expect((await sso(new Request('https://x/s'))).status).toBe(403);
    expect(h.sent.map((s) => s.tags.garmin_path)).toEqual(['account_not_active']);
    h.gate = { ok: false, status: 401, error: 'Invalid or expired session' };
    await sso(new Request('https://x/s'));
    expect(h.sent).toHaveLength(1);
  });
  it('Garmin sending nobody back with a ticket is reported', async () => {
    const res = await callback(new NextRequest('https://x/api/garmin/sso-callback/app'));
    expect(res.headers.get('location')).toBe('madregot://data-sources/garmin?error=no_ticket');
    expect(h.sent[0].tags.garmin_step).toBe('sso_no_ticket');
    await callback(new NextRequest(`https://x/api/garmin/sso-callback/app?ticket=${TICKET}`));
    expect(h.sent).toHaveLength(1);
  });
});

it('the ticket is in no log and no report', async () => {
  h.exchange.mockRejectedValueOnce(http(401));
  await connect();
  expect([...logs, JSON.stringify(h.sent)].join(' ')).not.toContain('secretticket');
});
