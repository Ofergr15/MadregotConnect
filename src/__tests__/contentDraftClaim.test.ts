// S25: an approved draft goes out once. It is marked before it is published, so a list that cannot be
// read or changed publishes nothing, and a try that may have gone out is not repeated by itself.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const TIMEOUT = { code: '57014', message: 'timeout' };
let mem = createMemoryDb({ schema: {} });
/** Which reads / changes of the settings table time out (1 = the first). */
let failRead: number[] = [];
let failWrite: number[] = [];
let n = { read: 0, write: 0 };
/** Runs once, between a read of the list and the write that follows it. */
let meanwhile: (() => void) | null = null;
const failed = () => { const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: TIMEOUT }).then(ok) }; q.eq = q.is = q.select = () => q; q.maybeSingle = async () => ({ data: null, error: TIMEOUT }); return q; };
const client = {
  from: (t: string) => new Proxy(mem.client.from(t), {
    get: (o, k) => {
      const v = (o as unknown as Record<PropertyKey, unknown>)[k];
      if (typeof v !== 'function') return v;
      if (t === 'app_settings' && k === 'select') return (...a: unknown[]) => (failRead.includes(++n.read) ? failed() : v.apply(o, a));
      if (t === 'app_settings' && (k === 'update' || k === 'upsert')) return (...a: unknown[]) => { const m = meanwhile; meanwhile = null; m?.(); return failWrite.includes(++n.write) ? failed() : v.apply(o, a); };
      return v.bind(o);
    },
  }),
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client }));
const user = { email: 'a@x.test', athleteId: 'me', canApprove: true, isSuperUser: false };
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
const told = vi.fn(async () => ({}));
vi.mock('@/lib/push', () => ({ notifyAthlete: (...a: unknown[]) => told(...(a as [])) }));
const publish = vi.fn(async () => Response.json({ sent: 1 }));
vi.mock('@/app/api/admin/cheers/route', () => ({ POST: () => publish() }));
vi.mock('@/app/api/admin/publish/message/route', () => ({ POST: vi.fn() }));
vi.mock('@/app/api/admin/surveys/route', () => ({ POST: vi.fn() }));
vi.mock('@/app/api/admin/club-stories/route', () => ({ POST: vi.fn() }));
const { POST } = await import('@/app/api/admin/content/drafts/route');
const { addDraft } = await import('@/lib/access/drafts');

const DRAFT = { id: 'd1', kind: 'cheers', path: '/api/admin/cheers', body: { text: 'go' }, byId: 'writer', byName: 'W', at: '2026-12-20', title: 'go' };
const OTHER = { ...DRAFT, id: 'd2' };
type Kept = typeof DRAFT & { publishing?: { at: string; unclear?: boolean } };
const list = () => JSON.parse(mem.tables.app_settings[0].value as string) as Kept[];
const act = async (action: 'approve' | 'reject', more: object = {}) => {
  const r = await POST(new Request('https://x.test/api/admin/content/drafts', { method: 'POST', body: JSON.stringify({ id: 'd1', action, ...more }) }));
  return { status: r!.status, body: (await r!.json()) as { ok?: boolean; code?: string } };
};

beforeEach(() => {
  vi.useRealTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mem = createMemoryDb({ schema: { app_settings: ['key', 'value', 'updated_at'] }, unique: { app_settings: [['key']] } });
  mem.tables.app_settings.push({ key: 'content_drafts', value: JSON.stringify([DRAFT, OTHER]), updated_at: '2026-12-20T10:00:00.123456+00:00' });
  failRead = []; failWrite = []; n = { read: 0, write: 0 }; meanwhile = null;
  told.mockClear(); publish.mockReset(); publish.mockImplementation(async () => Response.json({ sent: 1 }));
});

describe('approving a draft', () => {
  it('goes out once, leaves the list, and the writer is told', async () => {
    expect(await act('approve')).toMatchObject({ status: 200, body: { ok: true } });
    expect(list()).toEqual([OTHER]);
    expect(told).toHaveBeenCalledTimes(1);
    expect((await act('approve')).status).toBe(404);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it.each([['read', () => { failRead = [1]; }], ['marked', () => { failWrite = [1]; }]])('a list that cannot be %s: nothing is published', async (_w, fail) => {
    fail();
    expect((await act('approve')).status).toBe(500);
    expect(publish).not.toHaveBeenCalled();
    expect(list()).toEqual([DRAFT, OTHER]);
  });

  it.each([['read', () => { failRead = [2]; }], ['changed', () => { failWrite = [2]; }]])('out, and then the list cannot be %s: a second approval does not send it again', async (_w, fail) => {
    // 1 = before the mark, 2 = before it leaves the list.
    fail();
    expect((await act('approve')).status).toBe(200);
    failRead = []; failWrite = [];
    expect(await act('approve')).toMatchObject({ status: 409, body: { code: 'publishing' } });
    vi.useFakeTimers({ now: Date.now() + 6 * 60_000, toFake: ['Date'] });
    expect(await act('approve')).toMatchObject({ status: 409, body: { code: 'publish-unclear' } });
    expect(publish).toHaveBeenCalledTimes(1);
    // It can be turned down now, so it does not wait for ever.
    expect((await act('reject')).status).toBe(200);
    expect(list()).toEqual([OTHER]);
  });

  it('two approvers at once: one publishes', async () => {
    const both = await Promise.all([act('approve'), act('approve')]);
    expect(both.map((r) => r.status).filter((s) => s === 200)).toHaveLength(1);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(list()).toEqual([OTHER]);
  });

  it('refused before anything went out: waits as before', async () => {
    publish.mockImplementation(async () => Response.json({ error: 'not a member' }, { status: 404 }));
    expect((await act('approve')).status).toBe(502);
    expect(list()).toEqual([DRAFT, OTHER]);
    expect(told).not.toHaveBeenCalled();
  });

  it.each([['failed', async () => Response.json({ error: 'x' }, { status: 500 })], ['threw', async () => { throw new Error('x'); }]])('%s half way: kept and marked, and goes out again only when that is asked for', async (_w, how) => {
    publish.mockImplementationOnce(how as never);
    expect(await act('approve')).toMatchObject({ status: 502, body: { code: 'publish-unclear' } });
    expect(list()[0]).toMatchObject({ id: 'd1', body: { text: 'go' }, publishing: { unclear: true } });
    expect(await act('approve')).toMatchObject({ status: 409, body: { code: 'publish-unclear' } });
    expect(publish).toHaveBeenCalledTimes(1);
    expect((await act('approve', { again: true })).status).toBe(200);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(list()).toEqual([OTHER]);
  });
});

it('a draft added while another is taken: neither is lost', async () => {
  const late = { ...DRAFT, id: 'd3' };
  meanwhile = () => Object.assign(mem.tables.app_settings[0], { value: JSON.stringify([late, DRAFT, OTHER]), updated_at: '2026-12-20T10:00:01+00:00' });
  expect((await act('reject')).status).toBe(200);
  expect(list()).toEqual([late, OTHER]);
});

it('the first draft ever', async () => {
  mem.tables.app_settings.length = 0;
  await addDraft(client as never, { kind: 'cheers', path: '/api/admin/cheers', body: { text: 'a' }, byId: null, byName: null });
  expect(list()).toHaveLength(1);
});

describe('many drafts wait', () => {
  it('the 101st is kept beside the oldest, and both are still there after one of them is handled', async () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ ...DRAFT, id: `d${i + 1}` })); // d100 is the oldest
    mem.tables.app_settings[0].value = JSON.stringify(many);
    const { id } = await addDraft(client as never, { kind: 'cheers', path: '/api/admin/cheers', body: { text: 'new' }, byId: 'writer', byName: 'W' });
    expect(list().map((d) => d.id)).toEqual([id, ...many.map((d) => d.id)]);
    expect(await act('reject')).toMatchObject({ status: 200 });
    expect(list()).toHaveLength(100);
    expect(list().some((d) => d.id === 'd100')).toBe(true);
  });
  it('one writer has up to 200: the next one is refused, nothing old goes, and another writer is not stopped', async () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ ...DRAFT, id: `d${i + 1}` }));
    mem.tables.app_settings[0].value = JSON.stringify(many.slice(1));
    const add = (byId: string) => addDraft(client as never, { kind: 'cheers', path: '/api/admin/cheers', body: { text: 'new' }, byId, byName: 'W' });
    await add('writer');
    const full = list();
    expect(full).toHaveLength(200);
    await expect(add('writer')).rejects.toMatchObject({ name: 'TooManyDrafts' });
    expect(list()).toEqual(full);
    await add('other');
    expect(list()).toHaveLength(201);
  });
});
