// Two admins at once do not undo each other's grants, and a draft that may be out already is not called "not
// published".
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

let mem = createMemoryDb({ schema: {} });
/** Runs once, between a read of the row that holds this key and the write that follows it. */
let meanwhile: { key: string; run: () => void } | null = null;
const db = {
  from: (t: string) => {
    const table = mem.client.from(t);
    const own: Record<PropertyKey, unknown> = {
      select: (cols: string) => { table.select(cols); return q; },
      eq: (col: string, val: unknown) => {
        const read = table.eq(col, val).maybeSingle.bind(table);
        table.maybeSingle = async () => {
          const row = structuredClone(await read());
          if (meanwhile?.key === val) { const m = meanwhile!; meanwhile = null; m.run(); }
          return row;
        };
        return table;
      },
    };
    const q: object = new Proxy(table, { get: (o, k) => (t === 'app_settings' && own[k]) || (typeof o[k] === 'function' ? o[k].bind(o) : o[k]) });
    return q;
  },
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
const user = { email: 'a@x.test', athleteId: 'me', canApprove: true, isSuperUser: false, isStaff: false, role: 'runner', roles: ['runner'] };
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
type Told = { athleteId: string; copy: (locale: string) => { title: string; body: string } };
const told = vi.fn(async (_o: Told) => ({}));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: (o: Told) => told(o) }));
const cheer = vi.fn(async () => Response.json({ sent: 1 }));
vi.mock('@/app/api/admin/cheers/route', () => ({ POST: () => cheer() }));
const route = await import('@/app/api/admin/content/drafts/route');
const { appendLog, setContentLevel, setPodiumForOthers } = await import('@/lib/access/grants');

const CHEER = { id: 'd1', kind: 'cheers', path: '/api/admin/cheers', body: { text: 'go' }, byId: 'writer', byName: 'W', at: '2026-12-20', title: null };
const put = (key: string, value: unknown) => {
  const row = { key, value: JSON.stringify(value), updated_at: new Date().toISOString() };
  const old = mem.tables.app_settings.find((r) => r.key === key);
  // Written later than what was read, as another request's save is.
  if (old) Object.assign(old, row, { updated_at: new Date(Date.parse(old.updated_at as string) + 1000).toISOString() }); else mem.tables.app_settings.push(row);
};
const stored = (key: string) => JSON.parse(mem.tables.app_settings.find((r) => r.key === key)!.value as string);
const act = async (action: 'approve' | 'reject', more: object = {}) => {
  const r = (await route.POST(new Request('https://x.test/api/admin/content/drafts', { method: 'POST', body: JSON.stringify({ id: 'd1', action, ...more }) })))!;
  return { status: r.status, body: await r.json() as object };
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mem = createMemoryDb({ schema: { app_settings: ['key', 'value', 'updated_at'], athletes: ['id', 'name', 'email'], surveys: ['id'] }, unique: { app_settings: [['key']] } });
  meanwhile = null; told.mockClear(); cheer.mockReset(); cheer.mockImplementation(async () => Response.json({ sent: 1 }));
});

describe('a draft in doubt', () => {
  const doubt = { ...CHEER, publishing: { at: '2026-12-20T10:00:00Z', unclear: true } };
  const said = () => told.mock.calls[0][0].copy('he');

  it('turned down: the writer is not told that it did not go out', async () => {
    put('content_drafts', [doubt]);
    expect((await act('reject')).status).toBe(200);
    expect(said().title).toBe('לא יפורסם שוב, וייתכן שכבר יצא');
    expect(said().body).not.toContain('לא יצא');
  });

  it('never tried: told as before', async () => {
    put('content_drafts', [CHEER]);
    await act('reject');
    expect(said()).toEqual({ title: 'לא אושר הפעם', body: 'מה ששלחת לאישור לא יצא' });
  });

  it('tried again and refused: still in doubt', async () => {
    put('content_drafts', [doubt]);
    cheer.mockImplementation(async () => Response.json({ error: 'not a member' }, { status: 404 }));
    expect((await act('approve', { again: true })).status).toBe(502);
    expect(stored('content_drafts')[0]).toMatchObject({ id: 'd1', publishing: { unclear: true } });
  });
});

describe('two admins at once', () => {
  const START = { gone: { content: { share: 3 } }, stays: { content: { photos: 1 } } };
  const level = () => setContentLevel(db as never, { athleteId: 't1', kind: 'cheers', level: 3, by: 'me' });
  beforeEach(() => { put('access_grants', START); put('access_log', []); });

  it.each([
    ['a level', level, { content: { cheers: 3 } }],
    ['the podium flag', () => setPodiumForOthers(db as never, { athleteId: 't1', on: true }), { podium: { forOthers: true } }],
  ])('%s does not bring back a right that was just taken away', async (_what, save, mine) => {
    meanwhile = { key: 'access_grants', run: () => put('access_grants', { stays: START.stays }) };
    const answered = await save();
    expect(stored('access_grants')).toEqual({ stays: START.stays, t1: mine });
    expect(answered).toEqual(stored('access_grants'));
  });

  it('the log has one line for the change, from the level it really replaced', async () => {
    meanwhile = { key: 'access_grants', run: () => put('access_grants', { ...START, t1: { content: { cheers: 1 } } }) };
    await level();
    expect(stored('access_log')).toEqual([expect.objectContaining({ athleteId: 't1', kind: 'cheers', from: 1, to: 3 })]);
  });

  it('the other admin made the same change: no second line for it', async () => {
    meanwhile = { key: 'access_grants', run: () => put('access_grants', { ...START, t1: { content: { cheers: 3 } } }) };
    await level();
    expect(stored('access_log')).toEqual([]);
  });

  it('a log line written meanwhile stays', async () => {
    const other = { at: 'then', by: 'x', athleteId: 'y', what: 'w' };
    meanwhile = { key: 'access_log', run: () => put('access_log', [other]) };
    await appendLog(db as never, { by: 'me', athleteId: 't1', what: 'z' });
    expect(stored('access_log')).toEqual([expect.objectContaining({ what: 'z' }), other]);
  });

  it('changed under it on every try: an error, and nothing of it is stored', async () => {
    const again = (n: number) => { meanwhile = { key: 'access_grants', run: () => { put('access_grants', { ...START, n: { content: { photos: 1 } } }); if (n) again(n - 1); } }; };
    again(9);
    await expect(level()).rejects.toThrow('changed by others');
    meanwhile = null;
    expect(stored('access_grants')).not.toHaveProperty('t1');
    expect(stored('access_log')).toEqual([]);
  });
});
