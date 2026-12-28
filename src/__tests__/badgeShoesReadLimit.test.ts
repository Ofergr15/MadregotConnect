import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { shoesHiddenFor } from '@/lib/notifications/shoe-alerts';
import { onMovedClock } from './helpers/moved-clock';

/** A push to many waits for this read, so one that hangs is given up after two seconds and the old count stands. The real client:
 * a read that ran into the time limit is one call, not repeated (lib/supabase/observe.ts). */
const ME = { id: 'a1', group_id: null, role: 'runner', is_academy: false };
const hang = (_url: unknown, init?: RequestInit) => new Promise<Response>((_ok, no) => {
  init?.signal?.addEventListener('abort', () => no(init.signal!.reason));
});
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://db.test');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-key');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const took = async () => { const { value, ms } = await onMovedClock(() => shoesHiddenFor([ME])); return { hidden: [...value], ms }; };

it('the switch answers: hidden by default', async () => {
  vi.stubGlobal('fetch', async () => json([]));
  expect((await took()).hidden).toEqual(['a1']);
});

it('the switch read hangs: nobody, after about two seconds', async () => {
  vi.stubGlobal('fetch', hang);
  const r = await took();
  expect(r.hidden).toEqual([]);
  expect(r.ms).toBeGreaterThan(1_500);
  expect(r.ms).toBeLessThan(3_000);
});

it('the second read, of the roles, hangs: the same', async () => {
  const row = { feature: 'native_shoes_hidden', scope_type: 'role', scope_id: 'coach', enabled: false, set_by: null, set_at: null };
  vi.stubGlobal('fetch', (url: unknown, init?: RequestInit) => (String(url).includes('/athletes') ? hang(url, init) : Promise.resolve(json([row]))));
  const r = await took();
  expect(r.hidden).toEqual([]);
  expect(r.ms).toBeGreaterThan(1_500);
  expect(r.ms).toBeLessThan(3_000);
});
