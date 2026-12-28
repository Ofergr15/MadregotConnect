import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** GET api/account/delete-request, `request.canAskAgain`: who gets it, and that asking again tells nobody new. The real route on a fixture. */
const h = vi.hoisted(() => ({ me: 'me', viewer: undefined as string | undefined, db: null as unknown as { client: unknown }, told: [] as Array<{ tag?: string }>, answer: {} as { recipients: number; sent: number; deduped?: number; failed?: true } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: h.me, email: null, viewingAsBy: h.viewer } }) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async (o: { tag?: string }) => { h.told.push(o); return h.answer; } }));

import { DELETE, GET, POST } from '@/app/api/account/delete-request/route';
import { SELF_DELETE_BLOCKED_REASON, SELF_DELETE_LOGIN_GONE_REASON, SELF_DELETE_NOT_ANONYMISED_REASON, SELF_DELETE_REASON, SELF_DELETE_UNFINISHED_REASON, SELF_DELETE_UNREAD_REASON } from '@/lib/account/stop-reason';
import { isAdminOnlyFeature } from '@/lib/features/flags';

let db: ReturnType<typeof createMemoryDb>;
let down: string[];
let logged: string[];
const AT = '2026-12-20T08:00:00Z';
const TODAY = { request: { status: 'pending', createdAt: AT, slaDays: 7 }, migrated: true };
const ASK = { ...TODAY, request: { ...TODAY.request, canAskAgain: true } };
const url = 'http://x/api/account/delete-request';
const get = async (who = 'me') => { h.me = who; const r = await GET(new Request(url)); expect(r.status).toBe(200); return r.json(); };
const post = async (who = 'me') => { h.me = who; const r = await POST(new Request(url, { method: 'POST', body: '{}' })); expect(r.status).toBe(200); return r.json(); };
const line = (athlete_id: string, status: string | null = 'new', category = 'account') => { db.tables.feedback.push({ id: `l-${db.tables.feedback.length}`, athlete_id, category, status }); };
const turn = (...on: string[]) => { db.tables.feature_enablements = on.map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true })); };
const open = (athlete_id: string, reason: string | null) => { db.tables.account_deletion_requests.push({ id: `r-${athlete_id}`, athlete_id, reason, status: 'pending', created_at: AT, handled_at: null }); };
const reads = (table: string) => db.log.filter((q) => q.table === table && q.op === 'select').length;

beforeEach(() => {
  h.told.length = 0; h.answer = { recipients: 1, sent: 1 }; h.viewer = undefined; down = []; logged = [];
  vi.spyOn(console, 'error').mockImplementation((...a) => { logged.push(a.map(String).join(' ')); });
  db = createMemoryDb({
    schema: {
      account_deletion_requests: ['id', 'athlete_id', 'reason', 'status', 'created_at', 'handled_at'],
      feedback: ['id', 'athlete_id', 'athlete_name', 'athlete_email', 'group_name', 'image_url', 'message', 'category', 'priority', 'context', 'status'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      athletes: ['id', 'name', 'email', 'group_id', 'role', 'extra_roles', 'coach_id', 'is_academy', 'status'],
      groups: ['id', 'name'], academy_enrollments: ['athlete_id', 'coach_id', 'status'], coaches: ['id', 'email'],
    },
    fail: (q) => (down.includes(q.table) ? { code: 'XX000', message: `secret of ${h.me}` } : null),
  });
  h.db = db;
  db.tables.athletes.push(...['me', 'other'].map((id) => ({ id, name: id, email: `${id}@example.invalid`, group_id: null, role: 'runner', extra_roles: [], coach_id: null, is_academy: false, status: 'active' })));
  turn('native_deletion_ask_again');
});
afterEach(() => { vi.restoreAllMocks(); });

describe('canAskAgain', () => {
  it.each([SELF_DELETE_LOGIN_GONE_REASON, SELF_DELETE_NOT_ANONYMISED_REASON, `${SELF_DELETE_LOGIN_GONE_REASON}\nmoving away`])('is sent, and nothing of the reason with it: %s', async (reason) => {
    open('me', reason);
    expect(await get()).toEqual(ASK);
  });

  it.each([SELF_DELETE_BLOCKED_REASON, SELF_DELETE_UNFINISHED_REASON, SELF_DELETE_UNREAD_REASON, `${SELF_DELETE_BLOCKED_REASON}\nmoving away`])('face data may still be there (%s): today\'s answer, and the list is not read', async (reason) => {
    open('me', reason);
    expect(await get()).toEqual(TODAY);
    expect(reads('feedback')).toBe(0);
  });

  it('only an admin may write its switch', () => {
    expect(isAdminOnlyFeature('native_deletion_ask_again')).toBe(true);
  });

  it('the switch off: today\'s answer, and the list is not read', async () => {
    turn();
    open('me', SELF_DELETE_LOGIN_GONE_REASON);
    expect(await get()).toEqual(TODAY);
    expect(reads('feedback')).toBe(0);
  });

  it.each([[null], ['please delete me'], [SELF_DELETE_REASON]])('an ordinary request (%s): today\'s answer, and nothing more is read', async (reason) => {
    open('me', reason);
    expect(await get()).toEqual(TODAY);
    expect(reads('feedback')).toBe(0);
  });

  it('no request: today\'s answer', async () => {
    expect(await get()).toEqual({ request: null, migrated: true });
  });

  it('a line of theirs is open: not sent; a closed one or one about something else does not count', async () => {
    open('me', SELF_DELETE_LOGIN_GONE_REASON);
    line('me', 'done'); line('me', 'new', 'bug');
    expect(await get()).toEqual(ASK);
    line('me', null);
    expect(await get()).toEqual(TODAY);
  });

  it.each(['feedback', 'feature_enablements'])('%s was not read: today\'s answer, and no words of the error in the log', async (table) => {
    open('me', SELF_DELETE_LOGIN_GONE_REASON);
    down = [table];
    expect(await get()).toEqual(TODAY);
    expect(logged.join('\n')).not.toMatch(/secret|example\.invalid/);
    if (table === 'feedback') expect(logged).toEqual(['[account/delete-request] their line was not read: XX000']);
  });

  it('everybody gets their own state only', async () => {
    open('other', SELF_DELETE_LOGIN_GONE_REASON);
    expect(await get('me')).toEqual({ request: null, migrated: true });
    open('me', 'please delete me');
    line('me');
    expect(await get('me')).toEqual(TODAY);
    expect(await get('other')).toEqual(ASK); // the line of somebody else does not count
  });

  it('an admin who looks at the app as them gets today\'s answer', async () => {
    open('me', SELF_DELETE_LOGIN_GONE_REASON);
    h.viewer = 'admin@example.invalid';
    expect(await get()).toEqual(TODAY);
    expect(reads('feedback')).toBe(0);
  });
});

describe('asking again', () => {
  it('writes the line, tells nobody while `deletion_left_open_notice` is off, and the offer is gone', async () => {
    open('me', SELF_DELETE_LOGIN_GONE_REASON);
    expect(await post()).toEqual({ request: TODAY.request, already: true });
    expect(db.tables.feedback.map((l) => [l.athlete_id, l.category])).toEqual([['me', 'account']]);
    expect(h.told).toEqual([]);
    db.tables.feedback.forEach((l) => { l.status ??= 'new'; });
    expect(await get()).toEqual(TODAY);
    await post();
    expect(db.tables.feedback).toHaveLength(1);
    expect(h.told).toEqual([]);
  });

  it('with that switch on, the same one alert as before', async () => {
    turn('native_deletion_ask_again', 'deletion_left_open_notice');
    open('me', SELF_DELETE_LOGIN_GONE_REASON);
    await post();
    expect(h.told.map((t) => t.tag)).toEqual(['delete-request-me']);
  });

  it('the list not read: the line is written all the same', async () => {
    open('me', SELF_DELETE_LOGIN_GONE_REASON);
    const from = (db.client as { from: (t: string) => { select: unknown } }).from;
    const spy = vi.spyOn(db.client as { from: typeof from }, 'from').mockImplementation((t) => {
      const q = from.call(db.client, t);
      if (t === 'feedback') q.select = () => { throw new Error('secret'); };
      return q;
    });
    await post();
    spy.mockRestore();
    expect(db.tables.feedback).toHaveLength(1);
  });

  it('cancelling takes the offer away with the request', async () => {
    open('me', SELF_DELETE_LOGIN_GONE_REASON);
    h.me = 'me';
    expect(await (await DELETE(new Request(url, { method: 'DELETE' }))).json()).toEqual({ request: null });
    expect(await get()).toEqual({ request: null, migrated: true });
  });
});

describe('asking again when the line was not written', () => {
  const ask = async () => { h.me = 'me'; const r = await POST(new Request(url, { method: 'POST', body: '{}' })); return [r.status, await r.json()]; };
  const SENT = [200, { request: TODAY.request, already: true }];
  const NOT_SENT = [500, { error: 'not sent', code: 'not_sent' }];
  const NOTICE = 'deletion_left_open_notice';
  const ON = 'native_deletion_ask_again';
  beforeEach(() => { open('me', SELF_DELETE_LOGIN_GONE_REASON); down = ['feedback']; });

  it('and no alert goes: an error', async () => {
    expect(await ask()).toEqual(NOT_SENT);
    expect(h.told).toEqual([]);
    down = [];
    expect(await ask()).toEqual(SENT); // once more, and it is there
    expect(db.tables.feedback).toHaveLength(1);
  });

  it('the switch off, or not read: as before', async () => {
    turn();
    expect(await ask()).toEqual(SENT);
    turn(ON); down = ['feedback', 'feature_enablements'];
    expect(await ask()).toEqual(SENT);
  });

  it.each([
    [{ recipients: 1, sent: 1 }, SENT],
    [{ recipients: 1, sent: 0 }, SENT], // in their inbox
    [{ recipients: 2, sent: 1, failed: true as const }, SENT],
    [{ recipients: 1, sent: 0, failed: true as const }, NOT_SENT],
    [{ recipients: 0, sent: 0 }, NOT_SENT],
    [{ recipients: 0, sent: 0, deduped: 1 }, NOT_SENT],
  ])('the alert came to %j', async (answer, said) => {
    turn(ON, NOTICE);
    h.answer = answer;
    expect(await ask()).toEqual(said);
    expect(h.told).toHaveLength(1);
  });

  it('stopped at the face data, with no alert to send: an error', async () => {
    turn(ON, NOTICE);
    db.tables.account_deletion_requests[0].reason = SELF_DELETE_BLOCKED_REASON;
    expect(await ask()).toEqual(NOT_SENT);
    expect(h.told).toEqual([]);
  });

  it('a first request stands without its line, as before', async () => {
    db.tables.account_deletion_requests.length = 0;
    h.answer = { recipients: 0, sent: 0, failed: true };
    const [status, body] = await ask();
    expect([status, body.code]).toEqual([200, undefined]);
  });

  it('a line that is open already is enough', async () => {
    down = [];
    line('me');
    expect(await ask()).toEqual(SENT);
    expect(db.tables.feedback).toHaveLength(1);
  });
});
