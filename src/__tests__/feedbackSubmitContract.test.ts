// Route-level contract for POST /api/feedback as the native bug report (round 17) calls it — the real handler
// against an in-memory DB. FIXTURE only; the staff notification is stubbed and counted, nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { expectIosContract } from './helpers/ios-contract';
import {
  FEEDBACK_MESSAGE_MAX, FEEDBACK_PER_HOUR, categoryFor, checkImage, findDuplicate, mergeContext, rateLimit,
} from '@/lib/feedback/submit-guard';

const COLUMNS = ['id', 'athlete_id', 'athlete_name', 'athlete_email', 'group_name', 'message', 'category', 'priority', 'image_url', 'context', 'ticket_no', 'created_at'];
let ticket = 0;
const makeDb = (columns: string[]) => createMemoryDb({
  schema: { feedback: columns },
  defaults: { feedback: () => ({ id: `f${++ticket}`, ticket_no: columns.includes('ticket_no') ? ticket : undefined, created_at: new Date().toISOString() }) },
});
let db = makeDb(COLUMNS);
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const ME = '11111111-1111-4111-8111-111111111111';
let caller: { athleteId: string | null; email: string; isStaff: boolean } | null = { athleteId: ME, email: 'me@example.test', isStaff: false };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => (caller
    ? { denied: null, caller }
    : { denied: new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }), caller: null }),
}));
const notified: unknown[] = [];
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async (x: unknown) => { notified.push(x); } }));

const post = async (body: unknown) => {
  const { POST } = await import('@/app/api/feedback/route');
  const res = await POST(new Request('http://x/api/feedback', { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer t' } }));
  return { status: res.status, body: await res.json(), headers: res.headers };
};
const rows = () => db.tables.feedback;
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
const native = (extra: Record<string, unknown> = {}) => ({
  message: 'הכפתור לא מגיב', type: 'bug', screen: 'week', client_id: 'c0ffee00-1111-4222-8333-444455556666',
  context: { appVersion: '2.41.300', build: '2.41.300 (512)', device: 'iPhone15,2', os: 'iOS 18.1', platform: 'ios-native' },
  ...extra,
});

beforeEach(() => {
  db = makeDb(COLUMNS);
  ticket = 0;
  notified.length = 0;
  caller = { athleteId: ME, email: 'me@example.test', isStaff: false };
});

describe('POST /api/feedback — native bug report contract', () => {
  it('401 without a member session, nothing stored', async () => {
    caller = null;
    expect((await post(native())).status).toBe(401);
    expect(rows()).toHaveLength(0);
  });

  it('files the report: type → category, screen + client id into context, the iOS contract holds', async () => {
    const r = await post(native({ image: JPEG }));
    expect(r.status).toBe(200);
    expectIosContract('feedback.submit', r.body);
    expect(r.body).toEqual({ success: true, ticket_no: 1 });
    expect(rows()).toHaveLength(1);
    const row = rows()[0];
    expect(row).toMatchObject({ athlete_id: ME, category: 'bug_report', message: 'הכפתור לא מגיב', image_url: JPEG });
    expect(row.context).toMatchObject({ page: 'week', reportType: 'bug', clientId: native().client_id, appVersion: '2.41.300', platform: 'ios-native' });
    expect(notified).toHaveLength(1);
  });

  it('improvement and idea both file as feature_request (the panel\'s ideas drawer)', async () => {
    await post(native({ type: 'improvement', client_id: 'aaaaaaaa-1' }));
    await post(native({ type: 'idea', client_id: 'bbbbbbbb-2' }));
    expect(rows().map((r) => r.category)).toEqual(['feature_request', 'feature_request']);
    expect(rows().map((r) => r.context.reportType)).toEqual(['improvement', 'idea']);
  });

  it('a replayed client_id answers the first report and files nothing new, nor notifies again', async () => {
    const first = await post(native());
    const again = await post(native());
    expect(again.status).toBe(200);
    expectIosContract('feedback.submit', again.body);
    expect(again.body).toEqual({ success: true, ticket_no: first.body.ticket_no, duplicate: true });
    expect(rows()).toHaveLength(1);
    expect(notified).toHaveLength(1);
  });

  it('another athlete reusing the same client_id is a separate report', async () => {
    await post(native());
    caller = { athleteId: '22222222-2222-4222-8222-222222222222', email: 'b@example.test', isStaff: false };
    const r = await post(native());
    expect(r.body.duplicate).toBeUndefined();
    expect(rows()).toHaveLength(2);
  });

  it('400 on empty text, text over the limit, an unknown type or a malformed client_id', async () => {
    expect((await post(native({ message: '   ' }))).status).toBe(400);
    expect((await post(native({ message: 'א'.repeat(FEEDBACK_MESSAGE_MAX + 1) }))).body).toMatchObject({ error: 'message-too-long', max: FEEDBACK_MESSAGE_MAX });
    expect((await post(native({ type: 'rant' }))).status).toBe(400);
    expect((await post(native({ client_id: 'x' }))).status).toBe(400);
    expect(rows()).toHaveLength(0);
  });

  it('413 for an image over the ceiling, 415 for a non-raster data URL (SVG is markup)', async () => {
    expect((await post(native({ image: 'data:image/jpeg;base64,' + 'A'.repeat(2_000_000) }))).status).toBe(413);
    expect((await post(native({ image: 'data:image/svg+xml;base64,PHN2Zz4=' }))).status).toBe(415);
    expect((await post(native({ image: 'https://example.test/x.png' }))).status).toBe(415);
    expect(rows()).toHaveLength(0);
  });

  it(`429 with retry-after once an athlete filed ${FEEDBACK_PER_HOUR} in the last hour; a retry of a saved one still answers 200`, async () => {
    for (let i = 0; i < FEEDBACK_PER_HOUR; i++) expect((await post(native({ client_id: `burst-0000-${i}` }))).status).toBe(200);
    const limited = await post(native({ client_id: 'burst-0000-new' }));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await post(native({ client_id: 'burst-0000-3' }))).body.duplicate).toBe(true);
    expect(rows()).toHaveLength(FEEDBACK_PER_HOUR);
  });

  it('the PWA body is unchanged: category as sent, context byte for byte, no client id needed', async () => {
    const ctx = { page: '/dashboard/week', pageLabel: 'השבוע', appVersion: '2.41.1', device: 'iPhone · iOS 18 · Safari', standalone: true, viewport: '390×844', locale: 'he', at: '2026-11-30T10:00:00Z' };
    const r = await post({ message: 'broken', category: 'general', context: ctx });
    expect(r.status).toBe(200);
    expect(rows()[0].category).toBe('general');
    expect(rows()[0].context).toEqual(ctx);
  });

  it('migration 093 unapplied (no context column): still files, without dedupe', async () => {
    db = makeDb(COLUMNS.filter((c) => c !== 'context'));
    expect((await post(native())).status).toBe(200);
    expect((await post(native())).status).toBe(200);
    expect(rows()).toHaveLength(2);
  });
});

describe('submit-guard (pure)', () => {
  it('categoryFor: an explicit category wins; else the type; else general', () => {
    expect(categoryFor('account', 'bug')).toBe('account');
    expect(categoryFor(null, 'idea')).toBe('feature_request');
    expect(categoryFor(undefined, undefined)).toBe('general');
  });
  it('checkImage', () => {
    expect(checkImage(null)).toBe('ok');
    expect(checkImage('data:image/png;base64,AA==')).toBe('ok');
    expect(checkImage('data:text/html;base64,AA==')).toBe('unsupported-type');
  });
  it('mergeContext never overwrites what the client said and leaves non-objects alone', () => {
    expect(mergeContext({ page: '/x' }, { screen: 'week' })).toEqual({ page: '/x' });
    expect(mergeContext(undefined, { clientId: 'abcdefgh' })).toEqual({ clientId: 'abcdefgh' });
    expect(mergeContext('raw', { type: 'bug' })).toBe('raw');
    const same = { a: 1 };
    expect(mergeContext(same, {})).toBe(same);
  });
  it('findDuplicate / rateLimit', () => {
    const now = Date.parse('2026-11-30T12:00:00Z');
    const recent = Array.from({ length: FEEDBACK_PER_HOUR }, (_, i) => ({ id: `r${i}`, created_at: new Date(now - (i + 1) * 60_000).toISOString(), context: { clientId: `cid-${i}` } }));
    expect(findDuplicate(recent, 'cid-4')?.id).toBe('r4');
    expect(findDuplicate(recent, null)).toBeNull();
    expect(rateLimit(recent, now)).toEqual({ limited: true, retryAfterSec: 50 * 60 });
    expect(rateLimit(recent.slice(1), now).limited).toBe(false);
  });
});
