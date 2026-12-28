// @vitest-environment happy-dom
// The website's "delete my account" goes to the app's request: the real route on an in-memory database, the real sender
// and the real sheet text. One open request per member, one alert, nothing deleted. FIXTURE only.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { createMemoryDb } from './helpers/memory-db';
import * as reasons from '@/lib/account/stop-reason';
import { askDelete, type AskDelete } from '@/lib/account/ask-delete';
import { DeleteAccountText } from '@/components/profile/DeleteAccountText';

const ME = '11111111-1111-4111-8111-111111111111';
const SCHEMA = {
  athletes: ['id', 'name', 'email', 'group_id'],
  groups: ['id', 'name'],
  feedback: ['id', 'athlete_id', 'athlete_name', 'athlete_email', 'group_name', 'message', 'category', 'status', 'priority', 'context', 'image_url', 'created_at'],
  account_deletion_requests: ['id', 'athlete_id', 'reason', 'status', 'created_at', 'handled_at', 'handled_by'],
};
/** The column's own default (migration 193). */
const fresh = () => createMemoryDb({ schema: SCHEMA, defaults: { account_deletion_requests: () => ({ status: 'pending' }), feedback: () => ({ status: 'new' }) } });
let db = fresh();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let athleteId: string | null = ME;
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId, email: 'me@example.test' } }) }));
/** The two switches of the deletion in the app; null = not read. */
let switches: Record<string, boolean | null> = {};
/** `deletion_left_open_notice` for the club: the real reading of the switch, over what the table answers. */
let notice: 'on' | 'off' | 'failed' | 'throws' = 'on';
vi.mock('@/lib/features/server', () => ({
  featureKnown: async (f: string) => switches[f] ?? (f in switches ? null : false),
  readClubEnablementRows: async ([feature]: string[]) => {
    if (notice === 'throws') throw new Error('down');
    return { rows: notice === 'on' && feature === 'deletion_left_open_notice' ? [{ feature, scope_type: 'club', scope_id: '*', enabled: true }] : [], failed: notice === 'failed' };
  },
}));
type Told = { kind: string; url: string; objectId?: string; dedupWindowMs?: number; copy: (l: 'he' | 'en') => { title: string; body: string } };
const told: Told[] = [];
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async (x: Told) => { told.push(x); } }));

const { POST, DELETE } = await import('@/app/api/account/delete-request/route');
/** Every call the browser made, and what the route is made to answer instead of the real one. */
let calls: string[] = [];
let reported = '';
let instead: (() => Response) | null = null;
let reportOk = true;
beforeEach(() => {
  db = fresh();
  db.tables.athletes.push({ id: ME, name: 'Fixture', email: 'me@example.test', group_id: null });
  switches = {}; notice = 'on'; athleteId = ME; told.length = 0; calls = []; instead = null; reportOk = true;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method} ${url}`);
    if (url === '/api/feedback') reported = String(init?.body);
    if (url === '/api/feedback') return Response.json({}, { status: reportOk ? 200 : 500 });
    return instead ? instead() : POST(new Request(`http://x${url}`, init));
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const ask = () => askDelete({}, athleteId);
const rows = () => db.tables.account_deletion_requests;
const show = (state: 'idle' | 'sending' | AskDelete, onSend: () => void = () => {}) =>
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><DeleteAccountText state={state} onSend={onSend} /></NextIntlClientProvider>);

describe('the button files the app\'s request', () => {
  it('one pending request, one alert of that kind, no report to the team, and nobody is deleted', async () => {
    expect(await ask()).toEqual({ state: 'sent' });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ athlete_id: ME, status: 'pending' });
    expect(told.map((x) => x.kind)).toEqual(['account_delete_request']);
    expect(calls).toEqual(['POST /api/account/delete-request']);
    expect(db.tables.athletes).toMatchObject([{ id: ME, name: 'Fixture' }]);
    expect((await ask()).state).toBe('already'); // pressed again
    expect(rows()).toHaveLength(1);
    expect(told).toHaveLength(1);
  });

  it('an open request: said, no second one and no second alert', async () => {
    rows().push({ id: 'r1', athlete_id: ME, status: 'pending', created_at: '2026-12-20T10:00:00Z' });
    expect(await ask()).toEqual({ state: 'already', since: '2026-12-20T10:00:00Z' });
    expect(rows()).toHaveLength(1);
    expect(told).toEqual([]);
    expect(calls).toEqual(['POST /api/account/delete-request']);
  });

  it('a request that was cancelled or handled does not count as open', async () => {
    rows().push({ id: 'r1', athlete_id: ME, status: 'cancelled', created_at: '2026-12-20T10:00:00Z' });
    expect(await ask()).toEqual({ state: 'sent' });
  });

  it('an account with no member row asks as before', async () => {
    athleteId = null;
    expect(await ask()).toEqual({ state: 'reported' });
    expect(calls).toEqual(['POST /api/account/delete-request', 'POST /api/feedback']);
    expect(JSON.parse(reported).message).toBe('בקשה למחיקת חשבון'); // who it is: the row's own fields
    expect(told).toEqual([]);
    reportOk = false;
    expect(await ask()).toEqual({ state: 'error' });
  });

  it('a server without the table asks as before', async () => {
    instead = () => Response.json({ error: 'x', code: 'not_ready' }, { status: 503 });
    expect(await ask()).toEqual({ state: 'reported' });
  });

  it.each([
    ['500', () => Response.json({ error: 'Failed' }, { status: 500 })],
    ['closed for maintenance', () => Response.json({ error: 'maintenance', code: 'maintenance' }, { status: 503 })],
    ['viewing as somebody', () => Response.json({ error: 'view_as_read_only' }, { status: 403 })],
    ['not JSON', () => new Response('<html>', { status: 200 })],
    ['no network', () => { throw new TypeError('offline'); }],
  ] as Array<[string, () => Response]>)('%s: it failed, and it is not sent another way', async (_name, answer) => {
    instead = answer;
    expect(await ask()).toEqual({ state: 'error' });
    expect(calls).toEqual(['POST /api/account/delete-request']);
  });
});

describe('the line in the list staff work from', () => {
  const list = () => db.tables.feedback;
  /** The app's own call: the same route, with a reason. */
  const fromApp = () => POST(new Request('http://x/api/account/delete-request', { method: 'POST', body: JSON.stringify({ reason: 'fixture' }) }));
  const LINE = {
    athlete_id: ME, athlete_name: 'Fixture', athlete_email: 'me@example.test', category: 'account', priority: 'high',
    message: 'בקשה למחיקת חשבון', context: { kind: 'delete-account', athleteId: ME },
  };

  it('from the website: one line, one alert, and no report call', async () => {
    await ask();
    expect(list()).toHaveLength(1);
    expect(list()[0]).toMatchObject(LINE);
    expect(told).toHaveLength(1);
    expect(calls).toEqual(['POST /api/account/delete-request']);
  });

  it('from the app: the same line', async () => {
    expect((await fromApp()).status).toBe(200);
    expect(list()).toHaveLength(1);
    expect(list()[0]).toMatchObject(LINE);
    expect(told).toHaveLength(1);
  });

  it('already open: no second line, from either', async () => {
    await ask(); await ask(); await fromApp();
    expect(rows()).toHaveLength(1);
    expect(list()).toHaveLength(1);
    expect(told).toHaveLength(1);
  });

  it.each([
    ['a last step', reasons.SELF_DELETE_UNFINISHED_REASON], ['faces not read', reasons.SELF_DELETE_UNREAD_REASON],
    ['the login is gone', reasons.SELF_DELETE_LOGIN_GONE_REASON], ['not anonymised', reasons.SELF_DELETE_NOT_ANONYMISED_REASON],
    ['with their words', `${reasons.SELF_DELETE_LOGIN_GONE_REASON}\nfixture`],
  ])('the open one was left by a deletion that stopped (%s): the staff hear of it, and there is one line', async (_what, reason) => {
    rows().push({ id: 'r1', athlete_id: ME, status: 'pending', reason, created_at: '2026-12-20T10:00:00Z' });
    expect(await ask()).toEqual({ state: 'already', since: '2026-12-20T10:00:00Z' });
    await fromApp();
    expect(rows()).toMatchObject([{ id: 'r1', status: 'pending', reason }]);
    expect(list()).toHaveLength(1);
    expect(list()[0]).toMatchObject(LINE);
    // The sender keeps it to one in seven days by this key.
    expect(told.map((x) => [x.kind, x.objectId, x.dedupWindowMs])).toEqual(Array(2).fill(['account_delete_request', `asked-again:${ME}`, 7 * 86_400_000]));
    expect(told[0].copy('en')).toEqual({ title: 'Account deletion request', body: 'Fixture asked to delete their account — handle within 7 days.' });
  });
  const stoppedAtFaces = (words = '') => rows().push({ id: 'r1', athlete_id: ME, status: 'pending', reason: `${reasons.SELF_DELETE_BLOCKED_REASON}${words}`, created_at: '2026-12-20T10:00:00Z' });
  it.each(['', '\nfixture'])('stopped at the faces (words %j): the notice of that stop, by the same key, and one line', async (words) => {
    switches = { native_account_delete: true, self_delete_everything: true };
    stoppedAtFaces(words);
    expect((await ask()).state).toBe('already');
    await fromApp();
    expect(list()).toMatchObject([LINE]);
    // The key of the deletion's own notice: whoever has that one already is not told twice in seven days.
    expect(told.map((x) => [x.kind, x.url, x.objectId, x.dedupWindowMs])).toEqual(Array(2).fill(['account_delete_request', `/dashboard/settings?athlete=${ME}`, `faces:${ME}`, 7 * 86_400_000]));
    expect(told[0].copy('en').body).toBe('A request to delete an account came in, and the deletion stopped: the face data was not erased. Another try by the member finishes it. Do not finish it from the management screens or with SQL: the face data would stay. If it stops again, it needs the technical team.');
    expect(told[0].copy('he').body).toContain('לא למחוק ממסכי הניהול או ב-SQL');
  });
  it.each([
    ['the full deletion is off', { native_account_delete: true, self_delete_everything: false }],
    ['the full deletion was not read', { native_account_delete: true, self_delete_everything: null }],
    ['the app has no deletion', { native_account_delete: false, self_delete_everything: true }],
  ])('stopped at the faces and %s: another try would not finish it, so there is the line and no alert', async (_what, on) => {
    switches = on;
    stoppedAtFaces();
    expect((await ask()).state).toBe('already');
    expect(list()).toMatchObject([LINE]);
    expect(told).toEqual([]);
  });
  it.each((['off', 'failed', 'throws'] as const).flatMap((n) => [
    [n, 'the login is gone', reasons.SELF_DELETE_LOGIN_GONE_REASON], [n, 'stopped at the faces', reasons.SELF_DELETE_BLOCKED_REASON],
  ] as const))('asking again with the notice switch %s (%s): the line and no alert; a first request has its alert', async (n, _what, reason) => {
    switches = { native_account_delete: true, self_delete_everything: true };
    notice = n;
    rows().push({ id: 'r1', athlete_id: ME, status: 'pending', reason, created_at: '2026-12-20T10:00:00Z' });
    expect(await ask()).toEqual({ state: 'already', since: '2026-12-20T10:00:00Z' });
    expect(list()).toMatchObject([LINE]);
    expect(told).toEqual([]);
    await cancel();
    expect(await ask()).toEqual({ state: 'sent' });
    expect(told.map((x) => [x.kind, x.objectId])).toEqual([['account_delete_request', undefined]]);
  });
  it('stopped at the faces and the login is gone: the notice that offers no other try', async () => {
    db.tables.athletes[0].email = `deleted+${ME}@invalid`;
    stoppedAtFaces();
    await ask();
    expect(list()).toHaveLength(1);
    expect(told.map((x) => x.objectId)).toEqual([`faces-after-login:${ME}`]);
    expect(told[0].copy('en').body).not.toContain('Another try');
  });
  it.each([null, 'fixture', 'self-service: my own words'])('an ordinary open request (%s): no line and no alert', async (reason) => {
    rows().push({ id: 'r1', athlete_id: ME, status: 'pending', reason, created_at: '2026-12-20T10:00:00Z' });
    expect((await ask()).state).toBe('already');
    expect(list()).toEqual([]);
    expect(told).toEqual([]);
  });

  const cancel = () => DELETE(new Request('http://x/api/account/delete-request', { method: 'DELETE' }));
  const statuses = () => list().map((l) => l.status);

  it('asked, cancelled, asked again: the first line is closed, the second is open', async () => {
    await ask();
    expect(await (await cancel()).json()).toEqual({ request: null });
    expect(rows().map((r) => r.status)).toEqual(['cancelled']);
    expect(statuses()).toEqual(['denied']);
    expect(await ask()).toEqual({ state: 'sent' });
    expect(statuses()).toEqual(['denied', 'new']);
  });

  it('a cancel closes only this member\'s open deletion lines, and only when something was cancelled', async () => {
    list().push(
      { id: 'bug', athlete_id: ME, category: 'bug_report', status: 'new' }, { id: 'done', athlete_id: ME, category: 'account', status: 'done' },
      { id: 'other', athlete_id: 'somebody', category: 'account', status: 'new' }, { id: 'old', athlete_id: ME, category: 'account', status: 'new' },
    );
    expect((await cancel()).status).toBe(200); // nothing was open
    expect(statuses()).toEqual(['new', 'done', 'new', 'new']);
    rows().push({ id: 'r1', athlete_id: ME, status: 'pending', created_at: '2026-12-20T10:00:00Z' });
    await cancel();
    expect(statuses()).toEqual(['new', 'done', 'new', 'denied']);
  });

  it('the line can\'t be closed: the request is cancelled all the same', async () => {
    await ask();
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => { if (t === 'feedback') throw new Error('down'); return from(t); }) as typeof db.client.from;
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await cancel()).status).toBe(200);
    expect(rows().map((r) => r.status)).toEqual(['cancelled']);
    expect(said).toHaveBeenCalled();
    said.mockRestore();
  });

  it.each(['answers an error', 'throws'])('the list %s: the request stands and the alert goes', async (how) => {
    const from = db.client.from.bind(db.client);
    const refuse = { insert: async () => { if (how === 'throws') throw new Error('down'); return { error: { code: 'XX000', message: 'down' } }; } };
    db.client.from = ((t: string) => (t === 'feedback' ? refuse : from(t))) as typeof db.client.from;
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await ask()).toEqual({ state: 'sent' });
    expect(rows()).toHaveLength(1);
    expect(list()).toEqual([]);
    expect(told).toHaveLength(1);
    expect(said).toHaveBeenCalled();
    said.mockRestore();
  });
});

describe('what the sheet says', () => {
  const p = he.profile;
  it('before: the button sends once per press, and waits while it is sent', () => {
    const onSend = vi.fn();
    show('idle', onSend);
    fireEvent.click(screen.getByRole('button', { name: p.deleteSend }));
    expect(onSend).toHaveBeenCalledTimes(1);
    cleanup();
    show('sending', onSend);
    fireEvent.click(screen.getByRole('button', { name: p.deleteSend }));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ state: 'sent' }, p.deleteSent],
    [{ state: 'reported' }, p.deleteReported],
    [{ state: 'already', since: null }, p.deleteAlready],
  ] as Array<[AskDelete, string]>)('%o: its words, and no button', (state, words) => {
    show(state);
    expect(screen.getByRole('status').textContent).toBe(words);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('an open request is said with its day', () => {
    show({ state: 'already', since: '2026-12-20T10:00:00Z' });
    expect(screen.getByRole('status').textContent).toContain('20 בדצמבר');
  });

  it('a failed send says so, and can be sent again', () => {
    show({ state: 'error' });
    expect(screen.getByRole('alert').textContent).toBe(p.deleteFailed);
    expect(screen.getByRole('button', { name: p.deleteSend })).toBeTruthy();
  });
});
