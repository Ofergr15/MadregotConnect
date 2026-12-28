// The one-time run that closes the chats of members who were removed before `removed_member_chat_closes`, and the way back into them.
// Stream is a fake in this file: nothing here can reach the real one. FIXTURE people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JWTUserToken } from 'stream-chat';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID, SUPER_USER_EMAIL } from '@/lib/constants';

const OWNER = uid(); const GONE = uid(); const MANAGER = uid(); const PAUSED = uid(); const HERE = uid(); const NEVER = uid(); const ERASED = uid(); const TRAINEE = uid();
const RUN = uid(); const RUN2 = uid(); const PACK = uid(); const PACK2 = uid();
let db = createMemoryDb({ schema: {} });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

let rooms: Record<string, Set<string>>;
let revoked: Record<string, number>;
let calls: string[];
let refuse: (call: string) => unknown;
const step = (call: string) => { calls.push(call); const e = refuse(call); if (e) throw e; };
const page = (f: { members: { $in: string[] }; created_at?: { $gte: string } }, limit: number) => Object.keys(rooms)
  .map((id, i) => ({ id, cid: `messaging:${id}`, created_at: new Date(1e12 + i * 1000).toISOString() }))
  .filter((c) => rooms[c.id].has(f.members.$in[0]) && (!f.created_at || c.created_at >= f.created_at.$gte)).slice(0, limit);
const stream = {
  queryUsers: async (f: { id: { $in: string[] } }) => { step('users'); return { users: f.id.$in.filter((id) => id !== NEVER).map((id) => ({ id })) }; },
  queryChannelsRequest: async (f: never, _s: unknown, o: { limit: number }) => { step(`look ${(f as { members: { $in: string[] } }).members.$in[0]}`); return page(f, o.limit).map((channel) => ({ channel })); },
  queryChannels: async (f: never, _s: unknown, o: { limit: number }) => page(f, o.limit).map((c) => ({ id: c.id, data: { created_at: c.created_at } })),
  revokeUserToken: async (id: string, before: Date) => { step(`revoke ${id}`); revoked[id] = before.getTime() / 1000; },
  channel: (_t: string, id: string) => ({
    removeMembers: async ([who]: string[]) => { step(`out ${id} ${who}`); rooms[id].delete(who); },
    addMembers: async (who: string[]) => { step(`in ${id} ${who.join()}`); who.forEach((w) => rooms[id].add(w)); },
  }),
  upsertUser: async () => ({}), upsertUsers: async () => ({}),
  createToken: (id: string, exp?: number, iat?: number) => JWTUserToken('secret', id, { ...(exp ? { exp } : {}), ...(iat ? { iat } : {}) }),
};
vi.mock('@/lib/stream/server', async (orig) => ({ ...(await orig<object>()), getStreamServerClient: () => stream }));
let who: Record<string, unknown>;
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: who }) }));
const { PRODUCTION_HOST, runCloseRemovedCli, planCloseRemoved, applyCloseRemoved, ownerSaidGo } = await import('@/lib/stream/close-removed');
const { POST: tokenRoute } = await import('@/app/api/run-chat/token/route');
const { changeChatRecord, readChatRecord } = await import('@/lib/stream/chat-record');

const COLS = ['id', 'coach_id', 'name', 'email', 'role', 'extra_roles', 'group_id', 'status', 'approved', 'avatar_url', 'is_super_user', 'is_academy', 'is_youth', 'academy_coach_id', 'birth_date', 'last_seen_at', 'is_test_account', 'strava_auth', 'garmin_auth'];
const person = (id: string, over: object = {}) => ({ id, coach_id: COACH_ID, name: `Secret Name ${id.slice(-2)}`, email: `${id}@example.test`, role: 'runner', extra_roles: [], group_id: null, status: 'active', approved: true, avatar_url: null, is_super_user: false, is_academy: false, is_youth: false, academy_coach_id: null, birth_date: '1990-01-01', last_seen_at: null, is_test_account: false, strava_auth: null, garmin_auth: null, ...over });
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const inRooms = (id: string) => Object.keys(rooms).filter((r) => rooms[r].has(id));
const turn = (enabled: boolean, set_by: string = OWNER) => {
  db.tables.feature_enablements = db.tables.feature_enablements.filter((r) => r.feature !== 'removed_member_chat_closes');
  db.tables.feature_enablements.push({ feature: 'removed_member_chat_closes', scope_type: 'club', scope_id: '*', enabled, set_by });
};

beforeEach(() => {
  db = createMemoryDb({ schema: {
    athletes: COLS, app_settings: ['key', 'value', 'updated_at'], feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    groups: ['id', 'name', 'coach_id'], pack_leaders: ['pack_id', 'athlete_id'], coaches: ['id', 'email', 'name'], academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    athlete_activities: ['id', 'athlete_id'], run_chats: ['activity_id', 'coach_id'], group_chat_mutes: ['athlete_id', 'group_id', 'muted', 'muted_until', 'left_at', 'updated_at'],
  } });
  db.tables.athletes.push(person(OWNER, { email: SUPER_USER_EMAIL, role: 'admin' }), person(GONE, { status: 'removed', group_id: PACK, is_academy: true }), person(MANAGER, { status: 'removed', extra_roles: ['academy_manager'] }),
    person(PAUSED, { status: 'paused' }), person(HERE, { group_id: PACK }), person(NEVER, { status: 'removed' }), person(ERASED, { status: 'removed', email: `deleted+${ERASED}@invalid`, name: 'Secret לשעבר' }), person(TRAINEE, { is_academy: true }));
  db.tables.groups.push({ id: PACK, name: 'P1', coach_id: COACH_ID }, { id: PACK2, name: 'P2', coach_id: COACH_ID });
  db.tables.athlete_activities.push({ id: RUN, athlete_id: GONE }, { id: RUN2, athlete_id: HERE });
  db.tables.feature_enablements.push({ feature: 'native_pack_chat', scope_type: 'club', scope_id: '*', enabled: true, set_by: OWNER });
  turn(true);
  rooms = {
    [`run-${RUN}`]: new Set([GONE, 'aicoach']), [`run-${RUN2}`]: new Set([HERE, MANAGER]), [`academy-pack-${PACK}`]: new Set([GONE, HERE, PAUSED, ERASED]), [`academy-pack-${PACK2}`]: new Set([GONE]),
    [`academy-${TRAINEE}`]: new Set([TRAINEE, MANAGER]), [`academy-${GONE}`]: new Set([GONE]), old: new Set([GONE]),
  };
  revoked = {}; calls = []; refuse = () => null;
  who = { athleteId: GONE, email: 'x@example.test', athleteEmail: null, name: 'X', role: 'runner', isStaff: false };
  for (const k of ['error', 'warn', 'log'] as const) vi.spyOn(console, k).mockImplementation(() => {});
});

const run = async (argv: string[], more: { answer?: string; stop?: () => boolean; host?: string } = {}) => {
  const lines: string[] = [];
  const code = await runCloseRemovedCli({ db: db.client as never, stream: stream as never, host: more.host ?? PRODUCTION_HOST, argv, log: (l) => lines.push(l), ask: async (q) => { lines.push(q); return more.answer ?? /Type "([^"]+)"/.exec(q)![1]; }, pause: async () => {}, stop: more.stop });
  return { code, text: lines.join('\n') };
};
const changed = () => calls.filter((c) => /^(revoke|out|in) /.test(c));
const writes = () => db.log.filter((q) => q.op !== 'select');
const token = async () => { const r = await tokenRoute(new Request('http://x', { method: 'POST' })); return { status: r.status, token: ((await r.json()) as { token?: string }).token }; };
const accepts = (id: string, t: string) => { const { iat } = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()) as { iat?: number }; return revoked[id] === undefined || (iat !== undefined && iat >= revoked[id]); };

describe('the look', () => {
  it('counts by kind of chat, with no name and no id, and changes nothing', async () => {
    const { code, text } = await run([]);
    expect(code).toBe(0);
    expect(text).toContain('removed from the club: 4 | never opened a chat: 1 | closed already: 0 | not read, left alone: 0');
    expect(text).toContain('to close: 3 people, of them deleted accounts: 1');
    expect(text).toContain('places they are taken out of: packs 3 | runs 2 | academy 2 | other 1');
    expect(text).toContain('different chats: packs 2 | runs 2 | academy 2 | other 1');
    expect(text).toContain('LOOK ONLY');
    expect(text).not.toMatch(/Secret|@|[0-9a-f]{8}-/);
    expect([changed(), writes()]).toEqual([[], []]);
  });
  it('a read that failed is not a zero', async () => {
    refuse = (c) => (c === 'users' ? new Error('down') : null);
    expect(await run(['--execute'])).toEqual({ code: 1, text: 'Not read in full. Nothing was changed.' });
    refuse = (c) => (c === `look ${GONE}` ? new Error('down') : null);
    expect((await run([])).text).toContain('not read, left alone: 1');
    expect(changed()).toEqual([]);
  });
});

describe('who may start it', () => {
  it.each([['the switch is off', () => turn(false), 'off'], ['no row', () => { db.tables.feature_enablements.length = 0; }, 'off'], ['somebody else turned it on', () => turn(true, HERE), 'not the owner'],
    ['an address that is not his', () => turn(true, 'x@example.test'), 'not the owner']] as Array<[string, () => void, string]>)('%s: nothing starts', async (_n, set, said) => {
    set();
    expect(await ownerSaidGo(db.client as never)).toBe(said);
    expect((await run(['--execute'])).code).toBe(2);
    expect([changed(), writes()]).toEqual([[], []]);
  });
  it('a wrong answer, an empty one and an unknown option change nothing', async () => {
    expect((await run(['--execute'], { answer: '' })).code).toBe(2);
    expect((await run(['--execute'], { answer: 'yes' })).code).toBe(2);
    expect((await run(['--execute'], { answer: '3' })).code).toBe(2);
    for (const a of ['--exec', '--limit=0', '--limit=999', '--limit=x']) expect((await run(['--execute', a])).code).toBe(1);
    expect(changed()).toEqual([]);
  });
});

describe('which project', () => {
  it.each(['rtcgklespcwvxashhamh.supabase.co', 'localhost:54321', `${'zrrklhonqtzycayjdbor'}.supabase.co.example.test`, ''])('%s: the look only', async (host) => {
    const { code, text } = await run(['--execute'], { host });
    expect(code).toBe(2);
    expect(text).toContain('is not the production project');
    expect([changed(), writes()]).toEqual([[], []]);
    expect((await run([], { host })).code).toBe(0);
  });
  it('the question names it', async () => {
    expect((await run(['--execute'])).text).toContain(`Type "3 ${PRODUCTION_HOST}" to go on`);
  });
});

describe('the run', () => {
  it('takes out removed people only, everybody else stays, no message is touched', async () => {
    const { code, text } = await run(['--execute']);
    expect(code).toBe(0);
    expect(text).toContain('closed: 3 | places left: 8');
    expect(text).toContain('still to close: 0');
    for (const id of [GONE, MANAGER, ERASED]) { expect(inRooms(id)).toEqual([]); expect(revoked[id]).toBeGreaterThan(0); }
    expect(inRooms(PAUSED)).toEqual([`academy-pack-${PACK}`]);
    expect(inRooms(HERE)).toHaveLength(2);
    expect(inRooms(TRAINEE)).toHaveLength(1);
    expect(Object.keys(revoked)).not.toContain(PAUSED);
    expect(text).not.toMatch(/Secret|@|[0-9a-f]{8}-/);
  });
  it('writes down exactly the chats of each; a deleted account cannot come back and leaves no record', async () => {
    const was = { [GONE]: inRooms(GONE), [MANAGER]: inRooms(MANAGER) };
    await run(['--execute']);
    for (const id of [GONE, MANAGER]) expect(((await readChatRecord(db.client as never, id)) as { channels: string[] }).channels.sort()).toEqual(was[id].sort());
    expect(await readChatRecord(db.client as never, ERASED)).toBeNull();
    expect(db.tables.app_settings).toHaveLength(2);
  });
  it('again: nobody is left, and the record stays as it was', async () => {
    await run(['--execute']);
    const before = JSON.stringify(db.tables.app_settings);
    calls = [];
    const { code, text } = await run(['--execute']);
    expect(code).toBe(0);
    expect(text).toContain('closed already: 3');
    expect(text).toContain('Nobody to close.');
    expect(changed()).toEqual([]);
    expect(JSON.stringify(db.tables.app_settings)).toBe(before);
  });
  it('goes in small parts', async () => {
    expect((await run(['--execute', '--limit=1'])).text).toContain('still to close: 2');
    expect((await run(['--execute', '--limit=1'])).text).toContain('still to close: 1');
  });
  it('one chat that fails: said, it stays in the record, and the next run finishes it', async () => {
    refuse = (c) => (c === `out old ${GONE}` ? Object.assign(new Error('secret'), { code: 9 }) : null);
    const { code, text } = await run(['--execute']);
    expect(code).toBe(1);
    expect(text).toContain('not finished: 1 (channel 9)');
    expect(((await readChatRecord(db.client as never, GONE)) as { channels: string[] }).channels).toContain('old');
    refuse = () => null;
    expect((await run(['--execute'])).code).toBe(0);
    expect(((await readChatRecord(db.client as never, GONE)) as { channels: string[] }).channels).toHaveLength(5);
  });
  it('the record cannot be written: the old token ends all the same, and nobody is taken out of anything', async () => {
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => { const q = from(t) as unknown as Record<string, unknown>; if (t === 'app_settings') q.insert = async () => ({ error: { code: '57014' } }); return q; }) as never);
    expect((await run(['--execute'])).text).toContain('record not written');
    expect(inRooms(GONE)).toHaveLength(5);
    expect(revoked[GONE]).toBeGreaterThan(0);
  });
  it('stops when asked, and when the owner turns the switch off meanwhile', async () => {
    let n = 0;
    expect((await run(['--execute'], { stop: () => ++n > 1 })).text).toContain('Stopped, as asked');
    expect(Object.keys(revoked)).toHaveLength(1);
    const plan = await planCloseRemoved(db.client as never, stream as never);
    turn(false);
    calls = [];
    expect(await applyCloseRemoved(db.client as never, stream as never, plan.todo)).toMatchObject({ stopped: 'switch', closed: 0 });
    expect(changed()).toEqual([]);
  });
  it('let back in between the look and the run: not touched', async () => {
    const plan = await planCloseRemoved(db.client as never, stream as never);
    row(GONE).status = 'active';
    expect(await applyCloseRemoved(db.client as never, stream as never, plan.todo, { pause: async () => {} })).toMatchObject({ returned: 1, closed: 2 });
    expect(inRooms(GONE)).toHaveLength(5);
  });
});

describe('let back in while their chats are being closed', () => {
  const many = () => { for (let i = 0; i < 40; i += 1) { const id = uid(); db.tables.athlete_activities.push({ id, athlete_id: GONE }); rooms[`run-${id}`] = new Set([GONE]); } };
  const start = async () => { const plan = await planCloseRemoved(db.client as never, stream as never); calls = []; return applyCloseRemoved(db.client as never, stream as never, plan.todo.filter((p) => p.id === GONE), { pause: async () => {} }); };
  const back = (when: (outs: number) => boolean) => { refuse = (c) => { if (when(calls.filter((x) => x.startsWith('out ')).length) && c.startsWith('out ')) row(GONE).status = 'active'; return null; }; };
  it('after the first page: the second is not touched, and the first is given back', async () => {
    many();
    const was = inRooms(GONE).filter((r) => r !== 'old' && r !== `academy-pack-${PACK2}`).sort();
    back((n) => n === 30);
    expect(await start()).toMatchObject({ returned: 1, closed: 0, failed: 0, places: 30 });
    expect(calls.filter((c) => c.startsWith('out '))).toHaveLength(30);
    expect(inRooms(GONE)).toEqual(expect.arrayContaining(was));
  });
  it('during the last page: given back at the end', async () => {
    back((n) => n === 5);
    expect(await start()).toMatchObject({ returned: 1, closed: 0 });
    expect(inRooms(GONE).sort()).toEqual([`run-${RUN}`, `academy-pack-${PACK}`, `academy-${GONE}`].sort());
  });
  it('their new token took the chats off the record just before the run took them out: written down again, and given back', async () => {
    refuse = (c) => {
      if (c.startsWith('out ') && calls.filter((x) => x.startsWith('out ')).length === 5) {
        row(GONE).status = 'active';
        const kept = db.tables.app_settings.find((r) => r.key === `chats_closed:${GONE}`)!;
        kept.value = JSON.stringify({ ...JSON.parse(kept.value as string), channels: [], back: 'x' });
        kept.updated_at = new Date(Date.parse(kept.updated_at as string) + 1).toISOString();
      }
      return null;
    };
    expect(await start()).toMatchObject({ returned: 1, waiting: 0, failed: 0 });
    expect(inRooms(GONE).sort()).toEqual([`run-${RUN}`, `academy-pack-${PACK}`, `academy-${GONE}`].sort());
  });
  it('left, and the answer came too late: it is in the record, and they get it back', async () => {
    const chat = `run-${RUN}`;
    refuse = (c) => { if (c !== `out ${chat} ${GONE}`) return null; rooms[chat].delete(GONE); return Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }); };
    expect(await start()).toMatchObject({ failed: 1 });
    expect(((await readChatRecord(db.client as never, GONE)) as { channels: string[] }).channels).toContain(chat);
    refuse = () => null;
    row(GONE).status = 'active';
    await token();
    expect(inRooms(GONE)).toContain(chat);
  });
  it('the last line says "with their chats" only when they have them all', async () => {
    const line = async (more: (c: string) => unknown) => {
      refuse = (c) => { if (c.startsWith('out ') && c.endsWith(GONE)) row(GONE).status = 'active'; return more(c); };
      return (await run(['--execute'])).text;
    };
    expect(await line((c) => (c.startsWith(`in run-${RUN} `) ? Object.assign(new Error('x'), { code: 9 }) : null))).toContain('back in the club meanwhile: 1 (some chats of 1 come back');
    row(GONE).status = 'removed';
    expect(await line(() => null)).toContain('back in the club meanwhile: 1 (with their chats)');
    expect((await run(['--execute'])).text).not.toContain('with their chats');
  });
  it('two at the same time: neither writes its older list over the other\'s', async () => {
    const add = (c: string) => changeChatRecord(db.client as never, GONE, (r) => ({ at: 'x', channels: [...(r?.channels ?? []), c] }));
    await add('a');
    let once = false;
    expect(await changeChatRecord(db.client as never, GONE, (r) => { if (!once) { once = true; const row0 = db.tables.app_settings[0]; row0.value = JSON.stringify({ at: 'x', channels: ['a', 'b'] }); row0.updated_at = '2030-01-01T00:00:00.000Z'; } return { ...r!, channels: [...r!.channels, 'c'] }; })).toBe(true);
    expect(await readChatRecord(db.client as never, GONE)).toEqual({ at: 'x', channels: ['a', 'b', 'c'] });
  });
  it('an address like that of a deleted account is not enough: a record is kept', async () => {
    row(ERASED).name = 'Somebody';
    await run(['--execute']);
    expect(await readChatRecord(db.client as never, ERASED)).toMatchObject({ channels: [`academy-pack-${PACK}`] });
  });
});

describe('coming back', () => {
  it.each([['still on', true], ['off since', false]])('the switch %s: a token that works at once, and their own chats again', async (_n, on) => {
    await run(['--execute']);
    turn(on);
    row(GONE).status = 'active';
    const r = await token();
    expect(r.status).toBe(200);
    expect(accepts(GONE, r.token!)).toBe(true);
    // Not the pack they are not in.
    expect(inRooms(GONE).sort()).toEqual([`run-${RUN}`, `academy-pack-${PACK}`, `academy-${GONE}`].sort());
    // Nor the one of a kind that is not known: counted in the log.
    expect(vi.mocked(console.warn).mock.calls).toContainEqual(['[chat] chats of an unknown kind, not given back', { athleteId: GONE, count: 1 }]);
    expect(await readChatRecord(db.client as never, GONE)).toMatchObject({ channels: [], back: expect.any(String) });
    calls = [];
    expect(accepts(GONE, (await token()).token!)).toBe(true); // every later one too
    expect(changed()).toEqual([]);
  });
  it('a manager who is back without the role does not get other people\'s chats; with it, they do', async () => {
    await run(['--execute']);
    const record = JSON.stringify(db.tables.app_settings);
    row(MANAGER).status = 'active'; row(MANAGER).extra_roles = [];
    who.athleteId = MANAGER;
    await token();
    expect(inRooms(MANAGER)).toEqual([]);
    db.tables.app_settings = JSON.parse(record);
    row(MANAGER).extra_roles = ['academy_manager'];
    await token();
    expect(inRooms(MANAGER).sort()).toEqual([`run-${RUN2}`, `academy-${TRAINEE}`].sort());
  });
  it('a former coach who is back as a runner does not get the run chats they coached; nor their own academy chat once they are not in it', async () => {
    db.tables.run_chats.push({ activity_id: RUN2, coach_id: MANAGER });
    rooms[`academy-${MANAGER}`] = new Set([MANAGER]);
    await run(['--execute']);
    row(MANAGER).status = 'active'; row(MANAGER).extra_roles = [];
    who.athleteId = MANAGER;
    await token();
    expect(inRooms(MANAGER)).toEqual([]);
  });
  it('still removed, or waiting for an approval: not put back, and the record stays', async () => {
    await run(['--execute']);
    turn(false);
    expect((await token()).status).toBe(403);
    row(GONE).status = 'invited'; row(GONE).approved = false;
    await token();
    expect(inRooms(GONE)).toEqual([]);
    expect(((await readChatRecord(db.client as never, GONE)) as { channels: string[] }).channels).toHaveLength(5);
  });
  it('under 21 now: no pack and no run chat', async () => {
    await run(['--execute']);
    Object.assign(row(GONE), { status: 'active', is_youth: true });
    db.tables.feature_enablements.push({ feature: 'run_chat', scope_type: 'club', scope_id: '*', enabled: true });
    await token();
    expect(inRooms(GONE)).toEqual([`academy-${GONE}`]);
  });
  it('a pack chat they had left themselves before stays closed', async () => {
    await run(['--execute']);
    row(GONE).status = 'active';
    db.tables.group_chat_mutes.push({ athlete_id: GONE, group_id: PACK, muted: false, muted_until: null, left_at: '2026-12-01T00:00:00Z', updated_at: null });
    await token();
    expect(inRooms(GONE)).not.toContain(`academy-pack-${PACK}`);
  });
  it('a chat that did not answer waits for the next token', async () => {
    await run(['--execute']);
    row(GONE).status = 'active';
    refuse = (c) => (c.startsWith(`in run-${RUN}`) ? Object.assign(new Error('x'), { code: 9 }) : null);
    expect((await token()).status).toBe(200);
    expect(((await readChatRecord(db.client as never, GONE)) as { channels: string[] }).channels).toEqual([`run-${RUN}`]);
    refuse = () => null;
    await token();
    expect(inRooms(GONE)).toContain(`run-${RUN}`);
  });
  it('an admin who looks at the app as them puts nobody back', async () => {
    await run(['--execute']);
    row(GONE).status = 'active';
    who.viewingAsBy = 'admin@example.test';
    await token();
    expect(inRooms(GONE)).toEqual([]);
  });
  it('never closed: the token has no time on it, as before', async () => {
    turn(false);
    who.athleteId = HERE;
    expect((await token()).token).toBe(JWTUserToken('secret', HERE));
    expect(changed()).toEqual([]);
  });
});
