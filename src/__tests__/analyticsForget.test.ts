// The last step of a member's own full deletion: PostHog is asked to remove them. PostHog is never called for real here.
// FIXTURE only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import schemaFile from '@/lib/supabase/expected-schema.json';
import { createMemoryDb } from './helpers/memory-db';
import { selfDeleteAccount, type SelfRow } from '@/lib/account/self-delete';
import { purgeAthlete, softRemove } from '@/lib/admin/purge-athlete';
import { removeOwnLogins } from '@/lib/admin/logins';
import { forgetAnalyticsPerson } from '@/lib/analytics/posthog-forget';
import { COACH_ID } from '@/lib/constants';

const ME = '11111111-1111-4111-8111-11111111111a';
const KEY = 'phx_fixture_erase';
const TABLES = (schemaFile as unknown as { tables: Record<string, { columns: string[] | Record<string, unknown> }> }).tables;
const SCHEMA: Record<string, string[]> = Object.fromEntries(Object.entries(TABLES).map(([t, v]) => [t, Array.isArray(v.columns) ? v.columns : Object.keys(v.columns)]));

let db: ReturnType<typeof createMemoryDb>;
let users: Array<{ id: string; email: string }>;
let logged: string[];
const c = () => db.client as never;
const row = () => db.tables.athletes.find((a) => a.id === ME)!;
const run = (opts: object = { everything: true }) => selfDeleteAccount(c(), { ...row() } as unknown as SelfRow, null, opts);
const answer = (body: unknown, status = 202) => vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));
const taken = { persons_found: 1, persons_queued_for_deletion: 1, deletion_errors: [] };
const stub = <T,>(f: T): T => { vi.stubGlobal('fetch', f); return f; };

beforeEach(() => {
  vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  vi.stubEnv('POSTHOG_ERASE_API_KEY', KEY);
  vi.stubEnv('POSTHOG_API_HOST', ''); vi.stubEnv('POSTHOG_PROJECT_ID', '');
  logged = [];
  for (const m of ['error', 'log', 'warn'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); });
  db = createMemoryDb({ schema: SCHEMA });
  users = [{ id: 'u-me', email: 'dana@example.test' }, { id: 'u-other', email: 'gil@example.test' }];
  const client = db.client as any;
  client.rpc = async () => {
    Object.assign(row(), { name: 'חבר/ה לשעבר', strava_auth: null, garmin_auth: null, email: `deleted+${ME}@invalid`, phone: null });
    return { error: null };
  };
  client.auth = { admin: {
    listUsers: async () => ({ data: { users }, error: null }),
    deleteUser: async (id: string) => { users = users.filter((u) => u.id !== id); return { error: null }; },
  } };
  client.storage = { from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => ({ data: [], error: null }) }) };
  db.tables.athletes.push({ id: ME, name: 'Dana Levi', email: 'dana@example.test', role: 'runner', status: 'active', approved: true, coach_id: COACH_ID });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const deleted = () => {
  expect(users.map((u) => u.id)).toEqual(['u-other']);
  expect(row()).toMatchObject({ name: 'חבר/ה לשעבר', status: 'removed' });
  expect(db.tables.account_deletion_requests.map((r) => r.status)).toEqual(['done']);
};

describe('a member deletes their own account', () => {
  it.each(['', '  '])('no key (%j): nothing is sent, also when the reading key is set, and it is recorded as skipped', async (v) => {
    vi.stubEnv('POSTHOG_ERASE_API_KEY', v); vi.stubEnv('POSTHOG_PERSONAL_API_KEY', 'phx_fixture_read');
    const f = stub(answer(taken));
    expect(await run()).toMatchObject({ ok: true, analytics: { outcome: 'skipped' }, failed: [] });
    expect(f).not.toHaveBeenCalled();
    deleted();
  });

  it('one request, by the login id and the athlete id and nothing else, after the login is gone and the deletion is written', async () => {
    const f = stub(vi.fn(async (_url: string, _init: RequestInit) => { deleted(); return new Response(JSON.stringify(taken), { status: 202 }); }));
    expect(await run()).toMatchObject({ ok: true, analytics: { outcome: 'requested', personsFound: 1 }, failed: [] });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://eu.posthog.com/api/projects/109306/persons/bulk_delete/');
    expect(init).toMatchObject({ method: 'POST', headers: { Authorization: `Bearer ${KEY}` } });
    expect(JSON.parse(String(init.body))).toEqual({ distinct_ids: ['u-me', ME], delete_events: true, delete_recordings: true });
    expect(logged.join('\n')).not.toMatch(/\[analytics\]|athlete id only/);
  });

  it.each([
    ['refused', () => answer({ detail: 'secret words' }, 403)],
    ['taken, with a person who was not deleted', () => answer({ deletion_errors: [{ person_uuid: 'secret words', step: 'x' }] })],
    ['an answer that is not JSON', () => vi.fn(async () => new Response('secret words', { status: 202 }))],
    ['no connection', () => vi.fn(async () => { throw new TypeError('secret words'); })],
  ])('%s: the account is deleted all the same, one try, and the log has no key, name or answer', async (_n, make) => {
    const f = stub(make());
    expect(await run()).toMatchObject({ ok: true, analytics: { outcome: 'failed' }, failed: [] });
    expect(f).toHaveBeenCalledTimes(1);
    deleted();
    const said = logged.join('\n');
    expect(said).toContain('[analytics] erase not accepted');
    for (const no of [KEY, 'Dana', 'dana@example.test', 'secret words']) expect(said).not.toContain(no);
  });

  it('a later try, when the login is gone already: the athlete id only, and the result and the log say so with how many were found', async () => {
    stub(answer(taken));
    await run();
    const f = stub(answer({ persons_found: 0, deletion_errors: [] }));
    expect(await run({ everything: true, resume: true })).toMatchObject({ ok: true, analytics: { outcome: 'requested', personsFound: 0, athleteIdOnly: true } });
    expect(JSON.parse(String(f.mock.calls[0][1].body)).distinct_ids).toEqual([ME]);
    expect(logged.join('\n')).toContain('analytics requested, athlete id only, persons_found 0');
  });

  it('not the full deletion (`everything` is off): not asked, and not in the result', async () => {
    const f = stub(answer(taken));
    const r = await run({});
    expect(r.ok).toBe(true);
    expect('analytics' in r).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });

  it('stopped before the login goes: not asked', async () => {
    const f = stub(answer(taken));
    (db.client as any).auth.admin.deleteUser = async () => ({ error: { message: 'down' } });
    expect((await run()).ok).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
});

describe('the time', () => {
  it('PostHog does not answer: given up at the limit', async () => {
    stub(vi.fn((_u: string, init: RequestInit) => new Promise((_r, no) => { init.signal!.addEventListener('abort', () => no(init.signal!.reason)); })));
    expect(await forgetAnalyticsPerson(['u-me'], 20)).toEqual({ outcome: 'failed' });
    expect(logged.join('\n')).toContain('(timeout)');
  });
  it('no time is left: not sent', async () => {
    const f = stub(answer(taken));
    expect(await forgetAnalyticsPerson(['u-me'], 0)).toEqual({ outcome: 'failed' });
    expect(f).not.toHaveBeenCalled();
  });
});

it.each([
  ['softRemove', () => softRemove(c(), ME, 'admin-1')],
  ['purgeAthlete', () => purgeAthlete(c(), { ...row() } as never)],
  ['removeOwnLogins', () => removeOwnLogins(c(), { id: ME, email: 'dana@example.test' })],
])('a removal by staff (%s) does not ask PostHog', async (_n, remove) => {
  const f = stub(answer(taken));
  await (remove as () => Promise<unknown>)();
  expect(f).not.toHaveBeenCalled();
});
