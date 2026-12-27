import { beforeEach, describe, expect, it, vi } from 'vitest';

/** POST /api/events: an event whose blocks were not stored stays saved, and the answer says so. */

const h = vi.hoisted(() => ({
  blocksFail: false,
  sendPushLocalized: vi.fn(async () => ({ sent: 1 })),
  inserts: [] as string[],
}));

vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { isStaff: true, isSuperUser: false, athleteId: 'coach-1' } }),
  authError: (a: { status: number }) => new Response('{}', { status: a.status }),
}));
vi.mock('@/lib/push', () => ({ resolveAudience: async () => [{ endpoint: 'sub-1' }], sendPushLocalized: h.sendPushLocalized }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      let row: unknown = {};
      let failed = false;
      const c: any = {};
      c.insert = (r: unknown) => {
        row = r; h.inserts.push(table);
        failed = table === 'event_blocks' && h.blocksFail;
        return c;
      };
      c.delete = () => c;
      c.eq = () => c;
      c.select = () => c;
      c.single = async () => ({ data: { id: 'evt-1', ...(row as object) }, error: null });
      c.then = (ok: any, no: any) => Promise.resolve({ data: null, error: failed ? { message: 'connection lost' } : null }).then(ok, no);
      return c;
    },
  }),
}));

const { POST } = await import('@/app/api/events/route');
const BLOCKS = [{ kind: 'free_text', enabled: true, config: { text: 'x' } }];
const BASE = { kind: 'race', name: 'Synthetic test event', date: '2026-12-06', location: 'Test', blocks: BLOCKS };
const post = async (b: object) => {
  const res = await POST(new Request('http://x/api/events', { method: 'POST', body: JSON.stringify(b) }));
  return { status: res.status, json: await res.json() };
};

beforeEach(() => {
  h.blocksFail = false; h.inserts = [];
  h.sendPushLocalized.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /api/events — blocks', () => {
  it('stored: the answer is as it was, with no new field', async () => {
    const r = await post({ ...BASE, status: 'draft' });
    expect(r.status).toBe(200);
    expect(h.inserts).toEqual(['events', 'event_blocks']);
    expect(r.json).not.toHaveProperty('blocksSaved');
  });
  it('a draft without its blocks: saved, said, nobody told', async () => {
    h.blocksFail = true;
    const r = await post({ ...BASE, status: 'draft' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ event: { id: 'evt-1' }, notified: false, blocksSaved: false });
    expect(h.sendPushLocalized).not.toHaveBeenCalled();
  });
  it('a published event without its blocks: said, and the club is told once', async () => {
    h.blocksFail = true;
    const r = await post(BASE);
    expect(r.json).toMatchObject({ event: { id: 'evt-1' }, notified: true, blocksSaved: false });
    expect(h.sendPushLocalized).toHaveBeenCalledTimes(1);
  });
  it('no blocks were sent: nothing to say', async () => {
    h.blocksFail = true;
    const { blocks: _none, ...bare } = BASE;
    const r = await post({ ...bare, status: 'draft' });
    expect(r.json).not.toHaveProperty('blocksSaved');
  });
});
