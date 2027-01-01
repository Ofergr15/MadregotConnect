// Reports on a pack chat message, a run-together message and a shared workout (migration 462, switch `chat_reports_in_list`).
// The real handler and the real hide, against an in-memory DB. FIXTURE only.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { hideTarget } from '@/lib/moderation/actions';
import { TARGET_TYPES } from '@/lib/moderation/blocks';
import { ERASED_MESSAGE } from '@/lib/chat/erased';

const ME = uid(); const AUTHOR = uid(); const SOMEONE = uid(); const MSG = uid(); const SHARE = uid(); const BARE = uid(); const STAFF = uid();
let staffIn = false; let admin = true;
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ME, isStaff: false, isSuperUser: false } }),
  requireStaffCaller: async () => (staffIn ? { denied: null, caller: { athleteId: STAFF, isStaff: true, isSuperUser: false, roles: [admin ? 'admin' : 'coach'] } } : { denied: new Response('{}', { status: 403 }) }),
}));
const notifyStaff = vi.fn(async (_o: unknown) => ({ recipients: 1, sent: 1 }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: (o: unknown) => notifyStaff(o) }));
const mail = vi.fn(async (_m: { message: string; athleteName: string | null }) => ({ ok: true }));
vi.mock('@/lib/email', () => ({ TECH_EMAIL: 'tech@example.test', notifyTechProblemReport: (m: never) => mail(m) }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
/** Stream, a fake: nothing here can reach the real one. */
let messages: Record<string, object>;
let streamDown: boolean;
vi.mock('@/lib/stream/server', async (orig) => ({ ...(await orig<object>()), getStreamServerClient: () => ({ getMessage: async (id: string) => {
  if (streamDown || !messages[id]) throw new Error('no answer');
  return { message: { id, ...messages[id] } };
} }) }));
const { GET, POST } = await import('@/app/api/moderation/report/route');

const send = (targetType: string, targetId: string, authorId?: string, more: object = {}) =>
  POST(new Request('http://x/api/moderation/report', { method: 'POST', body: JSON.stringify({ targetType, targetId, reason: 'offensive', ...(authorId ? { authorId } : {}), ...more }) }));
const kept = () => db.tables.app_settings.map((r) => ({ key: r.key as string, ...JSON.parse(r.value as string) }));
const reports = () => db.tables.content_reports;

/** Before 462 the table's CHECK refuses the new types (23514), whichever way the row is written. */
function before462() {
  const from = db.client.from.bind(db.client);
  const old = ['feed_item', 'comment', 'run_chat_message', 'academy_message', 'photo'];
  (db.client as any).from = (table: string) => {
    const q = from(table) as any;
    if (table !== 'content_reports') return q;
    for (const op of ['upsert', 'insert']) {
      const real = q[op].bind(q);
      q[op] = (row: { target_type: string }, ...rest: unknown[]) => {
        if (old.includes(row.target_type)) return real(row, ...rest);
        const dead: any = new Proxy({}, { get: (_x, k) => (k === 'then'
          ? (ok: any) => Promise.resolve({ data: null, error: { code: '23514', message: 'new row for relation "content_reports" violates check constraint' } }).then(ok) : () => dead) });
        return dead;
      };
    }
    return q;
  };
}

const turn = (enabled: boolean, screen = enabled) => { db.tables.feature_enablements.splice(0, 9, ...([['chat_reports_in_list', enabled], ['native_chat_reports_list', screen]] as const).map(([feature, on]) => ({ feature, scope_type: 'club', scope_id: '*', enabled: on }))); };

beforeEach(() => {
  notifyStaff.mockClear(); mail.mockReset(); mail.mockResolvedValue({ ok: true });
  db = createMemoryDb({ schema: {
    content_reports: ['id', 'reporter_athlete_id', 'target_type', 'target_id', 'author_athlete_id', 'author_verified', 'reason', 'note', 'status', 'created_at', 'handled_at', 'handled_by'],
    run_meetup_messages: ['id', 'meetup_id', 'athlete_id', 'body'],
    workout_shares: ['id', 'from_athlete', 'to_athlete', 'message'],
    app_settings: ['key', 'value', 'updated_at'],
    athletes: ['id', 'name', 'email'],
    feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled'],
  } });
  staffIn = false; streamDown = false; admin = true;
  messages = { 'stream-1': { cid: 'messaging:academy-pack-p1', type: 'regular', text: 'bad words', user: { id: AUTHOR } }, private: { cid: 'messaging:academy-t1', type: 'regular', text: 'between a trainee and a coach', user: { id: AUTHOR } } };
  turn(true);
  db.tables.run_meetup_messages.push({ id: MSG, athlete_id: AUTHOR, body: 'bad words' }, { id: uid(), athlete_id: SOMEONE, body: 'fine' });
  db.tables.workout_shares.push({ id: SHARE, from_athlete: AUTHOR, to_athlete: ME, message: 'bad words' }, { id: BARE, from_athlete: AUTHOR, to_athlete: ME, message: null });
});

describe('POST /api/moderation/report, the 462 types', () => {
  it('saves each, and staff are pushed', async () => {
    for (const [type, id] of [['group_chat_message', 'stream-1'], ['meetup_message', MSG], ['workout_share', SHARE]] as const) {
      expect((await send(type, id, AUTHOR)).status).toBe(201);
    }
    expect(reports().map((r) => r.target_type)).toEqual(['group_chat_message', 'meetup_message', 'workout_share']);
    expect(notifyStaff).toHaveBeenCalledTimes(3);
  });

  it('reads the author from the message itself, never from the body', async () => {
    await send('meetup_message', MSG, SOMEONE);
    await send('workout_share', SHARE, SOMEONE);
    await send('group_chat_message', 'stream-1', SOMEONE);
    expect(reports().map((r) => [r.author_athlete_id, r.author_verified])).toEqual([[AUTHOR, true], [AUTHOR, true], [AUTHOR, true]]);
  });

  it('before 462: 503 (the app then uses /api/feedback), nothing saved, nobody pushed; the old types still work', async () => {
    before462();
    for (const [type, id] of [['group_chat_message', 'stream-1'], ['meetup_message', MSG], ['workout_share', SHARE]]) {
      const res = await send(type, id);
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ migrated: false });
    }
    expect(reports()).toHaveLength(0);
    expect(kept()).toEqual([]); // nor the words of a report that is not there
    expect(notifyStaff).not.toHaveBeenCalled();
    expect((await send('run_chat_message', 'stream-2')).status).toBe(201);
  });

  it('a type nobody has (a run, a profile) is still 400, which the app also sends to /api/feedback', async () => {
    expect((await send('meetup', MSG)).status).toBe(400);
    expect((await send('profile', AUTHOR)).status).toBe(400);
  });

  it('the migration and the code name the same types', () => {
    const sql = readFileSync('supabase/migrations/471_member_messages.sql', 'utf8').replace(/--.*$/gm, '');
    const inSql = [...sql.slice(sql.indexOf('CHECK (target_type')).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(inSql.sort()).toEqual([...TARGET_TYPES].sort());
  });
});

describe('what was said', () => {
  const LIES = { excerpt: 'something they never wrote' };
  const list = async () => { staffIn = true; const r = await GET(new Request('http://x/api/moderation/report')); return ((await r.json()) as { reports: Array<Record<string, unknown>> }).reports; };

  it('comes from the message and not from the phone, and the staff list shows it', async () => {
    for (const [type, id] of [['group_chat_message', 'stream-1'], ['meetup_message', MSG], ['workout_share', SHARE]]) await send(type, id, SOMEONE, LIES);
    expect((await list()).map((r) => r.said)).toEqual(Array(3).fill({ text: 'bad words', from: 'server', photos: 0 }));
    const { reports: queue } = await (await (await import('@/app/api/moderation/reports/route')).GET(new Request('http://x/api/moderation/reports'))).json() as { reports: Array<Record<string, unknown>> };
    expect(queue.map((r) => (r.said as { text: string }).text)).toEqual(Array(3).fill('bad words'));
    expect(kept().every((k) => k.key.startsWith(`report_said:${AUTHOR}:`) && k.key.endsWith(`:${ME}`))).toBe(true);
  });
  it('not read: the words of the phone, marked; none of those either: 503, and the app sends all of it to the feedback queue', async () => {
    streamDown = true;
    expect((await send('group_chat_message', 'stream-1', AUTHOR)).status).toBe(503);
    expect([reports().length, kept().length]).toEqual([0, 0]);
    expect((await send('group_chat_message', 'stream-1', AUTHOR, { excerpt: ' as I saw it ' })).status).toBe(201);
    expect((await list())[0]).toMatchObject({ said: { text: 'as I saw it', from: 'phone' }, author_verified: false });
  });
  it('deleted or erased before the report: it is saved, and no words are kept, the phone\'s neither', async () => {
    messages['stream-1'] = { ...messages['stream-1'], type: 'deleted' };
    db.tables.run_meetup_messages[0].body = ERASED_MESSAGE;
    db.tables.workout_shares.splice(0);
    for (const [type, id] of [['group_chat_message', 'stream-1'], ['meetup_message', MSG], ['workout_share', SHARE]]) expect((await send(type, id, AUTHOR, LIES)).status).toBe(201);
    expect(kept()).toEqual([]);
    expect((await list()).map((r) => r.said)).toEqual([null, null, null]);
  });
  it('the author\'s account is deleted: the same', async () => {
    db.tables.run_meetup_messages[0].athlete_id = null;
    expect((await send('meetup_message', MSG, undefined, LIES)).status).toBe(201);
    expect(kept()).toEqual([]);
  });
  it('words of the phone with no author are not kept: 503', async () => {
    streamDown = true;
    expect((await send('group_chat_message', 'stream-1', undefined, LIES)).status).toBe(503);
    expect([reports().length, kept().length]).toEqual([0, 0]);
  });
  it('the words of a shared workout go to an admin only; other staff see the report without them', async () => {
    await send('meetup_message', MSG); await send('workout_share', SHARE);
    admin = false;
    const { reports: queue } = await (await (await import('@/app/api/moderation/reports/route')).GET((staffIn = true, new Request('http://x/api/moderation/reports')))).json() as { reports: Array<Record<string, unknown>> };
    for (const rows of [await list(), queue]) {
      const share = rows.find((r) => r.target_type === 'workout_share')!;
      expect(share).toMatchObject({ saidAdminOnly: true, reason: 'offensive' });
      expect(Object.keys(share)).not.toContain('said');
      expect(rows.find((r) => r.target_type === 'meetup_message')).toMatchObject({ said: { text: 'bad words' } });
    }
    admin = true;
    expect((await list()).find((r) => r.target_type === 'workout_share')).toMatchObject({ said: { text: 'bad words' } });
  });
  it('a private academy message named as a pack one, and a workout shared with somebody else, are not read', async () => {
    db.tables.workout_shares[0].to_athlete = SOMEONE;
    expect((await send('group_chat_message', 'private')).status).toBe(503);
    expect((await send('workout_share', SHARE)).status).toBe(503);
    expect(kept()).toEqual([]);
  });
  it('a photo with no words is said to be one', async () => {
    messages['stream-1'] = { ...messages['stream-1'], text: '', attachments: [{ type: 'group_photo' }] };
    expect((await send('group_chat_message', 'stream-1')).status).toBe(201);
    expect((await list())[0].said).toEqual({ text: '', from: 'server', photos: 1 });
  });
  it('the words could not be kept: no report without them', async () => {
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => (t === 'app_settings' ? { upsert: async () => ({ error: { code: '57014' } }) } : from(t))) as never);
    expect((await send('meetup_message', MSG)).status).toBe(503);
    expect(reports()).toHaveLength(0);
  });
  it('sent twice: one report, and the words once', async () => {
    await send('meetup_message', MSG); await send('meetup_message', MSG);
    expect([reports().length, kept().length]).toEqual([1, 1]);
  });
  it('go with the account of who wrote them, stay when the reporter leaves, and go when the report is gone', async () => {
    const { eraseStoredIds } = await import('@/lib/account/stored-ids');
    await send('meetup_message', MSG);
    expect(await eraseStoredIds(db.client as never, SOMEONE)).toMatchObject({ removed: {}, failed: [] });
    expect(await eraseStoredIds(db.client as never, ME)).toMatchObject({ removed: {}, failed: [] });
    expect(kept()).toHaveLength(1);
    expect((await eraseStoredIds(db.client as never, AUTHOR)).removed).toEqual({ app_settings: 1 });
    expect((await list())[0]).toMatchObject({ target_type: 'meetup_message', said: null });
    await send('workout_share', SHARE);
    reports().length = 0;
    expect((await eraseStoredIds(db.client as never, ME)).removed).toEqual({ app_settings: 1 });
    expect(kept()).toEqual([]);
  });
  it('a list with none of these reports is what it was, and asks for no words', async () => {
    await send('comment', 'c1', AUTHOR);
    const read = vi.spyOn(db.client, 'from');
    expect(Object.keys((await list())[0])).not.toContain('said');
    expect(read.mock.calls.map(([t]) => t)).not.toContain('app_settings');
  });
});

describe('the technical mailbox, for staff whose app has no screen for the list yet', () => {
  const ends = () => db.tables.feature_enablements.push({ feature: 'chat_reports_mail_ends', scope_type: 'club', scope_id: '*', enabled: true });
  it('one mail for each report, one push for the content, no name and no words', async () => {
    db.tables.athletes.push({ id: AUTHOR, name: 'Author Name', email: 'a@example.test' }, { id: ME, name: 'Reporter Name', email: 'me@example.test' });
    expect((await send('meetup_message', MSG, undefined, { note: 'again' })).status).toBe(201);
    expect([mail.mock.calls.length, notifyStaff.mock.calls.length]).toEqual([1, 1]);
    const sent = mail.mock.calls[0][0];
    expect(sent.athleteName).toBeNull();
    expect(sent.message).toMatch(/הודעה בתיאום ריצה משותפת. סיבה: פוגעני.\nהערה: again/);
    expect(sent.message).not.toMatch(/bad words|Name|[0-9a-f]{8}-/);
    await send('meetup_message', MSG); // the same report again
    expect([mail.mock.calls.length, notifyStaff.mock.calls.length]).toEqual([1, 1]);
  });
  it('not once the third switch says every phone has the screen, not to the person it is about, and not for the other kinds', async () => {
    await send('comment', uid());
    db.tables.athletes.push({ id: AUTHOR, name: 'x', email: 'Tech@example.test' });
    await send('meetup_message', MSG);
    expect(mail).not.toHaveBeenCalled();
    db.tables.athletes.length = 0;
    ends();
    await send('workout_share', SHARE);
    expect(mail).not.toHaveBeenCalled();
    expect(reports()).toHaveLength(3);
  });
  it('a mail that failed does not fail the report', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mail.mockRejectedValue(new Error('down'));
    expect((await send('meetup_message', MSG)).status).toBe(201);
    expect(notifyStaff).toHaveBeenCalledTimes(1);
  });
});

describe('the staff list as the app reads it', () => {
  const reads = async (qs = '') => { staffIn = true; const r = await (await import('@/app/api/moderation/reports/route')).GET(new Request(`http://x/api/moderation/reports${qs}`)); return { status: r.status, reports: ((await r.json()) as { reports?: Array<Record<string, unknown>> }).reports }; };
  it.each([['the app has no screen for it yet', true, false], ['only the screen is on', false, true]])('%s: 400, and the app sends it to the feedback queue', async (_n, list, screen) => {
    turn(list, screen);
    expect((await send('meetup_message', MSG)).status).toBe(400);
    expect([reports().length, kept().length]).toEqual([0, 0]);
  });
  it('one report by its id, also after it was closed; another id is an empty answer, and no id at all is refused', async () => {
    await send('meetup_message', MSG); await send('workout_share', SHARE);
    const id = reports()[0].id as string;
    reports()[0].status = 'actioned';
    expect((await reads(`?id=${id}`)).reports).toEqual([expect.objectContaining({ id, status: 'actioned', said: expect.objectContaining({ text: 'bad words' }) })]);
    expect((await reads(`?id=${uid()}`)).reports).toEqual([]);
    expect((await reads('?id=x')).status).toBe(400);
    expect((await reads()).reports).toHaveLength(1);
  });
  it('names the author only when it was read from the message, and never who reported', async () => {
    db.tables.athletes.push({ id: AUTHOR, name: 'Author Name' }, { id: ME, name: 'Reporter Name' });
    await send('meetup_message', MSG);
    await send('comment', uid(), AUTHOR);
    const rows = (await reads()).reports!;
    expect(rows.map((r) => [r.target_type, r.authorName]).sort()).toEqual([['comment', null], ['meetup_message', 'Author Name']]);
    expect(JSON.stringify(rows)).not.toContain('Reporter Name');
  });
});

describe('staff hide', () => {
  const hide = (type: string, id: string) => hideTarget(db.client as never, () => { throw new Error('no Stream here'); }, type, id);
  it('replaces the words of that one row, twice is the same, a missing row says so', async () => {
    expect(await hide('meetup_message', MSG)).toBe('hidden');
    expect(await hide('meetup_message', MSG)).toBe('hidden');
    expect(await hide('workout_share', SHARE)).toBe('hidden');
    expect(await hide('workout_share', BARE)).toBe('hidden');
    expect(await hide('meetup_message', uid())).toBe('missing');
    expect(db.tables.run_meetup_messages.map((r) => r.body)).toEqual([ERASED_MESSAGE, 'fine']);
    expect(db.tables.workout_shares.map((r) => r.message)).toEqual([ERASED_MESSAGE, null]);
  });
});

describe('the switch off: as it was before', () => {
  const OFF: Array<[string, () => void]> = [['no row', () => { db.tables.feature_enablements.length = 0; }], ['turned off', () => turn(false)], ['not read', () => {
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => { if (t === 'feature_enablements') throw new Error('down'); return from(t); }) as never);
  }]];
  it.each(OFF)('%s: the three are refused as any unknown type, before the reports are read or written', async (_n, set) => {
    set();
    const read = vi.spyOn(db.client, 'from');
    for (const type of ['group_chat_message', 'meetup_message', 'workout_share']) {
      const res = await send(type, MSG, AUTHOR);
      expect([res.status, await res.json()]).toEqual([400, { error: 'invalid targetType', code: 'bad_request' }]);
    }
    expect(read.mock.calls.map(([t]) => t).filter((t) => t !== 'feature_enablements')).toEqual([]);
    expect(reports()).toHaveLength(0);
    expect(notifyStaff).not.toHaveBeenCalled();
  });
  it('the five types of before are taken, and the switch is not even read for them', async () => {
    turn(false);
    const read = vi.spyOn(db.client, 'from');
    for (const type of ['feed_item', 'comment', 'run_chat_message', 'academy_message', 'photo']) expect((await send(type, `t-${type}`)).status).toBe(201);
    expect(read.mock.calls.map(([t]) => t)).not.toContain('feature_enablements');
    expect(reports()).toHaveLength(5);
  });
});
