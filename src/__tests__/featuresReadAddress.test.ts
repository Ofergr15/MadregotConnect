import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { APP_DEFAULT_ON, CLUB_SCOPE_ID, FEATURE_KEYS, FEATURES, isPersonalFeature, type FeatureKey } from '@/lib/features/flags';
import { featureResolutions, readEnablementRows } from '@/lib/features/server';

/**
 * S33: GET /api/features/me asks for every switch by name, in the request ADDRESS. The real client is used here, so the
 * length is the one that leaves. 8,000 is where the client itself starts to warn (postgrest-js `urlLengthLimit`), and
 * 8,192 is a proxy's usual line buffer. One read of all the names had passed both.
 */
const SAFE_ADDRESS = 8000;
const ME = { id: '11111111-1111-4111-8111-111111111111', group_id: 'g1', role: 'runner', extra_roles: [], is_academy: false };
type Row = { feature: string; scope_type: string; scope_id: string; enabled: boolean };
type Answer = { status: number; body: unknown };

/** `spoil` answers instead of the table for one half of the names (0 = the half with the first name, 1 = the other). */
function world(rows: Row[], spoil: Record<number, Answer | 'throw'> = {}) {
  const addresses: string[] = [];
  const asked: string[][] = [];
  const fetchFake = async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const json = (a: Answer) => new Response(JSON.stringify(a.body), { status: a.status, headers: { 'content-type': 'application/json' } });
    if (!url.pathname.endsWith('/feature_enablements')) return json({ status: 200, body: [ME] });
    addresses.push(url.href);
    const names = (url.searchParams.get('feature') ?? '').replace(/^in\.\(|\)$/g, '').split(',');
    asked.push(names);
    const bad = spoil[names.includes(FEATURE_KEYS[0]) ? 0 : 1];
    if (bad === 'throw') throw new TypeError('fetch failed');
    if (bad) return json(bad);
    return json({ status: 200, body: rows.filter((r) => names.includes(r.feature)) });
  };
  const db = createClient('https://abcdefghijklmnopqrst.supabase.co', 'key', { global: { fetch: fetchFake as typeof fetch }, auth: { persistSession: false }, db: { retry: false } });
  return { db, addresses, asked };
}
const club = (feature: string, enabled: boolean): Row => ({ feature, scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled });
const TIMEOUT: Answer = { status: 500, body: { code: '57014', message: 'canceling statement due to statement timeout' } };
const NO_TABLE: Answer = { status: 404, body: { code: 'PGRST205', message: "Could not find the table 'public.feature_enablements' in the schema cache" } };
const everyRowFlipped = FEATURE_KEYS.map((k) => isPersonalFeature(k)
  ? { ...club(k, !FEATURES[k].defaultEnabled), scope_type: 'athlete', scope_id: ME.id } // a list of people: a club row does not count
  : club(k, !FEATURES[k].defaultEnabled));

describe('the switches are read in addresses that fit', () => {
  it('no address passes the limit, and every name is asked once', async () => {
    const w = world([]);
    await readEnablementRows(FEATURE_KEYS, w.db);
    for (const a of w.addresses) expect(a.length).toBeLessThan(SAFE_ADDRESS);
    expect(w.asked.flat().sort()).toEqual([...FEATURE_KEYS].sort());
    expect(w.addresses).toHaveLength(2);
  });
  it('a few switches are still one read, and none is one read with an empty list', async () => {
    const few = world([club('week_health', true)]);
    expect((await readEnablementRows(['week_health', 'history'], few.db)).rows).toHaveLength(1);
    expect(few.addresses).toHaveLength(1);
    const none = world([]);
    expect(await readEnablementRows([], none.db)).toEqual({ rows: [], failed: false });
    expect(none.addresses).toHaveLength(1);
  });
  it('rows of both halves arrive', async () => {
    const w = world(everyRowFlipped);
    const got = await featureResolutions(FEATURE_KEYS, ME.id, w.db);
    for (const k of FEATURE_KEYS) expect(got[k].enabled, k).toBe(!FEATURES[k].defaultEnabled);
  });
});

describe('either half fails: the same answer as when the one read failed', () => {
  const broken: [string, Record<number, Answer | 'throw'>][] = [
    ['the first half errors', { 0: TIMEOUT }], ['the second half errors', { 1: TIMEOUT }],
    ['the first half never answers', { 0: 'throw' }], ['the second half never answers', { 1: 'throw' }],
    ['one half errors, the other says there is no table', { 0: TIMEOUT, 1: NO_TABLE }],
  ];
  it.each(broken)('%s: no row of the other half is used, nothing that is off by default comes on', async (_n, spoil) => {
    const w = world(everyRowFlipped, spoil);
    expect(await readEnablementRows(FEATURE_KEYS, w.db)).toEqual({ rows: [], failed: true });
    const got = await featureResolutions(FEATURE_KEYS, ME.id, world(everyRowFlipped, spoil).db);
    for (const k of FEATURE_KEYS) expect(got[k], k).toEqual({ enabled: FEATURES[k].defaultEnabled, source: null });
    for (const k of ['run_chat', 'native_manual_run', 'native_feed_v5', 'native_week_sun_sat', 'native_weather_pace_hint'] as FeatureKey[]) {
      expect(got[k].enabled, k).toBe(false);
      expect(APP_DEFAULT_ON, k).not.toContain(k);
    }
  });
  it.each([0, 1])('no table (half %i): no rows at all, every switch off, not a failure', async (half) => {
    const w = world(everyRowFlipped, { [half]: NO_TABLE });
    expect(await readEnablementRows(FEATURE_KEYS, w.db)).toEqual({ rows: null, failed: false });
    const got = await featureResolutions(FEATURE_KEYS, ME.id, world(everyRowFlipped, { [half]: NO_TABLE }).db);
    for (const k of FEATURE_KEYS) expect(got[k], k).toEqual({ enabled: false, source: null });
  });
});
