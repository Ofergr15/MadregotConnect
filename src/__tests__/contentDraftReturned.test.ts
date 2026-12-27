// native_draft_returned: a refused draft goes back to its writer with the reason, and only to them. Off = dropped, as before.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const TIMEOUT = { code: '57014', message: 'timeout' };
let mem = createMemoryDb({ schema: {} });
/** Whether this query times out. */
let broken: (q: { table: string; op?: string; filters: string[] }) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
const BOSS = { email: 'a@x.test', athleteId: 'boss', canApprove: true, isSuperUser: false };
let user: Record<string, unknown> = BOSS;
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
const told = vi.fn(async () => ({}));
vi.mock('@/lib/push', () => ({ notifyAthlete: (...a: unknown[]) => told(...(a as [])) }));
const publish = vi.fn(async () => Response.json({ sent: 1 }));
vi.mock('@/app/api/admin/cheers/route', () => ({ POST: () => publish() }));
vi.mock('@/app/api/admin/publish/message/route', () => ({ POST: vi.fn() }));
vi.mock('@/app/api/admin/surveys/route', () => ({ POST: vi.fn() }));
vi.mock('@/app/api/admin/club-stories/route', () => ({ POST: vi.fn() }));
const { GET: waiting, POST: decide } = await import('@/app/api/admin/content/drafts/route');
const { GET: mine, POST: done } = await import('@/app/api/admin/content/drafts/mine/route');

const DRAFT = { id: 'd1', kind: 'cheers', path: '/api/admin/cheers', body: { text: 'go', days: 3 }, byId: 'writer', byName: 'W', at: '2026-12-20', title: 'go' };
const OTHER = { ...DRAFT, id: 'd2', byId: 'writer-2' };
const stored = (key: string) => mem.tables.app_settings.find((r) => r.key === key)?.value as string | undefined;
const list = () => JSON.parse(stored('content_drafts')!) as (typeof DRAFT)[];
const kept = () => JSON.parse(stored('content_drafts_returned') ?? '[]') as (typeof DRAFT & { reason: string | null })[];
const req = (body: object) => new Request('https://x.test/api/admin/content/drafts', { method: 'POST', body: JSON.stringify(body) });
const answer = async (r: Response | undefined) => ({ status: r!.status, body: (await r!.json()) as Record<string, unknown> });
const reject = async (more: object = {}) => { user = BOSS; return answer(await decide(req({ id: 'd1', action: 'reject', ...more }))); };
const asWriter = async (id = 'writer', more: object = {}) => { user = { athleteId: id, ...more }; return answer(await mine(req({}))); };
const clear = async (as: string, more: object = {}) => { user = { athleteId: as, ...more }; return answer(await done(req({ id: 'd1', action: 'clear' }))); };
const turnOn = (scope_type = 'club', scope_id = '*') => mem.tables.feature_enablements.push({ feature: 'native_draft_returned', scope_type, scope_id, enabled: true, set_by: 'x', set_at: 'now' });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  broken = () => false;
  mem = createMemoryDb({
    schema: {
      app_settings: ['key', 'value', 'updated_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      athletes: ['id', 'role', 'extra_roles', 'group_id', 'is_academy'],
    },
    unique: { app_settings: [['key']] },
    fail: (q: unknown) => (broken(q as never) ? TIMEOUT : null),
  } as never);
  mem.tables.athletes = ['boss', 'writer', 'writer-2'].map((id) => ({ id, role: 'runner', extra_roles: [], group_id: null, is_academy: false }));
  mem.tables.app_settings.push({ key: 'content_drafts', value: JSON.stringify([DRAFT, OTHER]), updated_at: '2026-12-20T10:00:00.123456+00:00' });
  told.mockClear(); publish.mockClear();
});

describe('off', () => {
  it('a refused draft is dropped as before, with nothing kept, a reason or not', async () => {
    expect(await reject({ reason: 'too long' })).toEqual({ status: 200, body: { ok: true, result: null } });
    expect(list()).toEqual([OTHER]);
    expect(stored('content_drafts_returned')).toBeUndefined();
    expect((await asWriter()).body).toEqual({ returned: [] });
  });

  it('a switch that was not read: a refusal with a reason does nothing, one without goes on as before', async () => {
    broken = (q) => q.table === 'feature_enablements';
    expect((await reject({ reason: 'too long' })).status).toBe(500);
    expect(list()).toEqual([DRAFT, OTHER]);
    expect((await reject()).status).toBe(200);
    expect(list()).toEqual([OTHER]);
    expect((await asWriter()).status).toBe(503);
  });
});

describe('on', () => {
  beforeEach(() => { turnOn(); });

  it('goes back to its writer whole, with the reason, and the approver is not named', async () => {
    expect(await reject({ reason: '  too long  ' })).toMatchObject({ status: 200, body: { ok: true, returned: true } });
    expect(list()).toEqual([OTHER]);
    const r = (await asWriter()).body.returned as Record<string, unknown>[];
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ id: 'd1', path: '/api/admin/cheers', body: { text: 'go', days: 3 }, reason: 'too long' });
    expect(Object.keys(r[0]).sort()).toEqual(['at', 'body', 'id', 'kind', 'path', 'reason', 'returnedAt', 'title']);
    // Nothing new is sent: the one message there was.
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('without a reason it goes back too', async () => {
    await reject({ reason: '   ' });
    expect((await asWriter()).body.returned).toMatchObject([{ id: 'd1', reason: null }]);
  });

  it('nobody else sees it: not another writer, not the approver, not whoever views the app as the writer', async () => {
    await reject({ reason: 'no' });
    expect((await asWriter('writer-2')).body).toEqual({ returned: [] });
    expect((await asWriter('boss', BOSS)).body).toEqual({ returned: [] });
    expect((await asWriter('writer', { viewingAsBy: 'a@x.test' })).body).toEqual({ returned: [] });
    user = BOSS;
    expect((await answer(await waiting(req({})))).body).toEqual({ drafts: [OTHER] });
  });

  it('it cannot be approved or refused again, and only the writer takes it away', async () => {
    await reject({ reason: 'no' });
    expect((await reject({ reason: 'again' })).status).toBe(404);
    expect((await answer(await decide(req({ id: 'd1', action: 'approve' })))).status).toBe(404);
    expect(publish).not.toHaveBeenCalled();
    expect((await clear('writer-2')).status).toBe(200);
    expect((await clear('writer', { viewingAsBy: 'a@x.test' })).status).toBe(403);
    expect(kept()).toMatchObject([{ id: 'd1', reason: 'no' }]);
    expect((await clear('writer')).status).toBe(200);
    expect(kept()).toEqual([]);
  });

  it('a save that fails on the way loses nothing', async () => {
    broken = (q) => q.table === 'app_settings' && q.filters.join(' ').includes('content_drafts_returned');
    expect((await reject({ reason: 'no' })).status).toBe(500);
    expect(list()).toEqual([DRAFT, OTHER]);
    broken = () => false;
    expect((await reject({ reason: 'no' })).status).toBe(200);
    expect(kept()).toHaveLength(1);
  });

  it.each([['read again', false], ['not read either', true]])('the draft left the list and only the answer was lost, %s: the copy is kept', async (_w, blind) => {
    const real = mem.client.from.bind(mem.client);
    let gone = false;
    const from = vi.spyOn(mem.client, 'from').mockImplementation(((table: string) => {
      const q = real(table as never) as unknown as Record<string, (...a: unknown[]) => unknown>;
      if (table !== 'app_settings') return q;
      return new Proxy(q, { get: (o, k: string) => {
        const v = o[k];
        if (typeof v !== 'function') return v;
        if (k === 'select' && gone && blind) return () => { throw new Error('timeout'); };
        if (k === 'update' && !gone) return (...a: unknown[]) => {
          const value = (a[0] as { value: string }).value;
          if (value.includes('"mark"') || value.includes('"d1"')) return v.apply(o, a);
          // Stored, and then no answer.
          gone = true;
          mem.tables.app_settings.find((r) => r.key === 'content_drafts')!.value = value;
          throw new Error('timeout');
        };
        return v.bind(o);
      } });
    }) as never);
    const r = await reject({ reason: 'no' });
    from.mockRestore();
    expect(r.status).toBe(blind ? 500 : 200);
    expect(list()).toEqual([OTHER]);
    expect((await asWriter()).body.returned).toMatchObject([{ id: 'd1', reason: 'no' }]);
  });

  it('a published draft leaves no returned copy of itself', async () => {
    const copy = { ...DRAFT, returnedAt: '2026-12-21', reason: 'no', mark: 'm' };
    mem.tables.app_settings.push({ key: 'content_drafts_returned', value: JSON.stringify([copy, { ...copy, id: 'd9' }]), updated_at: '2026-12-21T10:00:00+00:00' });
    user = BOSS;
    expect((await decide(req({ id: 'd1', action: 'approve' })))!.status).toBe(200);
    expect(kept().map((x) => x.id)).toEqual(['d9']);
  });

  it('two approvers refuse at once: one copy, one answer', async () => {
    const both = await Promise.all([reject({ reason: 'a' }), reject({ reason: 'b' })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 404]);
    expect((await asWriter()).body.returned).toHaveLength(1);
    expect(kept()).toHaveLength(1);
  });

  it('a reason that is too long is refused, and an unsigned draft is dropped as before', async () => {
    expect((await reject({ reason: 'x'.repeat(301) })).status).toBe(400);
    mem.tables.app_settings[0].value = JSON.stringify([{ ...DRAFT, byId: null }]);
    expect((await reject({ reason: 'no' })).body).toEqual({ ok: true, result: null });
    expect(kept()).toEqual([]);
  });

  it('one that may be published already is only taken off the list, as before', async () => {
    mem.tables.app_settings[0].value = JSON.stringify([{ ...DRAFT, publishing: { at: '2026-12-20T10:00:00.000Z', unclear: true } }]);
    expect((await reject()).body).toEqual({ ok: true, result: null });
    expect(list()).toEqual([]);
    expect(kept()).toEqual([]);
  });

  it('one writer keeps the last twenty, and does not push out another', async () => {
    const { returnDraft } = await import('@/lib/access/drafts');
    const many = Array.from({ length: 22 }, (_, i) => ({ ...DRAFT, id: `m${i}` }));
    mem.tables.app_settings[0].value = JSON.stringify([OTHER, ...many]);
    await returnDraft(mem.client as never, OTHER as never, null);
    for (const d of many) await returnDraft(mem.client as never, d as never, null);
    expect(kept().filter((x) => x.byId === 'writer')).toHaveLength(20);
    expect(kept().filter((x) => x.byId === 'writer-2')).toHaveLength(1);
  });
});

it('on for the writer alone is enough', async () => {
  turnOn('athlete', 'writer');
  expect((await reject({ reason: 'no' })).body).toMatchObject({ returned: true });
  expect((await asWriter()).body.returned).toHaveLength(1);
});
