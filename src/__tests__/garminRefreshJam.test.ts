// 25.12: one failed token refresh inside garmin-connect made every later account with an expired token wait for ever
// (its `isRefreshing` is shared by the process). The REAL library, with a made-up network: nothing leaves the machine.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GarminConnect } from 'garmin-connect';
import { GarminClient } from '@/lib/garmin/client';
import { looksLikeAuthFailure } from '@/lib/providers/health';
import { statusFromError } from '@/lib/outbound/gateway';

const now = () => Date.now() / 1000;
type Net = { exchange?: number | 'hang'; list?: (bearer: string) => number };
type Lib = {
  OAUTH_CONSUMER: unknown; oauth1Token?: unknown; oauth2Token?: unknown;
  client: { defaults: Record<string, unknown> };
};
const libOf = (gc: unknown) => (gc as { client: Lib }).client;

/** The library's HTTP client answers from `net`; returns the paths it asked for. */
function wire(gc: unknown, net: Net): string[] {
  const calls: string[] = [];
  const lib = libOf(gc);
  lib.OAUTH_CONSUMER = { key: 'k', secret: 's' };
  lib.client.defaults.adapter = async (config: { url: string; headers: Record<string, unknown> }) => {
    const refresh = config.url.includes('/exchange/');
    calls.push(refresh ? 'refresh' : 'list');
    const set = refresh ? net.exchange ?? 200 : (net.list ?? ((b) => (b === 'Bearer new' ? 200 : 401)))(String(config.headers.Authorization));
    if (set === 'hang') return new Promise(() => {});
    const data = set !== 200 ? { message: 'no' } : refresh ? { access_token: 'new', expires_in: 3600, refresh_token_expires_in: 7200 } : [];
    const response = { status: set, statusText: 'S', data, headers: {}, config };
    if (set >= 400) throw Object.assign(new Error(`Request failed with status code ${set}`), { isAxiosError: true, config, response });
    return response;
  };
  return calls;
}

function account(net: Net, expiresAt = now() - 60) {
  const client = new GarminClient({ email: 'runner@example.com', tokens: { oauth1: { oauth_token: 'a', oauth_token_secret: 'b' }, oauth2: { access_token: 'old', expires_at: expiresAt } }, lastAuth: '' } as never, 'ath');
  const gc = (client as unknown as { gc: unknown }).gc;
  return { client, gc, calls: wire(gc, net) };
}
const settled = (p: Promise<unknown>, ms = 300) => Promise.race([
  p.then((v) => ({ ok: v }), (e: Error) => ({ error: e })), new Promise<'hangs'>((r) => setTimeout(() => r('hangs'), ms)),
]);
/** What another caller of the library (or a version before this fix) leaves behind. */
async function jamTheLibrary() {
  const gc = new GarminConnect({ username: 'x', password: 'x' });
  wire(gc, { exchange: 500 });
  gc.loadToken({ oauth_token: 'a', oauth_token_secret: 'b' } as never, { access_token: 'old', expires_at: 1 } as never);
  await gc.getActivities(0, 1).catch(() => {});
}

beforeEach(() => { for (const m of ['log', 'error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the activity list refreshes its own token', () => {
  it.each([429, 401, 500])('a refresh answered %i fails that account alone; the next one gets its list', async (status) => {
    const bad = await settled(account({ exchange: status }).client.getActivities());
    expect(statusFromError((bad as { error: Error }).error)).toBe(status);
    expect(await settled(account({}).client.getActivities())).toEqual({ ok: [] });
  });

  it('only the 401 among them is a refusal', async () => {
    const refused = async (status: number) => looksLikeAuthFailure(((await settled(account({ exchange: status }).client.getActivities())) as { error: Error }).error);
    expect([await refused(401), await refused(429), await refused(500), await refused(503)]).toEqual([true, false, false, false]);
  });

  it('with the library stuck already, both an expired token and one Garmin ended early get through', async () => {
    await jamTheLibrary();
    // The library alone: this is the jam.
    const alone = new GarminConnect({ username: 'x', password: 'x' });
    wire(alone, {});
    alone.loadToken({ oauth_token: 'a', oauth_token_secret: 'b' } as never, { access_token: 'old', expires_at: 1 } as never);
    expect(await settled(alone.getActivities(0, 1))).toBe('hangs');

    expect(await settled(account({}).client.getActivities())).toEqual({ ok: [] });
    const early = account({}, now() + 3000);
    expect(await settled(early.client.getActivities())).toEqual({ ok: [] });
    expect(early.calls).toEqual(['list', 'refresh', 'list']);
  });

  it('a good token is not refreshed, and an expired one once, before the list', async () => {
    const good = account({ list: () => 200 }, now() + 3000);
    await good.client.getActivities();
    expect(good.calls).toEqual(['list']);
    const old = account({});
    await old.client.getActivities();
    expect(old.calls).toEqual(['refresh', 'list']);
  });

  it('refused with a fresh token too: one refresh, then a refusal', async () => {
    const a = account({ list: () => 401 }, now() + 3000);
    const r = await settled(a.client.getActivities()) as { error: Error };
    expect(a.calls).toEqual(['list', 'refresh', 'list']);
    expect(looksLikeAuthFailure(r.error)).toBe(true);
  });

  it('the new token is there to be written back, and the calls after the list use it', async () => {
    const a = account({});
    await a.client.getActivities();
    const { loaded, current } = a.client.garminTokenSnapshot();
    expect((loaded.tokens as { oauth2: { access_token: string } }).oauth2.access_token).toBe('old');
    expect((current!.oauth2 as { access_token: string }).access_token).toBe('new');
    await a.client.restoreSession();
    expect((libOf(a.gc).oauth2Token as { access_token: string }).access_token).toBe('new');
    expect(libOf(a.gc).client.defaults).not.toHaveProperty('_retry');
  });

  it('a refresh nobody answers ends after 20 seconds, and is no refusal', async () => {
    vi.useFakeTimers();
    const p = account({ exchange: 'hang' }).client.getActivities().catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(20_000);
    const e = await p as Error;
    expect(e.message).toBe('Garmin token refresh timed out after 20s');
    expect(looksLikeAuthFailure(e)).toBe(false);
  });
});

describe('looksLikeAuthFailure on the library\'s own texts', () => {
  it('a 429 or a 5xx is never a refusal by what its body says, except the two OAuth refusals', () => {
    expect(looksLikeAuthFailure(new Error('ERROR: (429), Too Many Requests, {"error":"unauthorized, token expired"}'))).toBe(false);
    expect(looksLikeAuthFailure(new Error('ERROR: (503), Unavailable, {"message":"invalid token cache, id 401"}'))).toBe(false);
    expect(looksLikeAuthFailure(new Error('ERROR: (500), S, {"message":"ClientAuthorizationException"}'))).toBe(true);
    expect(looksLikeAuthFailure(new Error('ERROR: (401), Unauthorized, {}'))).toBe(true);
  });
  it('the refresh that got a 401 through the interceptor; another empty answer is not one', () => {
    expect(looksLikeAuthFailure(new TypeError("Cannot set properties of undefined (setting 'last_update_date')"))).toBe(true);
    expect(looksLikeAuthFailure(new TypeError("Cannot create property 'last_update_date' on string ''"))).toBe(false);
    expect(looksLikeAuthFailure(new TypeError("Cannot read properties of undefined (reading 'map')"))).toBe(false);
  });
});
