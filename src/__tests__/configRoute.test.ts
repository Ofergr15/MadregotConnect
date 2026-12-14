import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { GET } from '@/app/api/config/route';
import { expectIosContract } from './helpers/ios-contract';

// r17: the route reads ONE app_settings key through lib/native/min-version (never in route.ts itself).
const setting: { value: string | null; error: unknown; throws: boolean; keys: string[] } = { value: null, error: null, throws: false, keys: [] };
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => {
    if (setting.throws) throw new Error('no db');
    return {
      from: (table: string) => {
        expect(table).toBe('app_settings');
        const q = {
          select: (cols: string) => { expect(cols).toBe('value'); return q; },
          eq: (col: string, key: string) => { expect(col).toBe('key'); setting.keys.push(key); return q; },
          maybeSingle: async () => ({ data: setting.value === null ? null : { value: setting.value }, error: setting.error }),
        };
        return q;
      },
    };
  },
}));

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (role: string) => `${b64({ alg: 'HS256' })}.${b64({ role })}.sig`;
const ANON = jwt('anon');
const SERVICE = jwt('service_role');
const URL_ = 'https://zrrklhonqtzycayjdbor.supabase.co';

afterEach(() => {
  vi.unstubAllEnvs();
  Object.assign(setting, { value: null, error: null, throws: false, keys: [] });
});

describe('GET /api/config', () => {
  it('returns url + anon key + optional minAppVersion, short cache', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', URL_);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', ANON);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', SERVICE);
    vi.stubEnv('NATIVE_MIN_APP_VERSION', '2.5.0');
    const res = await GET();
    const body = await res.json();
    expect(body).toEqual({ supabaseUrl: URL_, supabaseAnonKey: ANON, minAppVersion: '2.5.0' });
    expect(res.headers.get('cache-control')).toMatch(/max-age=60/);
  });

  it('never emits the service-role key, even when it is mis-set into the anon slot', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', URL_);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', SERVICE);
    for (const anonSlot of [SERVICE, 'sb_secret_xyz', 'garbage']) {
      vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', anonSlot);
      const res = await GET();
      const text = await res.text();
      expect(res.status).toBe(503);
      expect(text).not.toContain(SERVICE);
      expect(text).not.toContain('sb_secret_');
    }
  });

  it('ok response contains no service-role material', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', URL_);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', ANON);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', SERVICE);
    const text = await (await GET()).text();
    expect(text).not.toContain(SERVICE);
    expect(text).not.toMatch(/service_role/);
  });

  it('source never references the service-role key and reads only public env vars', () => {
    for (const f of ['../app/api/config/route.ts', '../lib/public-config.ts']) {
      const src = readFileSync(join(__dirname, f), 'utf8');
      expect(src).not.toMatch(/SERVICE_ROLE/);
      expect(src).not.toMatch(/createServerClient/);
      for (const m of src.matchAll(/env\.([A-Z0-9_]+)/g)) {
        expect(m[1].startsWith('NEXT_PUBLIC_') || m[1] === 'NATIVE_MIN_APP_VERSION' || m[1] === 'NATIVE_UPDATE_URL').toBe(true);
      }
    }
    const route = readFileSync(join(__dirname, '../app/api/config/route.ts'), 'utf8');
    expect(route).toMatch(/export const dynamic = 'force-dynamic'/);
  });

  describe('r17: app_settings native_min_version (no redeploy)', () => {
    const base = () => {
      vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', URL_);
      vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', ANON);
    };

    it('the row wins over the env, field by field, and only that one key is read', async () => {
      base();
      vi.stubEnv('NATIVE_MIN_APP_VERSION', '2.5.0');
      setting.value = JSON.stringify({ min: '2.42.0', soft: '2.43.1', updateUrl: 'https://testflight.apple.com/join/AbCdEf12' });
      const body = await (await GET()).json();
      expect(body).toEqual({
        supabaseUrl: URL_, supabaseAnonKey: ANON,
        minAppVersion: '2.42.0', softAppVersion: '2.43.1', updateUrl: 'https://testflight.apple.com/join/AbCdEf12',
      });
      expect(setting.keys).toEqual(['native_min_version']);
    });

    it('a row with only soft keeps the env minimum', async () => {
      base();
      vi.stubEnv('NATIVE_MIN_APP_VERSION', '2.5.0');
      setting.value = JSON.stringify({ soft: '2.6' });
      expect(await (await GET()).json()).toEqual({ supabaseUrl: URL_, supabaseAnonKey: ANON, minAppVersion: '2.5.0', softAppVersion: '2.6' });
    });

    it('junk in the row is dropped, never a block and never a 5xx', async () => {
      base();
      for (const junk of ['not json', '[]', '"2.0"', JSON.stringify({ min: 'latest', soft: '2.x', updateUrl: 'https://evil.example/x' }),
        JSON.stringify({ min: '<script>', updateUrl: 'http://apps.apple.com/x' }), JSON.stringify({ min: 2 }), 'x'.repeat(5000)]) {
        setting.value = junk;
        const res = await GET();
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ supabaseUrl: URL_, supabaseAnonKey: ANON });
      }
    });

    it('a DB error or a thrown client falls back to the env', async () => {
      base();
      vi.stubEnv('NATIVE_MIN_APP_VERSION', '2.5.0');
      setting.value = JSON.stringify({ min: '9.0' });
      setting.error = { message: 'blip' };
      expect((await (await GET()).json()).minAppVersion).toBe('2.5.0');
      setting.error = null;
      setting.throws = true;
      expect((await (await GET()).json()).minAppVersion).toBe('2.5.0');
    });

    it('the body matches the iOS contract', async () => {
      base();
      setting.value = JSON.stringify({ min: '2.42.0', soft: '2.43.0', updateUrl: 'https://apps.apple.com/app/id1234567890' });
      expectIosContract('config.get', await (await GET()).json());
    });

    it('the reader selects only the value of the one key', () => {
      const src = readFileSync(join(__dirname, '../lib/native/min-version.ts'), 'utf8');
      expect(src).not.toMatch(/SERVICE_ROLE/);
      expect(src.match(/from\('([a-z_]+)'\)/g)).toEqual(["from('app_settings')"]);
      expect(src).toMatch(/select\('value'\)\.eq\('key', NATIVE_MIN_VERSION_KEY\)/);
    });
  });

  it('n0112: updateUrl only for an https App Store / TestFlight link; junk min versions are dropped', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', URL_);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', ANON);
    vi.stubEnv('NATIVE_MIN_APP_VERSION', '2.42.0');
    vi.stubEnv('NATIVE_UPDATE_URL', 'https://testflight.apple.com/join/AbCdEf12');
    expect(await (await GET()).json()).toEqual({ supabaseUrl: URL_, supabaseAnonKey: ANON, minAppVersion: '2.42.0', updateUrl: 'https://testflight.apple.com/join/AbCdEf12' });
    for (const bad of ['http://apps.apple.com/app/id1', 'https://evil.example/app', 'https://apps.apple.com.evil.example/x', 'javascript:alert(1)', 'https://u:p@apps.apple.com/x']) {
      vi.stubEnv('NATIVE_UPDATE_URL', bad);
      expect((await (await GET()).json()).updateUrl).toBeUndefined();
    }
    vi.stubEnv('NATIVE_UPDATE_URL', '');
    for (const junk of ['latest', '2.x', '<script>', '1.2.3.4.5']) {
      vi.stubEnv('NATIVE_MIN_APP_VERSION', junk);
      expect((await (await GET()).json()).minAppVersion).toBeUndefined();
    }
  });

  it('n0112: the body matches the iOS contract', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', URL_);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', ANON);
    vi.stubEnv('NATIVE_MIN_APP_VERSION', '2.42.0');
    vi.stubEnv('NATIVE_UPDATE_URL', 'https://apps.apple.com/app/id1234567890');
    expectIosContract('config.get', await (await GET()).json());
  });
});
