import { readFileSync } from 'fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { eraseJoinAnswers } from '@/lib/join-flow/erase';
import { U21_CONTACT_LIMITS } from '@/lib/join-flow/limits';

/**
 * U21 as manual contact only (`u21_contact_only`): what is kept, who may read it, and that nothing else happens.
 * All names and numbers are made up.
 */
const h = vi.hoisted(() => ({ client: null as unknown, caller: {} as Record<string, unknown>, denied: null as Response | null, told: 0 }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.client }));
vi.mock('@/lib/u21/env-guard', () => ({ assertU21ServerEnv: () => ({ denied: null }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: h.denied, caller: h.caller }) }));

vi.mock('@/lib/u21/contact-notify', () => ({ tellStaffOfU21Request: async () => { h.told += 1; } }));

import { FEATURES, PUBLIC_FEATURE_KEYS, isAdminOnlyFeature, resolveClubScope } from '@/lib/features/flags';
import { clearYouthCache } from '@/lib/youth/world';
import { contactPhone, readU21Contact } from '@/lib/u21/contact';
import { POST } from '@/app/api/u21/contact/route';
import { GET } from '@/app/api/u21/contact/requests/route';
import { DELETE, PATCH } from '@/app/api/u21/contact/requests/[id]/route';
import { POST as LONG_FORM } from '@/app/api/u21/register/route';

const T = 'u21_contact_requests';
const COLUMNS = ['id', 'full_name', 'phone', 'birth_date', 'parent_phone', 'status', 'created_at', 'status_at'];
type Row = Record<string, unknown>;
let mem: ReturnType<typeof createMemoryDb>;
let failing: { op: string; error: { code?: string; message: string; details?: string } } | null;
/** The read of `u21_contact_only` alone fails; `u21_entry` is read. */
let switchFails: boolean;
/** What the shared count's table answers to this kind of query. */
let countFails: string | null;
let logged: string[];

/** The table's own rule: one waiting row for the same details. */
const key = (r: Row) => JSON.stringify([r.phone, r.birth_date, String(r.full_name).toLowerCase(), r.parent_phone ?? '']);
function setUp(table = true) {
  mem = createMemoryDb({
    schema: { feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'], athletes: ['id', 'is_youth', 'group_id', 'status'], pack_leaders: ['pack_id', 'athlete_id'], u21_registrations: ['id'], onboarding_events: ['id', 'step', 'app_version', 'meta', 'created_at'], ...(table ? { [T]: COLUMNS } : {}) },
    defaults: { [T]: () => ({ status_at: null }) },
    fail: (q) => {
      if (switchFails && q.table === 'feature_enablements' && q.filters.some((f) => f.includes('u21_contact_only'))) return { code: '57014', message: 'slow' };
      if (q.table === 'onboarding_events' && countFails === q.op) return { code: '57014', message: 'slow' };
      if (q.table !== T) return null;
      if (failing?.op === q.op) return failing.error;
      const p = q.payload as Row | null;
      const id = q.filters.find((f) => f.startsWith('id=eq.'))?.slice(6);
      const next = q.op === 'insert' ? p : q.op === 'update' ? { ...mem.tables[T].find((r) => r.id === id), ...p } : null;
      const twice = next?.status === 'open' && (mem.tables[T] ?? []).some((r) => r.id !== id && r.status === 'open' && key(r) === key(next));
      return twice ? { code: '23505', message: `duplicate key: ${key(next)}` } : null;
    },
  });
  h.client = mem.client;
}
const turn = (feature: string, enabled = true) => mem.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled });

const ADMIN = { athleteId: 'boss', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false };
let ip = 0;
const send = (body: unknown, from = `7.7.${Math.floor(ip / 200)}.${(ip += 1) % 200}`) => POST(new Request('https://x/api/u21/contact', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': from }, body: JSON.stringify(body),
}));
/** `years` before today, a month back: that age for sure. */
const born = (years: number) => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - years, d.getUTCMonth() - 1, 10); return d.toISOString().slice(0, 10); };
let n = 0;
const phone = () => `05${String(10000000 + (n += 1))}`;
const minor = (over: Row = {}) => ({ fullName: 'Noga Example', phone: phone(), birthDate: born(16), parentPhone: '0529999999', ...over });
const adult = (over: Row = {}) => ({ fullName: 'Amit Example', phone: phone(), birthDate: born(19), ...over });
const list = async (q = '') => { const r = await GET(new Request(`https://x/api/u21/contact/requests${q}`)); return { status: r.status, body: await r.json(), cache: r.headers.get('cache-control') }; };
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const mark = (id: string, body: unknown) => PATCH(new Request('https://x', { method: 'PATCH', body: JSON.stringify(body) }), at(id));
const erase = (id: string) => DELETE(new Request('https://x', { method: 'DELETE' }), at(id));
const rows = () => mem.tables[T];

beforeEach(() => {
  failing = null; switchFails = false; countFails = null; vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(64)); h.denied = null; h.caller = { ...ADMIN };
  clearYouthCache();
  setUp(); turn('u21_contact_only');
  logged = [];
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation((...a) => { logged.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); });
});

describe('the switch', () => {
  it('is off by default, for admins to turn, read signed out, and only the club row counts', () => {
    expect(FEATURES.u21_contact_only.defaultEnabled).toBe(false);
    expect(isAdminOnlyFeature('u21_contact_only')).toBe(true);
    expect(PUBLIC_FEATURE_KEYS).toContain('u21_contact_only');
    expect(resolveClubScope('u21_contact_only', [{ feature: 'u21_contact_only', scope_type: 'athlete', scope_id: 'boss', enabled: true }])).toBe(false);
    expect(FEATURES.u21_entry.defaultEnabled, 'the other switch is as it was').toBe(false);
  });
  it('off: a send and a mark are a 404 and the table is not touched', async () => {
    mem.tables.feature_enablements.length = 0;
    const id = '00000000-0000-4000-8000-00000000abcd';
    for (const r of [await send(minor()), await mark(id, { status: 'contacted' })]) {
      expect(r.status).toBe(404);
      expect(await r.json()).toMatchObject({ code: 'feature_off' });
    }
    expect(mem.log.some((q) => q.table === T)).toBe(false);
  });
  it('off after rows were left: an admin still reads and erases them, and nothing more; with no table it is a calm 503', async () => {
    await send(minor()); await send(adult());
    mem.tables.feature_enablements.length = 0;
    const r = await list();
    expect(r.status).toBe(200);
    expect(r.body.items).toHaveLength(2);
    expect(r.body.canMark).toBe(false);
    const id = String(rows()[0].id);
    expect((await mark(id, { status: 'contacted' })).status).toBe(404);
    expect((await send(minor())).status).toBe(404);
    expect(rows().map((x) => x.status)).toEqual(['open', 'open']);
    expect((await erase(id)).status).toBe(200);
    expect(rows()).toHaveLength(1);
    setUp(false);
    expect((await list()).status).toBe(503);
    expect((await erase(id)).status).toBe(503);
  });
  it('no table of switches is off', async () => {
    delete mem.tables.feature_enablements;
    expect((await send(minor())).status).toBe(404);
  });
  it('not read is closed: no short form and no long one, also when u21_entry reads as on', async () => {
    turn('u21_entry');
    switchFails = true;
    const long = await LONG_FORM(new Request('https://x/api/u21/register', { method: 'POST', headers: { 'x-forwarded-for': '8.8.4.1' }, body: '{}' }));
    for (const r of [long, await send(minor()), await mark('00000000-0000-4000-8000-00000000abcd', { status: 'contacted' })]) {
      expect(r.status).toBe(503);
      expect(await r.json()).toMatchObject({ code: 'unavailable' });
    }
    expect(rows()).toHaveLength(0);
    expect((await list()).body.canMark).toBe(false);
  });
  it('/api/u21/register: the short form alone while this is on, also with the other switch; the long one again without it; 404 with neither', async () => {
    const post = (body: unknown, from: string) => LONG_FORM(new Request('https://x/api/u21/register', { method: 'POST', headers: { 'x-forwarded-for': from }, body: JSON.stringify(body) }));
    for (const both of [false, true]) {
      if (both) turn('u21_entry');
      const long = await post({ track: 'basic', answers: { firstName: 'Noga', chestPain: 'yes' }, website: '' }, `8.8.1.${Number(both)}`);
      expect(long.status).toBe(400);
      expect(await long.json()).toMatchObject({ code: 'unknown_field' });
      expect((await post(minor(), `8.8.2.${Number(both)}`)).status).toBe(200);
    }
    expect(rows()).toHaveLength(2);
    expect(mem.tables.u21_registrations).toHaveLength(0);
    mem.tables.feature_enablements = mem.tables.feature_enablements.filter((f) => f.feature !== 'u21_contact_only');
    expect((await post({}, '8.8.3.1')).status, 'past the switch: the long form finds its own body wrong').toBe(400);
    mem.tables.feature_enablements = [];
    expect((await post(minor(), '8.8.3.2')).status).toBe(404);
    expect(rows()).toHaveLength(2);
  });
});

describe('POST: what is kept', () => {
  it('four details and the status', async () => {
    const r = await send({ ...minor({ phone: '+972 50-111 2222' }), website: '' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, status: 'received' });
    expect(rows()).toHaveLength(1);
    const { id, created_at, ...kept } = rows()[0];
    expect(id).toBeTruthy(); expect(created_at).toBeTruthy();
    expect(kept).toEqual({ full_name: 'Noga Example', phone: '0501112222', birth_date: born(16), parent_phone: '0529999999', status: 'open', status_at: null });
  });
  it.each(['email', 'chestPain', 'guardianName', 'guardianConsent', 'signature', 'status', 'id', 'track', 'answers'])('%s with it: refused whole, and nothing is kept', async (extra) => {
    const r = await send({ ...minor(), [extra]: 'x' });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'unknown_field', code: 'unknown_field' });
    expect(rows()).toHaveLength(0);
  });
  it('writes to its own table and to the count of sends, and nowhere else', async () => {
    await send(minor()); await send(adult());
    expect(mem.log.filter((q) => q.op !== 'select').map((q) => `${q.op} ${q.table}`)).toEqual(['insert onboarding_events', `insert ${T}`, 'insert onboarding_events', `insert ${T}`]);
  });
  it('under 18 a parent\'s phone is required; from 18 it is not asked for and not kept; over 21 may send', async () => {
    for (const age of [16, 17]) {
      const r = await send(minor({ birthDate: born(age), parentPhone: ' ' }));
      expect(r.status).toBe(400);
      expect((await r.json()).errors).toEqual({ parentPhone: 'required' });
    }
    expect(rows()).toHaveLength(0);
    for (const age of [18, 21, 22, 40]) expect((await send(adult({ birthDate: born(age), parentPhone: '0529999999' }))).status, String(age)).toBe(200);
    expect(rows().map((r) => r.parent_phone)).toEqual([null, null, null, null]);
  });
  it('the birthday itself counts, by the day in Israel', () => {
    const on = (day: string) => readU21Contact({ fullName: 'Amit', phone: '0501112222', birthDate: '2008-12-28' }, new Date(day)).errors;
    expect(on('2026-12-27T21:59:00Z')).toEqual({ parentPhone: 'required' });
    expect(on('2026-12-27T22:01:00Z')).toBeNull();
  });
  it('under 16: said, and nothing is kept', async () => {
    const r = await send(minor({ birthDate: born(15) }));
    expect(r.status).toBe(400);
    expect((await r.json()).errors).toEqual({ birthDate: 'under_16' });
    expect(rows()).toHaveLength(0);
  });
  it.each([
    [{}, { fullName: 'required', phone: 'required', birthDate: 'required' }],
    [{ fullName: 'x', phone: '12', birthDate: '2010-02-31' }, { fullName: 'invalid', phone: 'invalid', birthDate: 'invalid' }],
    [{ fullName: ['a'], phone: 5, birthDate: true }, { fullName: 'required', phone: 'required', birthDate: 'required' }],
    [{ fullName: 'a'.repeat(81), phone: '0501112222', birthDate: '1890-01-01' }, { fullName: 'invalid', birthDate: 'invalid' }],
  ])('%j is refused field by field', async (body, errors) => {
    const r = await send(body);
    expect(r.status).toBe(400);
    expect((await r.json()).errors).toEqual(errors);
    expect(rows()).toHaveLength(0);
  });
  it('a name is counted as the table counts it: one emoji is one, and 80 are 80', () => {
    const wrong = (fullName: string) => readU21Contact({ fullName, phone: '0501112222', birthDate: born(19) }).errors;
    expect(wrong('\u{1F600}')).toEqual({ fullName: 'invalid' });
    expect(wrong('\u{1F600}'.repeat(2))).toBeNull();
    expect(wrong('\u{1F600}'.repeat(80))).toBeNull();
    expect(wrong('\u{1F600}'.repeat(81))).toEqual({ fullName: 'invalid' });
  });
  it('one number, however it is written', () => {
    for (const x of ['050-1112222', '+972501112222', '972 50 111 2222', '501112222', '\u200E0501112222', '+972 (0)50-1112222']) expect(contactPhone(x), x).toBe('0501112222');
    expect(contactPhone('+44 20 7946 0000')).toBe('+442079460000');
    expect(contactPhone('hello')).toBeNull();
  });
});

describe('POST: sent twice, too often, or not saved', () => {
  it('a double tap is one request, and is answered the same', async () => {
    const body = minor();
    const answers = await Promise.all([send(body), send({ ...body, fullName: ' noga  example ' })]);
    expect(await Promise.all(answers.map((r) => r.json()))).toEqual([{ ok: true, status: 'received' }, { ok: true, status: 'received' }]);
    expect(rows()).toHaveLength(1);
  });
  it('a corrected number, and somebody who asks again after the call, are new requests', async () => {
    const body = minor();
    await send(body); await send({ ...body, parentPhone: '0528888888' });
    expect(rows()).toHaveLength(2);
    rows().forEach((r) => { r.status = 'contacted'; });
    await send(body);
    expect(rows()).toHaveLength(3);
  });
  it('10 a minute for an address, 5 an hour for an address and a number together', async () => {
    const from = [];
    for (let i = 0; i < 11; i += 1) from.push((await send(adult(), '9.9.9.9')).status);
    expect(from).toEqual([...Array(10).fill(200), 429]);
    const same = phone(); const codes = [];
    for (let i = 0; i < 6; i += 1) codes.push((await send(adult({ phone: same, fullName: `Amit ${i}` }), '9.9.8.1')).status);
    expect(codes).toEqual([...Array(5).fill(200), 429]);
    expect((await send(adult({ phone: same, fullName: 'Amit Other' }), '9.9.8.2')).status, 'from elsewhere the number is not blocked').toBe(200);
  });
  it('sends that were not kept do not count against the number', async () => {
    const body = adult();
    for (const code of ['23514', 'ABORT_ERR', '57014']) {
      failing = { op: 'insert', error: { code, message: 'x' } };
      for (let i = 0; i < 3; i += 1) expect((await send(body, '9.9.7.1')).status).not.toBe(429);
    }
    failing = null;
    expect((await send(body, '9.9.7.1')).status).toBe(200);
  });
  it('a script that fills the hidden field is thanked and not kept', async () => {
    expect((await send(minor({ website: 'x' }))).status).toBe(200);
    expect(rows()).toHaveLength(0);
  });
  it.each([
    ['23514', 500, 'not_saved', '23514'], ['ABORT_ERR', 504, 'no_answer', 'not saved: '],
  ])('%s: never "received", and nothing typed is in the answer or the log', async (code, status, word, said) => {
    const body = minor();
    failing = { op: 'insert', error: { code, message: `bad row ${body.fullName}`, details: `Failing row contains (${body.phone}, ${body.birthDate})` } };
    const r = await send(body);
    const answer = await r.text();
    expect(r.status).toBe(status);
    expect(JSON.parse(answer)).toEqual({ error: word, code: word });
    expect(logged.join('\n')).toContain(said);
    for (const typed of [body.fullName, body.phone, body.birthDate, body.parentPhone]) expect(answer + logged.join('\n')).not.toContain(typed);
  });
  it('the draft was not run: 503, not sent', async () => {
    setUp(false); turn('u21_contact_only');
    const r = await send(minor());
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: 'unavailable' });
    expect((await list()).status).toBe(503);
  });
  it('a body that is not an object is refused', async () => {
    for (const b of [null, [], 'x']) expect((await send(b)).status).toBe(400);
  });
});

describe('the limit all servers share', () => {
  const C = 'onboarding_events';
  const HOUR = 3_600_000;
  const counted = () => mem.tables[C];
  type Post = typeof POST;
  /** A server of its own: the same database, and a memory that starts empty. */
  const server = async (): Promise<Post> => { vi.resetModules(); return (await import('@/app/api/u21/contact/route')).POST; };
  const to = async (post: Post, body: unknown, from: string) => {
    const r = await post(new Request('https://x/api/u21/contact', { method: 'POST', headers: { 'x-forwarded-for': from }, body: JSON.stringify(body) }));
    return { status: r.status, code: (await r.json()).code };
  };
  const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it('two servers count together, and a new one does not start from zero; it ends after an hour', async () => {
    const [a, b] = [await server(), await server()];
    const same = phone(); let i = 0;
    const next = (post: Post, from = '10.1.1.1') => to(post, adult({ phone: same, fullName: `Amit ${'abcdefghijkl'[i++]}` }), from);
    for (const post of [a, b, a, b, a]) expect((await next(post)).status).toBe(200);
    for (const post of [a, b, await server()]) expect(await next(post)).toEqual({ status: 429, code: 'too_many' });
    expect(rows()).toHaveLength(U21_CONTACT_LIMITS.numberOnNetworkHour);
    expect(counted(), 'a refused try does not make the wait longer').toHaveLength(5);
    expect((await next(b, '10.1.1.2')).status, 'the number is not blocked from elsewhere').toBe(200);
    pass(HOUR - 1000);
    expect((await next(b)).status).toBe(429);
    pass(2000);
    expect((await next(b)).status).toBe(200);
  });
  it('one network with many numbers: 40 an hour over all servers, and then it ends', async () => {
    const all = [await server(), await server()];
    for (let i = 0; i < U21_CONTACT_LIMITS.networkHour; i += 1) {
      if (i % 10 === 0) pass(61_000); // the minute's limit of one server is another thing
      expect((await to(all[i % 2], adult(), '10.2.2.2')).status).toBe(200);
    }
    pass(61_000);
    for (const post of all) expect((await to(post, adult(), '10.2.2.2')).status).toBe(429);
    expect((await to(all[0], adult(), '10.2.2.3')).status).toBe(200);
    pass(HOUR);
    expect((await to(all[1], adult(), '10.2.2.2')).status).toBe(200);
  });
  it('many at the same moment on two servers: never more than the limit', async () => {
    const all = [await server(), await server()]; const same = phone();
    const got = await Promise.all(Array.from({ length: 12 }, (_, i) => to(all[i % 2], adult({ phone: same, fullName: `Amit ${'abcdefghijkl'[i]}` }), '10.3.3.3')));
    expect(got.filter((r) => r.status === 200).length).toBeLessThanOrEqual(5);
    expect(rows().length).toBeLessThanOrEqual(5);
    expect(counted()).toHaveLength(rows().length);
    pass(1000);
    if (rows().length < 5) expect((await to(all[0], adult({ phone: same, fullName: 'Amit z' }), '10.3.3.3')).status, 'whoever was refused may try again').toBe(200);
  });
  it('only keyed hashes are kept: no number, no address, no name, no date; the nightly job deletes them after two days', async () => {
    const post = await server(); const body = minor();
    await to(post, body, '10.4.4.4');
    expect(counted()).toHaveLength(1);
    expect(counted()[0]).toMatchObject({ step: 'u21_contact_asked', meta: { net: expect.stringMatching(/^[\w-]{43}$/), pair: expect.stringMatching(/^[\w-]{43}$/) } });
    expect(Object.keys(counted()[0].meta)).toEqual(['net', 'pair']);
    expect(JSON.stringify(counted())).not.toMatch(new RegExp(`${body.phone}|${body.phone.slice(1)}|10\\.4\\.4\\.4|Noga|${body.birthDate}|${body.parentPhone}`));
    const was = counted()[0].meta;
    vi.stubEnv('ENCRYPTION_KEY', 'z'.repeat(64));
    await to(post, { ...body, fullName: 'Noga Other' }, '10.4.4.4');
    expect(counted()[1].meta.pair, 'the key is what hides the number').not.toBe(was.pair);
    pass(47 * HOUR); await eraseJoinAnswers(mem.client);
    expect(counted()).toHaveLength(2);
    pass(2 * HOUR); await eraseJoinAnswers(mem.client);
    expect(counted()).toHaveLength(0);
    expect(rows(), 'the requests themselves stay').toHaveLength(2);
  });
  it.each(['select', 'insert'])('it cannot be counted (%s): 503, nothing is kept, and it is not held against them afterwards', async (op) => {
    const post = await server(); const body = minor();
    countFails = op;
    for (let i = 0; i < 7; i += 1) expect(await to(post, body, '10.5.5.5')).toEqual({ status: 503, code: 'unavailable' });
    expect(rows()).toHaveLength(0);
    expect(logged.join()).toContain('57014');
    expect(logged.join()).not.toContain(body.phone);
    countFails = null;
    expect((await to(post, body, '10.5.5.5')).status).toBe(200);
  });
  it.each(['', 'short'])('no usable key (%j): 503, never let through', async (key) => {
    vi.stubEnv('ENCRYPTION_KEY', key);
    expect(await to(await server(), minor(), '10.6.6.6')).toEqual({ status: 503, code: 'unavailable' });
    expect([rows(), counted()]).toEqual([[], []]);
  });
  it('a send that was not saved leaves the shared count too', async () => {
    const post = await server(); const body = adult();
    failing = { op: 'insert', error: { code: '57014', message: 'x' } };
    for (let i = 0; i < 6; i += 1) expect((await to(post, body, '10.7.7.7')).status).toBe(500);
    expect(counted()).toHaveLength(0);
    failing = null;
    expect((await to(post, body, '10.7.7.7')).status).toBe(200);
  });
  it('the switch is off: nothing is counted', async () => {
    mem.tables.feature_enablements.length = 0;
    expect((await to(await server(), minor(), '10.8.8.8')).status).toBe(404);
    expect(mem.log.some((q) => q.table === C)).toBe(false);
  });
});

describe('who may read, mark and erase', () => {
  const REFUSED: Array<[string, Row]> = [
    ['a runner', { athleteId: 'r', role: 'runner', roles: ['runner'], isStaff: false }],
    ['a core runner', { athleteId: 'r', role: 'core_runner', roles: ['core_runner'], isStaff: false, isCoreRunner: true }],
    ['a pack leader', { athleteId: 'lead', role: 'runner', roles: ['runner'], isStaff: false }],
    ['a coach', { athleteId: 'c', role: 'coach', roles: ['coach'], isStaff: true }],
    ['a coach who approves members', { athleteId: 'c', role: 'coach', roles: ['coach'], isStaff: true, canApprove: true }],
    ['the youth coach', { athleteId: 'yc', role: 'coach', roles: ['coach'], isStaff: true }],
    ['an academy coach', { athleteId: 'ac', role: 'academy_coach', roles: ['academy_coach'], isStaff: true }],
    ['an academy manager', { athleteId: 'am', role: 'academy_manager', roles: ['academy_manager'], isStaff: true }],
    ['a youth', { athleteId: 'y1', role: 'u21', roles: ['u21'], isStaff: false }],
    ['a youth with an admin role', { athleteId: 'y1', role: 'admin', roles: ['admin'], isStaff: true }],
    ['an admin viewing as another admin', { ...ADMIN, viewingAsBy: 'x@example.test' }],
  ];
  beforeEach(() => {
    mem.tables.athletes.push({ id: 'y1', is_youth: true, group_id: 'yg', status: 'active' });
    mem.tables.pack_leaders.push({ pack_id: 'yg', athlete_id: 'yc' }, { pack_id: 'p1', athlete_id: 'lead' });
  });
  it.each(REFUSED)('%s: 403 on all three, and no row is read', async (_who, caller) => {
    await send(minor());
    const id = String(rows()[0].id);
    mem.log.length = 0;
    h.caller = { isSuperUser: false, ...caller };
    for (const r of [await GET(new Request('https://x')), await mark(id, { status: 'contacted' }), await erase(id)]) {
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: 'forbidden', code: 'forbidden' });
    }
    expect(mem.log.some((q) => q.table === T)).toBe(false);
    expect(rows()[0].status).toBe('open');
  });
  it('no session: what the session check says', async () => {
    h.denied = Response.json({ error: 'unauthorized' }, { status: 401 });
    expect((await list()).status).toBe(401);
  });
  it('an admin whose youth mark was not read is refused', async () => {
    h.client = { from: (t: string) => (t === 'athletes' ? { select: () => ({ eq: () => ({ limit: async () => ({ data: null, error: { code: '57014', message: 'slow' } }), then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'slow' } }).then(ok) }) }) } : (mem.client as unknown as { from: (t: string) => unknown }).from(t)) };
    expect((await list()).status).toBe(403);
  });
  it.each([
    ['an admin', ADMIN], ['an admin by an extra role', { ...ADMIN, role: 'coach', roles: ['coach', 'admin'] }], ['the super user', { athleteId: null, role: '', roles: [], isStaff: true, isSuperUser: true }],
  ])('%s reads them, kept in no cache', async (_who, caller) => {
    const body = minor(); await send(body);
    h.caller = caller;
    const r = await list();
    expect(r.status).toBe(200);
    expect(r.cache).toBe('private, no-store');
    expect(r.body).toEqual({ more: false, canMark: true, items: [{ id: expect.any(String), fullName: body.fullName, phone: body.phone, birthDate: body.birthDate, age: 16, parentPhone: body.parentPhone, status: 'open', createdAt: expect.any(String), statusAt: null }] });
  });
});

/** Nothing deletes these rows by itself: a person does, one at a time. */
describe('deleting one row by hand', () => {
  const everywhere = () => JSON.stringify(mem.tables);
  const listed = async () => (await Promise.all(['open', 'contacted', 'not_relevant'].map((s) => list(`?status=${s}`)))).flatMap((r) => r.body.items.map((i: Row) => i.id));

  it.each([
    ['an admin', ADMIN], ['an admin by an extra role', { ...ADMIN, role: 'coach', roles: ['coach', 'admin'] }], ['the super user', { athleteId: null, role: '', roles: [], isStaff: true, isSuperUser: true }],
  ])('%s deletes it, whatever its mark, and it is really gone: from the table, from every list, and kept nowhere else', async (_who, caller) => {
    h.caller = caller;
    for (const status of ['open', 'contacted', 'not_relevant']) {
      const gone = minor(); const other = adult();
      await send(gone); await send(other);
      const id = String(rows().find((r) => r.phone === gone.phone)!.id);
      if (status !== 'open') expect((await mark(id, { status })).status).toBe(200);
      expect(await listed()).toContain(id);
      mem.log.length = 0;
      const r = await erase(id);
      expect([r.status, await r.json(), r.headers.get('cache-control')]).toEqual([200, { ok: true }, 'private, no-store']);
      expect(mem.log.filter((q) => q.op !== 'select').map((q) => `${q.op} ${q.table}`)).toEqual([`delete ${T}`]); // no copy, no record
      expect(everywhere()).not.toContain(gone.phone);
      expect(await listed()).not.toContain(id);
      expect(everywhere()).toContain(other.phone);
    }
  });
  it('no session: refused, and the row stays', async () => {
    await send(minor());
    h.denied = Response.json({ error: 'unauthorized' }, { status: 401 });
    expect((await erase(String(rows()[0].id))).status).toBe(401);
    expect(rows()).toHaveLength(1);
  });
  it('a delete that failed is said and never "ok": the row is still there and listed, the log has no detail of it, and trying again works', async () => {
    const body = minor(); await send(body);
    const id = String(rows()[0].id);
    failing = { op: 'delete', error: { code: '57014', message: `slow: ${body.phone}`, details: String(body.fullName) } };
    const r = await erase(id);
    expect([r.status, await r.json()]).toEqual([500, { error: 'not_erased', code: 'not_erased' }]);
    expect(await listed()).toEqual([id]);
    expect(logged.join()).toContain('57014');
    expect(logged.join()).not.toMatch(new RegExp(`${body.phone}|${body.fullName}`));
    failing = null;
    expect((await erase(id)).status).toBe(200);
    expect(rows()).toHaveLength(0);
  });
});

describe('the staff\'s mark', () => {
  it('contacted, not relevant, open again: the status and its time, and no other table', async () => {
    await send(adult());
    const id = String(rows()[0].id); const before = { ...rows()[0] };
    mem.log.length = 0;
    for (const status of ['contacted', 'not_relevant', 'open']) {
      const r = await mark(id, { status });
      expect(r.status).toBe(200);
      expect((await r.json()).item).toMatchObject({ id, status, statusAt: expect.any(String) });
      expect((await list(`?status=${status}`)).body.items).toHaveLength(1);
    }
    expect({ ...rows()[0], status_at: null }).toEqual(before);
    expect([...new Set(mem.log.filter((q) => q.op !== 'select').map((q) => `${q.op} ${q.table}`))]).toEqual([`update ${T}`]);
  });
  it.each([{ status: 'accepted' }, { status: 'approved' }, { status: 'contacted', phone: '0500000000' }, {}, [], null, { phone: '0500000000' }])('%j is not a mark', async (body) => {
    await send(adult());
    expect((await mark(String(rows()[0].id), body)).status).toBe(400);
    expect(rows()[0].status).toBe('open');
  });
  it('opened again while the same details wait: 409, and both stay as they were', async () => {
    const body = adult(); await send(body);
    const id = String(rows()[0].id);
    await mark(id, { status: 'contacted' }); await send(body);
    expect((await mark(id, { status: 'open' })).status).toBe(409);
    expect(rows().map((r) => r.status)).toEqual(['contacted', 'open']);
  });
  it('erases one, and only that one; asked again it is not there', async () => {
    await send(adult()); await send(minor());
    const id = String(rows()[0].id);
    expect((await erase(id)).status).toBe(200);
    expect(rows().map((r) => r.full_name)).toEqual(['Noga Example']);
    expect((await erase(id)).status).toBe(404);
    expect((await erase('all')).status).toBe(404);
    expect((await mark(id, { status: 'open' })).status).toBe(404);
  });
  it('not erased, not read: said, never an empty list', async () => {
    await send(adult());
    failing = { op: 'delete', error: { code: '57014', message: 'slow' } };
    expect((await erase(String(rows()[0].id))).status).toBe(500);
    failing = { op: 'select', error: { code: '57014', message: 'slow' } };
    const r = await list();
    expect(r.status).toBe(500);
    expect(r.body.items).toBeUndefined();
    expect((await list('?status=x')).status).toBe(400);
  });
});

it('the draft: its columns are the ones read, and nobody but the server reaches the table', () => {
  const sql = readFileSync('supabase/drafts/u21_contact_requests.NOT-RUN.sql', 'utf8');
  const table = sql.slice(sql.indexOf('CREATE TABLE'), sql.indexOf('\n);'));
  expect([...table.matchAll(/^ {2}(\w+) /gm)].map((m) => m[1])).toEqual(COLUMNS);
  expect(sql).toContain("WHERE status = 'open';");
  expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
  expect(sql).toContain('REVOKE ALL ON TABLE u21_contact_requests FROM anon, authenticated;');
  expect(sql).not.toMatch(/CREATE POLICY|REFERENCES/);
});
