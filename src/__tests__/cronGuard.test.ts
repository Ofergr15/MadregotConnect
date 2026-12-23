import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { cronAuthDenied } from '@/lib/cron/auth';
import { exportedHandlers, routeGates } from './helpers/routeGates';

/**
 * Every job under app/api/cron checks its caller through cronAuthDenied (lib/cron/auth.ts) and runs inside one
 * outbound-gateway run. The list is read from the disk, so a new job that skips either fails here. From Ori's #1370.
 */

const touched = vi.fn();
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => { touched(); throw new Error('must not reach the database'); } }));
const checkIn = vi.fn();
vi.mock('@sentry/nextjs', async (orig) => ({ ...(await orig<object>()), captureCheckIn: (...a: unknown[]) => checkIn(...a) }));

const ROOT = join(process.cwd(), 'src/app/api/cron');
const files = (readdirSync(ROOT, { recursive: true }) as string[]).filter((f) => /(^|\/)route\.tsx?$/.test(f)).map((f) => join(ROOT, f));
const jobs = files.map((file) => ({ name: relative(ROOT, file).replace(/\/route\.tsx?$/, ''), file, src: readFileSync(file, 'utf8') }));

/** The jobs that refuse every caller without a CRON_SECRET, on a developer's computer too. */
const ALWAYS_CLOSED = ['race-live', 'retention', 'scheduled-composer', 'week-summary-push', 'your-week'];

const req = (name: string, method: string, auth?: string) =>
  new Request(`http://x/api/cron/${name}`, { method, headers: auth ? { authorization: auth } : {} });
type Handler = (r: Request) => Promise<Response>;
const handlers = async (file: string, src: string) => {
  const mod = (await import(/* @vite-ignore */ file)) as Record<string, Handler>;
  return exportedHandlers(src).map((method) => [method, mod[method]] as const);
};

beforeEach(() => { touched.mockClear(); checkIn.mockClear(); });
afterEach(() => { vi.unstubAllEnvs(); });

it('finds the jobs, every scheduled one included', () => {
  expect(jobs.length).toBeGreaterThanOrEqual(15);
  const { crons } = JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8')) as { crons: Array<{ path: string }> };
  for (const c of crons) expect(existsSync(join(process.cwd(), 'src/app', c.path, 'route.ts')), c.path).toBe(true);
});

describe.each(jobs)('cron/$name', ({ name, file, src }) => {
  it('checks the caller with cronAuthDenied, never by hand', () => {
    const gates = routeGates(src);
    expect([...gates.calls]).toContain('cronAuthDenied');
    expect([...gates.env]).toEqual([]);
    expect(src).not.toMatch(/Bearer \$\{/);
  });

  it('every method refuses a stranger before touching anything, and reports no run', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const all = await handlers(file, src);
    expect(all.length).toBeGreaterThan(0);
    for (const secret of ['s3cret', '']) {
      vi.stubEnv('CRON_SECRET', secret);
      for (const [method, run] of all) {
        for (const auth of [undefined, 'Bearer nope', 'Bearer ']) {
          expect((await run(req(name, method, auth))).status, `${method} ${auth}`).toBe(401);
        }
      }
    }
    expect(touched).not.toHaveBeenCalled();
    expect(checkIn).not.toHaveBeenCalled();
  });

  it('every method runs inside monitorCron (race-live: the summary line only)', () => {
    const wrapper = name === 'race-live' ? 'withOutboundRun' : 'monitorCron';
    for (const method of exportedHandlers(src)) {
      const value = new RegExp(`^export const ${method} = (.*)$`, 'm').exec(src)?.[1] ?? '';
      const alias = /^(\w+);$/.exec(value)?.[1];
      const code = alias ? new RegExp(`^const ${alias} = (.*)$`, 'm').exec(src)?.[1] ?? '' : value;
      expect(code, `${name} ${method}`).toContain(`${wrapper}(`);
    }
  });
});

describe('without a CRON_SECRET outside production', () => {
  it.each(ALWAYS_CLOSED)('cron/%s still refuses everyone', async (name) => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('CRON_SECRET', '');
    const job = jobs.find((j) => j.name === name)!;
    for (const [method, run] of await handlers(job.file, job.src)) expect((await run(req(name, method))).status).toBe(401);
    expect(touched).not.toHaveBeenCalled();
  });

  it('only those jobs ask for it', () => {
    expect(jobs.filter((j) => j.src.includes('requireSecret: true')).map((j) => j.name).sort()).toEqual(ALWAYS_CLOSED);
  });
});

describe('the comparison', () => {
  const ask = (auth: string) => cronAuthDenied(req('tick', 'GET', auth));

  it('accepts exactly the header, whatever the length of a wrong one', () => {
    vi.stubEnv('CRON_SECRET', 's3cret');
    expect(ask('Bearer s3cret')).toBeNull();
    for (const bad of ['bearer s3cret', 'Bearer s3cre', 'Bearer s3cret2', 'Bearer  s3cret', 's3cret', `Bearer ${'x'.repeat(5000)}`]) {
      expect(ask(bad)?.status, bad.slice(0, 20)).toBe(401);
    }
  });

  it('is the constant-time one', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/cron/auth.ts'), 'utf8');
    expect(src).toContain('timingSafeEqual(');
    expect(src).not.toMatch(/===? `Bearer/);
  });
});

it('retention sends one Sentry check-in per real run', async () => {
  vi.stubEnv('CRON_SECRET', 's3cret');
  const { GET } = await import('@/app/api/cron/retention/route');
  await expect(GET(req('retention', 'GET', 'Bearer s3cret') as never)).rejects.toThrow('must not reach the database');
  expect(checkIn).toHaveBeenCalledTimes(1);
  expect(checkIn.mock.calls[0][0]).toMatchObject({ monitorSlug: 'cron-retention', status: 'error' });
});
