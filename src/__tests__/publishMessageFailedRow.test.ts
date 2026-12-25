import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 14.12 report: "publish › message" inserted its scheduled_notifications row as 'scheduled' with
 * next_run_at = now and then sent. A throw in the send left that row 'scheduled', the route answered
 * 500, the coach retried, and cron/notifications sent the first attempt a minute later too: the
 * same push twice. A failed request now leaves no 'scheduled' row behind, so the cron finds nothing.
 */

type Row = Record<string, unknown> & { id: string };
const table: Row[] = [];
const sends: unknown[] = [];
const h = vi.hoisted(() => ({ throwOn: 0, unreadOn: 0, insertFailsOn: 0, inserts: 0, calls: 0, duringSend: null as null | (() => Promise<void>) }));

/** A tiny stateful scheduled_notifications: insert/select/update/delete with eq/in/not-in/lte. */
function memDb() {
  let seq = 0;
  const chain = () => {
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: Record<string, unknown> | null = null;
    const preds: Array<(r: Row) => boolean> = [];
    const run = () => {
      if (op === 'insert') { const r = { id: `n${++seq}`, ...payload } as Row; table.push(r); return [r]; }
      const hit = table.filter((r) => preds.every((p) => p(r)));
      if (op === 'update') { for (const r of hit) Object.assign(r, payload); return hit; }
      if (op === 'delete') { for (const r of hit) table.splice(table.indexOf(r), 1); return hit; }
      return hit;
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const b: any = {
      insert: (v: Record<string, unknown>) => { op = 'insert'; payload = v; return b; },
      update: (v: Record<string, unknown>) => { op = 'update'; payload = v; return b; },
      delete: () => { op = 'delete'; return b; },
      select: () => b,
      eq: (k: string, v: unknown) => { preds.push((r) => r[k] === v); return b; },
      in: (k: string, v: unknown[]) => { preds.push((r) => v.includes(r[k])); return b; },
      not: (k: string, _o: string, list: string) => { const xs = list.replace(/[()]/g, '').split(','); preds.push((r) => !xs.includes(String(r[k]))); return b; },
      lte: (k: string, v: string) => { preds.push((r) => String(r[k]) <= v); return b; },
      single: () => (op === 'insert' && ++h.inserts === h.insertFailsOn) ? Promise.resolve({ data: null, error: { message: 'down' } }) : Promise.resolve({ data: run()[0] ?? null, error: null }),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(res, rej),
    };
    return b;
  };
  // The record of a send to several (lib/publish/earlier-try) is another table: nothing is kept there here.
  const settings = { select: () => settings, eq: () => settings, maybeSingle: async () => ({ data: null, error: null }), upsert: async () => ({ error: null }) };
  return { from: (name: string) => (name === 'app_settings' ? settings : chain()) };
}
const db = memDb();

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/access/publish-gate', () => ({ publishGate: async () => ({ denied: null, user: { email: 'coach@x', athleteId: 'me', name: 'Coach' } }) }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => true }));
vi.mock('@/lib/notifications/send', () => ({
  sendNotification: async (...args: unknown[]) => {
    h.calls++;
    const during = h.duringSend; h.duringSend = null;
    if (during) await during();
    if (h.calls === h.throwOn) throw new Error('push down');
    if (h.calls === h.unreadOn) throw new (await import('@/lib/notifications/people-not-read')).PeopleNotRead('the club');
    sends.push(args);
    return { sent: 1 };
  },
}));
vi.mock('@/lib/feed/announce', () => ({ publishAnnouncement: async () => {} }));
vi.mock('@/lib/feed/audience', () => ({ packFeedAudienceOn: async () => false }));
vi.mock('@/lib/week-setup/server', () => ({ logWeek: async () => {} }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/sentry/cron', () => ({ monitorCron: (_n: string, fn: unknown) => fn }));

const post = (body: unknown) => new Request('http://localhost/api/admin/publish/message', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const A1 = '00000000-0000-4000-8000-000000000001';
const A2 = '00000000-0000-4000-8000-000000000002';
const A3 = '00000000-0000-4000-8000-000000000003';
const cron = () => new Request('http://localhost/api/cron/notifications');

beforeEach(() => {
  table.length = 0; sends.length = 0; h.calls = 0; h.throwOn = 0; h.unreadOn = 0; h.insertFailsOn = 0; h.inserts = 0; h.duringSend = null;
  delete process.env.CRON_SECRET;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('publish › message: a failed send is never picked up by the cron', () => {
  it('send now throws → 500, no scheduled row left, the cron sends nothing', async () => {
    h.throwOn = 1;
    const { POST } = await import('@/app/api/admin/publish/message/route');
    const res = await POST(post({ text: 'שלום לכולם', audience: { mode: 'all' }, push: true }));
    expect(res.status).toBe(500);
    expect(table.filter((r) => r.status === 'scheduled')).toEqual([]);

    const { GET } = await import('@/app/api/cron/notifications/route');
    const out = await (await GET(cron())).json();
    expect(out.processed).toBe(0);
    expect(sends).toEqual([]);
  });

  it('two people, the second send throws → the first stays sent, the second is gone, the cron sends nothing', async () => {
    h.throwOn = 2;
    const { POST } = await import('@/app/api/admin/publish/message/route');
    const res = await POST(post({ text: 'שלום', audience: { mode: 'people', athleteIds: [A1, A2] }, push: true }));
    expect(res.status).toBe(500);
    expect(table.map((r) => r.status)).toEqual(['sent']);
    sends.length = 0;

    const { GET } = await import('@/app/api/cron/notifications/route');
    expect((await (await GET(cron())).json()).processed).toBe(0);
    expect(sends).toEqual([]);
  });

  it('two people, the second could not be read → no 500 to repeat it on; the cron sends the second one only', async () => {
    h.unreadOn = 2;
    const { POST } = await import('@/app/api/admin/publish/message/route');
    const res = await POST(post({ text: 'שלום', audience: { mode: 'people', athleteIds: [A1, A2] }, push: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sent: 1, waiting: true, scheduled: false });
    expect(table.map((r) => r.status)).toEqual(['sent', 'scheduled']);
    sends.length = 0;

    const { GET } = await import('@/app/api/cron/notifications/route');
    await GET(cron());
    await GET(cron());
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject([expect.anything(), { id: A2 }, expect.anything()]);
    expect(table.map((r) => r.status)).toEqual(['sent', 'sent']);
  });

  it('nobody could be read yet → the answer says scheduled, not "sent to 0", and the cron sends it', async () => {
    h.unreadOn = 1;
    const { POST } = await import('@/app/api/admin/publish/message/route');
    const res = await POST(post({ text: 'שלום', audience: { mode: 'all' }, push: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sent: 0, waiting: true, scheduled: true });
    expect(sends).toEqual([]);

    const { GET } = await import('@/app/api/cron/notifications/route');
    await GET(cron());
    expect(sends).toHaveLength(1);
    expect(table.map((r) => r.status)).toEqual(['sent']);
  });

  it('three people, the second not read and the third fails → 500, and the second is not left for the cron either', async () => {
    h.unreadOn = 2;
    h.insertFailsOn = 3;
    const { POST } = await import('@/app/api/admin/publish/message/route');
    const res = await POST(post({ text: 'שלום', audience: { mode: 'people', athleteIds: [A1, A2, A3] }, push: true }));
    expect(res.status).toBe(500);
    expect(table.map((r) => [r.audience_id, r.status])).toEqual([[A1, 'sent']]);
  });

  it('a successful send now still marks the row sent, and the cron leaves it', async () => {
    const { POST } = await import('@/app/api/admin/publish/message/route');
    const res = await POST(post({ text: 'שלום', audience: { mode: 'all' }, push: true }));
    expect(res.status).toBe(200);
    const said = await res.json();
    expect(said).toMatchObject({ sent: 1, scheduled: false });
    expect(said).not.toHaveProperty('waiting');
    expect(table.map((r) => r.status)).toEqual(['sent']);
    sends.length = 0;
    const { GET } = await import('@/app/api/cron/notifications/route');
    expect((await (await GET(cron())).json()).processed).toBe(0);
    expect(sends).toEqual([]);
  });

  it('a scheduled message that succeeds stays scheduled for the cron (control)', async () => {
    const { POST } = await import('@/app/api/admin/publish/message/route');
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const res = await POST(post({ text: 'מחר', audience: { mode: 'all' }, push: true, scheduleAt: at }));
    expect(res.status).toBe(200);
    expect(table.map((r) => r.status)).toEqual(['scheduled']);
  });

  it('the every-minute cron running while a send-now is going out does not send it again', async () => {
    let cronProcessed = -1;
    h.duringSend = async () => {
      const { GET } = await import('@/app/api/cron/notifications/route');
      cronProcessed = (await (await GET(cron())).json()).processed;
    };
    const { POST } = await import('@/app/api/admin/publish/message/route');
    const res = await POST(post({ text: 'שלום', audience: { mode: 'all' }, push: true }));
    expect(res.status).toBe(200);
    expect(cronProcessed).toBe(0);
    expect(sends).toHaveLength(1);
    expect(table.map((r) => r.status)).toEqual(['sent']);
  });
});
