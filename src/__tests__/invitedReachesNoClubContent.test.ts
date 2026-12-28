import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join, relative, sep } from 'path';
import { NextRequest } from 'next/server';
import { requiresApproval } from '@/lib/auth/approval-gate';
import { exportedHandlers } from './helpers/routeGates';

/**
 * An account that waits (`invited`, `approved = false`) is turned away wherever a signed-out request is. The list is every handler of every
 * route file under app/api whose path asks for approval (lib/auth/approval-gate), so a new route is in it by itself. Each one is really
 * called twice, over an empty database: signed out, and with the session of that account. What answers signed-out requests is in
 * docs/route-auth-inventory.md, and what an account that waits may reach is in the approval gate.
 */
const ID = '00000000-0000-4000-8000-000000000001';
const INVITED = { id: ID, name: 'x', email: 'r@example.com', role: 'runner', group_id: null, status: 'invited', approved: false };
const WRITES = ['insert', 'update', 'upsert', 'delete'];
let wrote: string[] = [];

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { email: 'r@example.com' } }, error: null }) } }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const chain: object = new Proxy({}, {
        get: (_t, key) => {
          if (key === 'then') return (ok: (v: unknown) => unknown) => Promise.resolve({ data: table === 'athletes' ? [INVITED] : [], error: null }).then(ok);
          return () => { if (WRITES.includes(String(key))) wrote.push(table); return chain; };
        },
      });
      return chain;
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}));

const API = join(__dirname, '..', 'app', 'api');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(join(dir, e.name)) : e.name === 'route.ts' ? [join(dir, e.name)] : []);

// Enough for the routes that look at what was asked before they look at who asks.
const DAY = { date: '2026-12-27', weekStart: '2026-12-27', week: '2026-12-27', sourceWeek: '2026-12-27', month: '2026-12', day: 0 };
const NAMED = { id: ID, athleteId: ID, activityId: ID, sourceAthleteId: ID, followerId: ID, followeeId: ID, bucketKey: '5k', ...DAY };
const BODY = {
  ...NAMED, athleteIds: [ID], recipients: [ID], mode: 'replace', action: 'approve', option: 'skip', on: true, isRace: true, attending: true, name: 'x',
  message: 'x', answers: {}, optionIndex: 0, workout: { name: 'x' }, category: 'workouts', enabled: true, morningReminder: { enabled: true, time: '07:00' }, step: 'x',
};
const QUERY = new URLSearchParams(Object.entries({ ...NAMED, ids: ID, athleteIds: ID }).map(([k, v]) => [k, String(v)])).toString();

let seq = 0;
const session = () => `Bearer h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, email: 'r@example.com' })).toString('base64url')}.s${seq++}`;

interface Answer { status: number; code: unknown; wrote: string[] }
type Handler = (request: Request, ctx: { params: Promise<Record<string, unknown>> }) => Promise<Response>;
const answers: Array<{ handler: string; out: Answer; invited: Answer }> = [];

async function ask(handler: Handler, method: string, path: string, params: Record<string, unknown>, authorization?: string): Promise<Answer> {
  wrote = [];
  const request = new NextRequest(`https://x.example/api/${path}?${QUERY}`, {
    method, headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) }, ...(method === 'GET' || method === 'HEAD' ? {} : { body: JSON.stringify(BODY) }),
  });
  try {
    const res = await handler(request, { params: Promise.resolve(params) });
    const body = await res.json().catch(() => null) as { code?: unknown; error?: unknown } | null;
    return { status: res.status, code: body?.error === 'pending_approval' ? 'pending_approval' : body?.code, wrote };
  } catch { return { status: 0, code: 'threw', wrote }; }
}

beforeAll(async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.supabase.co');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
  vi.stubEnv('CRON_SECRET', 'only-the-clock');
  vi.stubGlobal('fetch', async () => { throw new Error('no network in a test'); });
  for (const say of ['error', 'warn', 'log', 'info'] as const) vi.spyOn(console, say).mockImplementation(() => {});
  for (const file of files(API)) {
    const params: Record<string, unknown> = {};
    const path = relative(API, file).split(sep).slice(0, -1).join('/')
      .replace(/\[+(\.\.\.)?(\w+)\]+/g, (_m, many: string | undefined, name: string) => { params[name] = many ? [ID] : name === 'feature' ? 'native_feed_v5' : ID; return ID; });
    if (!requiresApproval(`/api/${path}`)) continue;
    const route = await import(/* @vite-ignore */ file) as Record<string, Handler>;
    for (const method of exportedHandlers(readFileSync(file, 'utf8')).filter((m) => m !== 'OPTIONS')) {
      const out = await ask(route[method], method, path, params);
      answers.push({ handler: `${method} ${relative(API, file)}`, out, invited: await ask(route[method], method, path, params, session()) });
    }
  }
}, 600_000);

describe('an account that waits for approval', () => {
  const closed = () => answers.filter((a) => a.out.status === 401);

  it('is turned away by every handler that turns a signed-out request away', () => {
    expect(closed().filter((a) => ![401, 403].includes(a.invited.status)).map((a) => `${a.handler}: ${a.invited.status}`)).toEqual([]);
  });

  it('and nothing is written for it there', () => {
    expect(closed().filter((a) => a.invited.wrote.length).map((a) => `${a.handler}: ${a.invited.wrote.join(', ')}`)).toEqual([]);
  });

  it.each(['GET activities/[id]/kudos/route.ts', 'GET surveys/[id]/route.ts'])('%s: 401 signed out, 403 for that account', (handler) => {
    const a = answers.find((x) => x.handler === handler);
    expect([a?.out.status, a?.invited.status, a?.invited.code]).toEqual([401, 403, 'pending_approval']);
  });

  it('is told that it waits, by hundreds of handlers: the list above is not an empty one', () => {
    expect(closed().filter((a) => a.invited.status === 403 && a.invited.code === 'pending_approval').length).toBeGreaterThan(800);
  });
});
