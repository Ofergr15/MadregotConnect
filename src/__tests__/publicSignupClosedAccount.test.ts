// POST /api/public/signup from a removed or disconnected member: never "you already have an
// account" when the truth reached their inbox. Everybody else is answered as before. The real
// route on an in-memory DB; synthetic people only, no mail leaves.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID as uuid } from 'node:crypto';
import { createMemoryDb } from './helpers/memory-db';

let broken: 'select' | 'insert' | null = null;
const make = () => createMemoryDb({
  schema: {
    signup_requests: ['id', 'email', 'status', 'source', 'group_id', 'full_name', 'phone', 'intake', 'channel', 'status_secret_hash', 'apple_sub', 'athlete_id', 'created_at'],
    athletes: ['id', 'email', 'name', 'status', 'approved'],
    groups: ['id', 'name', 'coach_id'],
    onboarding_events: ['id', 'step', 'app_version', 'meta', 'created_at'],
  },
  defaults: {
    signup_requests: () => ({ id: uuid(), created_at: new Date().toISOString() }),
    onboarding_events: () => ({ id: uuid(), created_at: new Date().toISOString() }),
  },
  fail: (q) => (q.table === 'onboarding_events' && q.op === broken ? { code: 'XX000', message: 'down' } : null),
});
let db = make();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => db.client.from(t) }) }));

const sent = vi.hoisted(() => [] as Array<{ template: string; to: string; replyTo?: string; html: string }>);
let mail: { ok: boolean; code?: string } | 'throws' = { ok: true };
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: (typeof sent)[number]) => { if (mail === 'throws') throw new Error('down'); sent.push(m); return mail; } }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => {} }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => {}, deviceFromUa: () => 'test' }));

const { POST } = await import('@/app/api/public/signup/route');
let ip = 0;
const send = async (who: string, more: object = {}) => {
  const r = await POST(new Request('https://x.test/', { method: 'POST', headers: { 'x-forwarded-for': `10.9.0.${++ip}` }, body: JSON.stringify({ email: `${who}@example.test`, fullName: 'Dana', onb: 'v2', ...more }) }));
  return { status: r.status, json: await r.json() };
};
const templates = () => sent.map((m) => m.template);
const NEW = { status: 200, json: { ok: true, state: 'new' } };
const MEMBER = { status: 200, json: { ok: true, state: 'member' } };

beforeEach(() => {
  vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = make(); broken = null; mail = { ok: true }; sent.length = 0;
  for (const [who, status] of [['member', 'active'], ['removed', 'removed'], ['disconnected', 'disconnected']]) {
    db.tables.athletes.push({ id: uuid(), email: `${who}@example.test`, name: 'Dana Levi', status, approved: true });
  }
  db.tables.signup_requests.push({ id: uuid(), email: 'waiting@example.test', status: 'pending' });
});

describe('as before', () => {
  it('new: a key, the approvers and "we got it"', async () => {
    expect(await send('new')).toEqual({ status: 200, json: { ok: true, state: 'new', request: { id: expect.any(String), secret: expect.any(String), createdAt: expect.any(String) } } });
    expect(templates()).toEqual(['admin_new_signup_request', 'registration_received']);
  });
  it('waiting, and a member: their own answer, no mail', async () => {
    expect(await send('waiting')).toEqual({ status: 200, json: { ok: true, state: 'pending' } });
    expect(await send('member')).toEqual(MEMBER);
    expect(sent).toEqual([]);
    expect(db.tables.onboarding_events).toEqual([]);
  });
});

describe.each(['removed', 'disconnected'])('%s', (who) => {
  it('"new" with no key, and the truth by mail with a way to write to staff', async () => {
    expect(await send(who)).toEqual(NEW);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ template: 'signup_account_closed', to: `${who}@example.test`, replyTo: expect.stringContaining('@') });
    for (const w of ['Dana, החשבון שלכם לא פעיל', 'לא נפתחה בקשה חדשה', 'משיבים למייל הזה', 'אפשר להתעלם מהמייל']) expect(sent[0].html).toContain(w);
  });

  it('opens no request: only the note that a member sent the form, as before', async () => {
    await send(who);
    expect(db.tables.signup_requests.filter((r) => r.email === `${who}@example.test`).map((r) => r.status)).toEqual(['member']);
    expect(db.tables.athletes.find((a) => a.email === `${who}@example.test`)!.status).toBe(who);
  });

  it('with Apple: the page with the way in stays, and no second mail', async () => {
    expect(await send(who, { appleIdentityToken: 'x', appleNonce: 'y' })).toEqual(MEMBER);
    expect(sent).toEqual([]);
  });

  it('two mails a day; without a mail the answer never says "we will update you"', async () => {
    expect([await send(who), await send(who), await send(who)]).toEqual([NEW, NEW, MEMBER]);
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(db.tables.onboarding_events)).not.toContain('example.test');
    for (const e of db.tables.onboarding_events) e.created_at = new Date(Date.now() - 25 * 3_600_000).toISOString();
    expect(await send(who)).toEqual(NEW);
  });

  it.each([
    ['the count cannot be read', () => { broken = 'select'; }], ['the count cannot be written', () => { broken = 'insert'; }],
    ['the mail is refused', () => { mail = { ok: false, code: 'refused' }; }], ['the mail throws', () => { mail = 'throws'; }],
    ['no server key', () => { vi.stubEnv('ENCRYPTION_KEY', ''); }],
  ])('%s: today\'s answer', async (_n, set) => {
    set();
    expect(await send(who)).toEqual(MEMBER);
  });
});

it('many at once do not pass the limit', async () => {
  await Promise.all([1, 2, 3, 4, 5].map(() => send('removed')));
  expect(sent.length).toBeLessThanOrEqual(2);
});
