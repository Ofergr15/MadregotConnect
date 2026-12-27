import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * 26.12: a message whose chosen hour had passed (or was under a minute away) was read as "now" and went out at once, also when
 * an approver came to it the next day. It is refused, and only an approver's explicit "send now" sends it. Real routes and the
 * real scheduled-send job, synthetic people only.
 */
const SCHEMA = {
  feed_items: ['id', 'type', 'author_athlete_id', 'body', 'media', 'payload', 'group_id', 'visibility', 'occurred_at', 'pinned_until', 'deleted_at'],
  scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'image_url', 'audience_type', 'audience_id', 'schedule_type', 'scheduled_at', 'recur_interval', 'recur_unit', 'next_run_at', 'status', 'created_by', 'last_sent_at', 'sent_count', 'survey_id', 'updated_at'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  app_settings: ['key', 'value', 'updated_at'],
  athletes: ['id', 'name', 'email'],
};
let mem = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
const user = { email: 'a@x.test', athleteId: 'me', name: 'Approver', canApprove: true, isSuperUser: false, isStaff: true, role: 'coach', roles: ['coach'] };
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
vi.mock('@/lib/access/grants', async (orig) => ({ ...(await orig<object>()), readGrants: async () => ({}), levelsFor: () => ({ messages: 2 }) }));
const pushes: unknown[] = [];
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => true }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: async (...a: unknown[]) => { pushes.push(a[1]); return { sent: 1 }; } }));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: async () => ({}), resolveAudience: async () => [] }));
vi.mock('@/lib/week-setup/server', async (orig) => ({ ...(await orig<object>()), logWeek: async () => {} }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/sentry/cron', () => ({ monitorCron: (_n: string, fn: unknown) => fn }));

const { POST: message } = await import('@/app/api/admin/publish/message/route');
const { POST: decide } = await import('@/app/api/admin/content/drafts/route');
const { GET: job } = await import('@/app/api/cron/notifications/route');
const { HOUR_PASSED, HOUR_PASSED_UNSURE, SAVED_UNSURE, sendHour } = await import('@/lib/publish/passed-hour');

const NOW = Date.parse('2026-12-26T12:00:00.000Z');
const at = (sec: number) => new Date(NOW + sec * 1000).toISOString();
const req = (path: string, body: unknown) => new Request(`https://x.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const answer = async (r: Response | undefined) => ({ status: r!.status, body: (await r!.json()) as Record<string, unknown> });
const ALL = { text: 'Line\nBody', audience: { mode: 'all' }, push: true };
const send = async (more: object = {}) => answer(await message(req('/api/admin/publish/message', { ...ALL, ...more })));
const approve = async (more: object = {}) => answer(await decide(req('/api/admin/content/drafts', { id: 'd1', action: 'approve', ...more })));
const stored = () => mem.tables.app_settings.find((r) => r.key === 'content_drafts');
const list = () => JSON.parse(String(stored()?.value ?? '[]')) as Array<{ id: string; publishing?: unknown; body: unknown }>;
const seed = (more: object = {}, draft: object = {}) => mem.tables.app_settings.push({ key: 'content_drafts', updated_at: '2026-12-25T10:00:00Z', value: JSON.stringify([{
  id: 'd1', kind: 'messages', path: '/api/admin/publish/message', body: { ...ALL, ...more }, byId: 'w', byName: 'W', at: '2026-12-25T10:00:00Z', title: 'Line', ...draft,
}]) });
const rows = () => mem.tables.scheduled_notifications;
const nothingOut = () => { expect(pushes).toEqual([]); expect(rows()).toEqual([]); expect(mem.tables.feed_items).toEqual([]); };
const refused = { status: 409, body: { ...HOUR_PASSED } };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  mem = createMemoryDb({ schema: SCHEMA });
  pushes.length = 0;
  user.canApprove = true;
});
afterEach(() => { vi.useRealTimers(); });

describe('sent directly', () => {
  it.each([['a day ago', at(-86_400)], ['a second ago', at(-1)], ['now', at(0)], ['in 59 seconds', at(59)], ['in a minute exactly', at(60)], ['not a time', 'tomorrow'], ['a number', NOW + 9e6]])(
    '%s: refused in words, and nothing is sent, posted or scheduled', async (_n, scheduleAt) => {
      expect(await send({ scheduleAt })).toEqual(refused);
      expect(await send({ scheduleAt, push: false })).toEqual(refused);
      nothingOut();
      expect(HOUR_PASSED.error).toMatch(/[א-ת]/);
    });
  it.each([['absent', {}], ['null', { scheduleAt: null }], ['empty', { scheduleAt: '' }]])('no hour (%s): goes out now, as before', async (_n, more) => {
    expect(await send(more)).toMatchObject({ status: 200, body: { sent: 1, scheduled: false } });
    expect(pushes).toHaveLength(1);
    expect(rows()).toMatchObject([{ schedule_type: 'now', scheduled_at: null, status: 'sent' }]);
  });
  it('from 61 seconds ahead: scheduled, as before', async () => {
    expect(await send({ scheduleAt: at(61) })).toMatchObject({ status: 200, body: { scheduled: true } });
    expect(pushes).toEqual([]);
    expect(rows()).toMatchObject([{ schedule_type: 'once_at', next_run_at: at(61), status: 'scheduled' }]);
  });
  it('a publisher who needs approval is told at once, and no draft is kept', async () => {
    user.canApprove = false;
    expect(await send({ scheduleAt: at(-60) })).toEqual(refused);
    expect(list()).toEqual([]);
    expect((await send({ scheduleAt: at(3600) })).status).toBe(202);
    expect(list()).toHaveLength(1);
  });
});

describe('saved for its hour, the answer lost, and tried again when the hour is too close', () => {
  const HOUR = at(70);
  const later = (sec = 20) => vi.setSystemTime(NOW + sec * 1000);
  const PACKS = { audience: { mode: 'groups', groupIds: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'] } };
  const unsure = { status: 409, body: { ...HOUR_PASSED_UNSURE } };

  it.each([['everyone', {}], ['two packs', PACKS], ['with a pin', { pin: 'day' }], ['with a picture', { imageUrl: 'https://x.test/a.png' }]])('%s: answered as the first one, and nothing is written', async (_n, more) => {
    const first = await send({ ...more, scheduleAt: HOUR });
    expect(first).toMatchObject({ status: 200, body: { scheduled: true } });
    const before = JSON.stringify(mem.tables);
    later();
    expect(await send({ ...more, scheduleAt: HOUR })).toEqual(first);
    expect(JSON.stringify(mem.tables)).toBe(before);
    expect(pushes).toEqual([]);
  });
  it('the same hour written in another way is the same hour', async () => {
    await send({ scheduleAt: '2026-12-26T14:01:10+02:00' });
    later();
    expect((await send({ scheduleAt: HOUR })).status).toBe(200);
  });
  it('it went out by now: the same answer, not "nothing was sent"', async () => {
    await send({ scheduleAt: HOUR });
    later(130);
    await job(new Request('https://x.test/api/cron/notifications') as never);
    expect(rows()).toMatchObject([{ status: 'sent' }]);
    expect(await send({ scheduleAt: HOUR })).toMatchObject({ status: 200, body: { scheduled: true } });
    expect(pushes).toHaveLength(1);
  });
  it.each([
    ['other words', { text: 'Line\nOther' }], ['another picture', { imageUrl: 'https://x.test/b.png' }], ['another hour', { scheduleAt: at(75) }], ['another audience', PACKS], ['without the push', { push: false }],
  ])('%s: refused as before', async (_n, more) => {
    await send({ scheduleAt: HOUR });
    later();
    expect(await send({ scheduleAt: HOUR, ...more })).toEqual(refused);
    expect(rows()).toHaveLength(1);
  });
  it("somebody else's, or one that was cancelled: refused as before", async () => {
    await send({ scheduleAt: HOUR });
    later();
    rows()[0].created_by = 'b@x.test';
    expect(await send({ scheduleAt: HOUR })).toEqual(refused);
    Object.assign(rows()[0], { created_by: user.email, status: 'cancelled' });
    expect(await send({ scheduleAt: HOUR })).toEqual(refused);
  });
  it('only one of the packs has it, or it can not be read: refused, in words that do not say nothing was sent', async () => {
    await send({ ...PACKS, scheduleAt: HOUR });
    later();
    const [one] = rows().splice(1, 1);
    expect(await send({ ...PACKS, scheduleAt: HOUR })).toEqual(unsure);
    rows().push(one);
    const from = mem.client.from.bind(mem.client);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    mem.client.from = ((t: string) => { if (t === 'scheduled_notifications') throw new Error('timeout'); return from(t); }) as typeof mem.client.from;
    expect(await send({ ...PACKS, scheduleAt: HOUR })).toEqual(unsure);
    quiet.mockRestore();
    expect(HOUR_PASSED_UNSURE).toMatchObject({ code: HOUR_PASSED.code, unsure: true });
    expect(HOUR_PASSED).not.toHaveProperty('unsure');
    expect(HOUR_PASSED_UNSURE.error).not.toContain('לא נשלח');
  });
});

describe('sent again while its hour is still ahead', () => {
  const PACKS = { audience: { mode: 'groups', groupIds: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'] } };
  const PEOPLE = { audience: { mode: 'people', athleteIds: ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'] } };
  it.each([['everyone', {}, 1], ['two packs', PACKS, 2], ['two people', PEOPLE, 2], ['with a pin', { pin: 'day' }, 1]])('%s: one set of rows, the same answer, and each gets it once', async (_n, more, count) => {
    const first = await send({ ...more, scheduleAt: at(3600) });
    const before = JSON.stringify(mem.tables);
    expect(await send({ ...more, scheduleAt: at(3600) })).toEqual(first);
    expect(JSON.stringify(mem.tables)).toBe(before);
    expect(rows()).toHaveLength(count);
    vi.setSystemTime(NOW + 3_660_000);
    await job(new Request('https://x.test/api/cron/notifications') as never);
    expect(pushes).toHaveLength(count);
  });
  it('one of the packs has it: only the other is added', async () => {
    const first = await send({ ...PACKS, scheduleAt: at(3600) });
    const [kept] = rows();
    rows().splice(1, 1);
    expect(await send({ ...PACKS, scheduleAt: at(3600) })).toEqual(first);
    expect(rows().map((r) => r.audience_id)).toEqual(PACKS.audience.groupIds);
    expect(rows()[0]).toEqual(kept);
  });
  it('another message, another hour or another audience is its own', async () => {
    await send({ scheduleAt: at(3600) });
    for (const more of [{ text: 'Other' }, { scheduleAt: at(7200) }, PACKS]) expect((await send({ scheduleAt: at(3600), ...more })).status).toBe(200);
    expect(rows()).toHaveLength(5);
  });
  it('cancelled since: it is saved again', async () => {
    await send({ scheduleAt: at(3600) });
    rows()[0].status = 'cancelled';
    expect((await send({ scheduleAt: at(3600) })).status).toBe(200);
    expect(rows().map((r) => r.status)).toEqual(['cancelled', 'scheduled']);
  });
  it('not known: refused, marked `unsure`, and nothing is added', async () => {
    const from = mem.client.from.bind(mem.client);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    mem.client.from = ((t: string) => { if (t === 'scheduled_notifications') throw new Error('timeout'); return from(t); }) as typeof mem.client.from;
    expect(await send({ scheduleAt: at(3600) })).toEqual({ status: 409, body: { ...SAVED_UNSURE } });
    quiet.mockRestore();
    expect(SAVED_UNSURE.unsure).toBe(true);
    nothingOut();
  });
});

it('the scheduled-send job sends a message whose hour came, late too: the refusal is not on its way', async () => {
  await send({ scheduleAt: at(3600) });
  vi.setSystemTime(NOW + 3599_000);
  await job(new Request('https://x.test/api/cron/notifications') as never);
  expect(pushes).toEqual([]);
  vi.setSystemTime(NOW + 3600_000 + 240_000);
  await job(new Request('https://x.test/api/cron/notifications') as never);
  await job(new Request('https://x.test/api/cron/notifications') as never);
  expect(pushes).toHaveLength(1);
  expect(rows()).toMatchObject([{ status: 'sent' }]);
});

describe('approved', () => {
  it('after its hour, "not now": the same refusal, and the list is not written at all', async () => {
    seed({ scheduleAt: at(-3600) });
    const before = { ...stored() };
    for (const now of [false, 'true', 1, null]) expect(await approve({ now })).toEqual(refused);
    expect(stored()).toEqual(before);
    nothingOut();
  });
  it('"send now": goes out once, at once, and leaves the list', async () => {
    seed({ scheduleAt: at(-3600) });
    expect(await approve({ now: true })).toMatchObject({ status: 200, body: { ok: true, result: { sent: 1, scheduled: false } } });
    expect(rows()).toMatchObject([{ schedule_type: 'now', scheduled_at: null, status: 'sent' }]);
    expect(list()).toEqual([]);
    expect((await approve({ now: true })).status).toBe(404);
    expect(pushes).toHaveLength(1);
  });
  it('before its hour: scheduled for it, with "send now" as well', async () => {
    for (const more of [{}, { now: false }, { now: true }]) {
      mem = createMemoryDb({ schema: SCHEMA });
      seed({ scheduleAt: at(3600) });
      expect(await approve(more)).toMatchObject({ status: 200, body: { result: { scheduled: true } } });
      expect(rows()).toMatchObject([{ next_run_at: at(3600), status: 'scheduled' }]);
      expect(pushes).toEqual([]);
    }
  });
  it('an app with no `now` field (46.25), which said "it goes out now" in its question: sent at once, once, as before', async () => {
    seed({ scheduleAt: at(-3600) });
    expect(await approve()).toMatchObject({ status: 200, body: { ok: true, result: { sent: 1, scheduled: false } } });
    expect(pushes).toHaveLength(1);
    expect(list()).toEqual([]);
  });
  it('not known whether an earlier try is saved: 409, marked `unsure`, in its words, and the draft waits unmarked', async () => {
    seed({ scheduleAt: at(3600) });
    const waits = JSON.stringify(list());
    const from = mem.client.from.bind(mem.client);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    mem.client.from = ((t: string) => { if (t === 'scheduled_notifications') throw new Error('timeout'); return from(t); }) as typeof mem.client.from;
    expect(await approve({ now: false })).toEqual({ status: 409, body: { ...SAVED_UNSURE } });
    expect(JSON.stringify(list())).toBe(waits);
    expect(list()[0]).not.toHaveProperty('publishing');
    nothingOut();
    mem.client.from = from;
    quiet.mockRestore();
    expect(await approve({ now: false })).toMatchObject({ status: 200, body: { result: { scheduled: true } } });
    expect(rows()).toHaveLength(1);
  });
  it('no hour: goes out on approval, as before', async () => {
    seed({ scheduleAt: null });
    expect(await approve({ now: false })).toMatchObject({ status: 200, body: { result: { sent: 1 } } });
    expect(pushes).toHaveLength(1);
  });
  it('one that may be out already: "again" does not mean "now", and "now" does not mean "again"', async () => {
    seed({ scheduleAt: at(-3600) }, { publishing: { at: '2026-12-25T11:00:00Z', unclear: true } });
    const before = { ...stored() };
    expect(await approve({ again: true, now: false })).toEqual(refused);
    expect(await approve({ now: true })).toMatchObject({ status: 409, body: { code: 'publish-unclear' } });
    expect(stored()).toEqual(before);
    nothingOut();
    expect((await approve({ again: true, now: true })).status).toBe(200);
    expect(pushes).toHaveLength(1);
  });
  it('the hour passes between the mark and the send: the same refusal, and it waits as it was', async () => {
    seed({ scheduleAt: at(61) });
    const r = await decideAfterMark();
    expect(r).toEqual(refused);
    expect(list()).toMatchObject([{ id: 'd1', body: { ...ALL, scheduleAt: at(61) } }]);
    expect(list()[0]).not.toHaveProperty('publishing');
    nothingOut();
  });
  /** The request's own headers are read after the mark and before the send. */
  async function decideAfterMark() {
    const r = req('/api/admin/content/drafts', { id: 'd1', action: 'approve', now: false });
    const get = r.headers.get.bind(r.headers);
    vi.spyOn(r.headers, 'get').mockImplementation((k: string) => { if (list()[0]?.publishing) vi.setSystemTime(NOW + 5_000); return get(k); });
    return answer(await decide(r));
  }
  it('another kind is not asked about an hour', async () => {
    seed({}, { path: '/api/admin/cheers', kind: 'cheers', body: { scheduleAt: at(-3600) } });
    expect((await approve()).body.code).not.toBe(HOUR_PASSED.code);
  });
});

it('reads the hour in one place', () => {
  expect(sendHour(null, NOW)).toBeNull();
  expect(sendHour({ scheduleAt: '2026-12-26T15:00:00+02:00' }, NOW)).toBe('2026-12-26T13:00:00.000Z');
});
