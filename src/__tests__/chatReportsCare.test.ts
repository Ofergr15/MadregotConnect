// Content reports: who is told what, who closes them, and a report that comes again. The real routes on an in-memory DB; Stream is a fake,
// nothing here can reach the real one. FIXTURE people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

const ME = uid(); const COACH = uid(); const ADMIN = uid(); const ADMIN2 = uid(); const OTHER = uid(); const MSG = uid(); const SHARE = uid(); const THEIRS = uid(); const POST_ID = uid();
let caller: Record<string, unknown>;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }), requireStaffCaller: async () => ({ denied: null, caller }) }));
let routed: string[]; // who is on the list of this alert
let heard: string[][];
const notifyStaff = vi.fn(async (o: { narrow?: (ids: string[]) => Promise<string[]>; extraRecipientIds?: string[]; url?: string; copy?: (l: string) => { title: string; body: string } }) => {
  const all = [...new Set([...routed, ...(o.extraRecipientIds ?? [])])];
  heard.push(o.narrow && all.length ? await o.narrow(all) : all);
  return { recipients: heard.at(-1)!.length, sent: 0 };
});
let later: Array<() => unknown> | null; // null = outside a request
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => unknown) => { if (!later) throw new Error('outside a request'); later.push(f); } }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: (o: never) => notifyStaff(o) }));
vi.mock('@/lib/email', () => ({ TECH_EMAIL: 'tech@example.test', notifyTechProblemReport: (m: never) => mail(m) }));
const mail = vi.fn(async (_m: { message: string }) => ({ ok: true }));
let messages: Record<string, object>;
vi.mock('@/lib/stream/server', async (orig) => ({ ...(await orig<object>()), getStreamServerClient: () => ({ getMessage: async (id: string) => { if (!messages[id]) throw new Error('no answer'); return { message: { id, ...messages[id] } }; } }) }));
let broken: string | null;
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const one = await import('@/app/api/moderation/report/route');
const list = await import('@/app/api/moderation/reports/route');

const member = (athleteId = ME) => { caller = { athleteId, isStaff: false, isSuperUser: false, role: 'runner' }; };
const staff = (athleteId: string | null, role = 'coach') => { caller = { athleteId, isStaff: true, isSuperUser: false, role, roles: [role] }; };
const send = (targetType: string, targetId: string, more: object = {}) => one.POST(new Request('http://x/r', { method: 'POST', body: JSON.stringify({ targetType, targetId, reason: 'offensive', ...more }) }));
const reads = async () => ((await (await list.GET(new Request('http://x/r'))).json()) as { reports: Array<Record<string, unknown>> }).reports;
const act = (reportId: unknown, action: string) => list.POST(new Request('http://x/r', { method: 'POST', body: JSON.stringify({ reportId, action }) }));
const patch = (id: unknown, status: string) => one.PATCH(new Request('http://x/r', { method: 'PATCH', body: JSON.stringify({ id, status }) }));
const rows = () => db.tables.content_reports;
const file = (over: object) => { const r = { id: uid(), reporter_athlete_id: ME, target_type: 'photo', target_id: 'p', author_athlete_id: null, author_verified: null, reason: 'spam', note: null, status: 'open', created_at: '2026-12-20T10:00:00Z', ...over }; rows().push(r); return r; };

beforeEach(() => {
  broken = null; notifyStaff.mockClear(); mail.mockClear(); member(); routed = [COACH, ADMIN]; heard = []; later = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    schema: {
      content_reports: ['id', 'reporter_athlete_id', 'target_type', 'target_id', 'author_athlete_id', 'author_verified', 'reason', 'note', 'status', 'created_at', 'handled_at', 'handled_by'],
      moderation_actions: ['id', 'report_id', 'target_type', 'target_id', 'action', 'outcome', 'actor_athlete_id', 'note', 'reports_closed', 'created_at'],
      run_meetup_messages: ['id', 'athlete_id', 'body'], workout_shares: ['id', 'from_athlete', 'to_athlete', 'message'], app_settings: ['key', 'value', 'updated_at'],
      athletes: ['id', 'name', 'email', 'role', 'extra_roles', 'status', 'approved', 'is_super_user', 'coach_id', 'academy_coach_id'], academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'], feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
      feed_items: ['id', 'author_athlete_id', 'deleted_at'], feed_comments: ['id', 'athlete_id', 'deleted_at'],
    },
    unique: { content_reports: [['reporter_athlete_id', 'target_type', 'target_id']] },
    fail: (q) => (q.table === broken ? { message: 'down' } : null),
  });
  for (const feature of ['chat_reports_in_list', 'native_chat_reports_list']) db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled: true });
  db.tables.run_meetup_messages.push({ id: MSG, athlete_id: COACH, body: 'the words' });
  db.tables.workout_shares.push({ id: SHARE, from_athlete: COACH, to_athlete: ME, message: 'the words' }, { id: THEIRS, from_athlete: COACH, to_athlete: OTHER, message: 'the words' });
  db.tables.feed_items.push({ id: POST_ID, author_athlete_id: OTHER, deleted_at: null });
  for (const [id, role] of [[COACH, 'coach'], [ADMIN, 'admin']]) db.tables.athletes.push({ id, name: 'Fixture', email: `${id}@example.test`, role, extra_roles: [], status: 'active', approved: true });
  messages = { 'thread-1': { cid: 'messaging:academy-t1', user: { id: COACH } }, 'pack-1': { cid: 'messaging:academy-pack-p1', user: { id: OTHER } } };
});

describe('an academy message', () => {
  it('the author comes from the message, checked: the push skips them, an admin still sees who filed it', async () => {
    expect((await send('academy_message', 'thread-1', { authorId: OTHER })).status).toBe(201);
    expect(rows()[0]).toMatchObject({ author_athlete_id: COACH, author_verified: true });
    expect(heard).toEqual([[ADMIN]]);
    staff(ADMIN, 'admin');
    expect((await reads())[0].reporter_athlete_id).toBe(ME);
  });
  it.each(['not-there', 'pack-1'])('%s: no author is kept, not the one the phone named either, and the report is', async (id) => {
    expect((await send('academy_message', id, { authorId: OTHER })).status).toBe(201);
    expect(rows()[0].author_athlete_id).toBeNull();
    staff(ADMIN, 'admin');
    expect((await reads())[0].reporter_athlete_id).toBeNull();
    staff(COACH); // it may be about them
    expect(await reads()).toEqual([]);
  });
  it.each(['academy_message', 'workout_share'])('%s: not in the list of the person it is about, in every other', async (target_type) => {
    file({ target_type, target_id: 'x', author_athlete_id: COACH, author_verified: true });
    staff(COACH);
    expect(await reads()).toEqual([]);
    staff(OTHER);
    expect(await reads()).toHaveLength(1);
  });
});

describe('a shared workout', () => {
  it('that somebody else got: refused, whatever the phone says was there', async () => {
    expect((await send('workout_share', THEIRS, { authorId: COACH, excerpt: 'my words' })).status).toBe(503);
    expect([rows().length, db.tables.app_settings.length]).toEqual([0, 0]);
  });
  it('its words are erased by an admin only', async () => {
    const r = file({ target_type: 'workout_share', target_id: SHARE, author_athlete_id: OTHER });
    staff(uid());
    expect((await reads())[0].hideable).toBe(false);
    expect((await act(r.id, 'hide')).status).toBe(403);
    expect(db.tables.workout_shares[0].message).toBe('the words');
    expect(r.status).toBe('open');
    staff(ADMIN, 'admin');
    expect((await act(r.id, 'hide')).status).toBe(200);
    expect(db.tables.workout_shares[0].message).not.toBe('the words');
  });
});

it('the words of a phone are never beside a checked author', async () => {
  const from = db.client.from.bind(db.client); // the first read of the message fails, the next would not
  let n = 0;
  vi.spyOn(db.client, 'from').mockImplementation(((t: string) => { if (t === 'run_meetup_messages') { n += 1; broken = n === 1 ? t : null; } return from(t); }) as never);
  const res = await send('meetup_message', MSG, { authorId: OTHER, excerpt: 'my words' });
  expect(rows()[0]).toMatchObject({ author_athlete_id: OTHER, author_verified: false });
  expect(res.status).toBe(201);
});

describe('closing', () => {
  it('not by the person it is about, on either route; by anybody else, yes', async () => {
    const r = file({ target_type: 'meetup_message', target_id: MSG, author_athlete_id: COACH });
    staff(COACH);
    expect((await act(r.id, 'dismiss')).status).toBe(403);
    expect((await patch(r.id, 'dismissed')).status).toBe(403);
    expect(r.status).toBe('open');
    staff(OTHER);
    expect((await act(r.id, 'resolve')).status).toBe(200);
  });
  it('an admin closes one about themselves only while there is no other', async () => {
    const r = file({ target_type: 'meetup_message', target_id: MSG, author_athlete_id: ADMIN, author_verified: true });
    db.tables.athletes.push({ id: ADMIN2, role: 'admin', extra_roles: [], status: 'active', approved: true });
    staff(ADMIN, 'admin');
    expect((await act(r.id, 'dismiss')).status).toBe(403);
    db.tables.athletes.find((a) => a.id === ADMIN2)!.status = 'removed';
    expect((await act(r.id, 'dismiss')).status).toBe(200);
  });
  it('an admin only a phone named: held back while there is one who is not named there; phones that name them all hold back nobody', async () => {
    const third = { id: uid(), role: 'runner', extra_roles: [], status: 'active', approved: true, is_super_user: true };
    db.tables.athletes.push({ id: ADMIN2, role: 'admin', extra_roles: [], status: 'active', approved: true }, third);
    const r = file({ target_type: 'photo', target_id: 'p1', author_athlete_id: ADMIN, author_verified: false });
    file({ reporter_athlete_id: OTHER, target_type: 'photo', target_id: 'p1', author_athlete_id: ADMIN2, author_verified: false });
    file({ target_type: 'photo', target_id: 'p2', author_athlete_id: COACH, author_verified: false });
    staff(ADMIN, 'admin');
    expect((await act(r.id, 'dismiss')).status).toBe(403);
    third.status = 'removed';
    expect((await act(r.id, 'dismiss')).status).toBe(200);
    staff(COACH);
    expect((await act(rows()[2].id, 'dismiss')).status).toBe(403);
  });
  it('one that is closed stays as it was decided', async () => {
    const r = file({ status: 'actioned', handled_by: ADMIN });
    staff(OTHER);
    expect((await patch(r.id, 'dismissed')).status).toBe(409);
    expect(r).toMatchObject({ status: 'actioned', handled_by: ADMIN });
  });
  it('a late dismiss brings nothing back; one that closes something does', async () => {
    const r = file({ target_type: 'feed_item', target_id: POST_ID, author_athlete_id: OTHER, status: 'actioned' });
    db.tables.feed_items[0].deleted_at = '2026-12-20T11:00:00Z';
    db.tables.moderation_actions.push({ id: uid(), target_type: 'feed_item', target_id: POST_ID, action: 'hide', outcome: 'auto_hidden', created_at: '2026-12-20T11:00:00Z' });
    staff(ADMIN, 'admin');
    expect(await (await act(r.id, 'dismiss')).json()).toMatchObject({ reportsClosed: 0, outcome: 'dismissed' });
    expect(db.tables.feed_items[0].deleted_at).toBeTruthy();
    Object.assign(rows()[0], { status: 'open' });
    expect(await (await act(r.id, 'dismiss')).json()).toMatchObject({ reportsClosed: 1, outcome: 'restored' });
  });
});

describe('the same person reports it again', () => {
  it('after it was closed: open again with what they say now, and staff are told once', async () => {
    const { id } = await (await send('meetup_message', MSG)).json();
    Object.assign(rows()[0], { status: 'dismissed', handled_by: ADMIN, created_at: '2026-12-01T10:00:00Z' });
    notifyStaff.mockClear();
    const answers = await Promise.all([1, 2, 3].map(() => send('meetup_message', MSG, { note: 'again' })));
    expect(answers.map((a) => a.status)).toEqual([201, 201, 201]);
    expect(rows()).toEqual([expect.objectContaining({ id, status: 'open', note: 'again', handled_by: null })]);
    expect(rows()[0].created_at).not.toBe('2026-12-01T10:00:00Z');
    expect(notifyStaff).toHaveBeenCalledTimes(1);
  });
  it('and the message is gone by now: the words from the first time go too', async () => {
    await send('meetup_message', MSG);
    expect(db.tables.app_settings).toHaveLength(1);
    rows()[0].status = 'dismissed';
    db.tables.run_meetup_messages.length = 0;
    await send('meetup_message', MSG);
    expect(rows()[0].status).toBe('open');
    expect(db.tables.app_settings).toHaveLength(0);
  });
});

describe('who is told', () => {
  it('the only one on the list wrote it: the other staff instead, and not them', async () => {
    routed = [COACH];
    await send('academy_message', 'thread-1');
    expect(heard).toEqual([[], [ADMIN]]);
    expect(mail).not.toHaveBeenCalled();
  });
  it('and there is no other staff: nobody gets a link to a list without it, the technical mailbox does', async () => {
    routed = [COACH];
    db.tables.athletes.find((a) => a.id === ADMIN)!.status = 'removed';
    await send('academy_message', 'thread-1');
    expect(heard).toEqual([[]]);
    expect(mail).toHaveBeenCalledTimes(1);
  });
  it('a list that is empty on purpose stays empty', async () => {
    routed = [];
    await send('academy_message', 'thread-1');
    expect(heard).toEqual([[]]);
    expect(mail).not.toHaveBeenCalled();
  });
  it('a post or a photo the same, also when only the phone says whose it is', async () => {
    routed = [OTHER];
    await send('feed_item', POST_ID);
    await send('photo', 'p1', { authorId: OTHER });
    expect(heard).toEqual([[], [COACH, ADMIN], [], [COACH, ADMIN]]);
    routed = [OTHER, ADMIN]; heard = [];
    await send('photo', 'p2', { authorId: OTHER });
    await send('photo', 'p3');
    expect(heard).toEqual([[ADMIN], [OTHER, ADMIN]]);
  });
  it('the super user is the reported one and there is nobody else: a mail, also after the mails have ended', async () => {
    db.tables.feature_enablements.push({ feature: 'chat_reports_mail_ends', scope_type: 'club', scope_id: '*', enabled: true });
    db.tables.athletes.length = 0;
    db.tables.athletes.push({ id: OTHER, role: 'runner', email: 'super@example.test', extra_roles: [], status: 'active', approved: true, is_super_user: true });
    routed = [OTHER];
    await send('feed_item', POST_ID);
    expect(heard).toEqual([[]]);
    expect(mail).toHaveBeenCalledTimes(1);
  });
  it('Stream did not say who wrote it: no kind in the text, and only admins who do not coach whoever reported', async () => {
    db.tables.athletes.push({ id: ADMIN2, role: 'admin', extra_roles: [], status: 'active', approved: true });
    db.tables.academy_trainee_coaches.push({ athlete_id: ME, coach_id: ADMIN2 });
    routed = [COACH, ADMIN, ADMIN2];
    await send('academy_message', 'not-there', { note: 'the note' });
    expect(heard).toEqual([[ADMIN]]);
    const { copy } = notifyStaff.mock.calls[0][0];
    expect(copy!('en').body).toBe('Something was reported (offensive). Review within 24 hours.');
    expect(copy!('en').body + copy!('he').body).not.toMatch(/academy|message|אקדמיה|the note/i);
  });
  it('and nobody like that: the technical mailbox, without the note', async () => {
    db.tables.academy_trainee_coaches.push({ athlete_id: ME, coach_id: ADMIN });
    await send('academy_message', 'not-there', { note: 'the note' });
    expect(heard).toEqual([[]]);
    expect(mail.mock.calls.map(([m]) => /the note/.test(m.message))).toEqual([false]);
  });
  it('the mail waits until the answer is out, and the hiding does not wait for it', async () => {
    later = [];
    expect((await send('meetup_message', MSG)).status).toBe(201);
    expect(mail).not.toHaveBeenCalled();
    expect(later).toHaveLength(1);
    await later[0]();
    expect(mail).toHaveBeenCalledTimes(1);
  });
});

describe('opening a report again keeps who closed it before', () => {
  const kept = () => db.tables.moderation_actions;
  it.each([['dismissed', 'dismiss'], ['actioned', 'resolve']])('%s with no row of its own: written, dated when it was closed', async (status, action) => {
    file({ target_type: 'photo', target_id: 'p1', status, handled_by: ADMIN, handled_at: '2026-12-21T10:00:00.000Z' });
    expect((await send('photo', 'p1')).status).toBe(201);
    expect(rows()[0]).toMatchObject({ status: 'open', handled_by: null });
    expect(kept()).toEqual([expect.objectContaining({ report_id: rows()[0].id, action, outcome: status, actor_athlete_id: ADMIN, created_at: '2026-12-21T10:00:00.000Z' })]);
  });
  it('a decision that wrote its row is not written twice', async () => {
    const r = file({ target_type: 'photo', target_id: 'p1' });
    staff(ADMIN, 'admin');
    await act(r.id, 'dismiss');
    kept()[0].created_at ??= new Date().toISOString();
    member();
    await send('photo', 'p1');
    expect(rows()[0].status).toBe('open');
    expect(kept()).toHaveLength(1);
  });
  it('not written: the report is open again all the same', async () => {
    file({ target_type: 'photo', target_id: 'p1', status: 'dismissed', handled_by: ADMIN, handled_at: '2026-12-21T10:00:00.000Z' });
    broken = 'moderation_actions';
    expect((await send('photo', 'p1')).status).toBe(201);
    expect(rows()[0].status).toBe('open');
  });
});
