import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** The club's sponsors (item 138): an admin's list, and what a member is given of it. Invented names; storage is a fake. */
type Row = Record<string, any>;
const h = vi.hoisted(() => ({ client: null as any, caller: {} as Record<string, unknown> }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.client }));
vi.mock('@/lib/auth/self-or-staff', () => {
  const resolveVerifiedCaller = async () => ({ denied: null, caller: h.caller });
  return { resolveVerifiedCaller, requireStaffCaller: resolveVerifiedCaller };
});
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => true }));

import { GET as LIST, POST as ADD } from '@/app/api/admin/sponsors/route';
import { PATCH } from '@/app/api/admin/sponsors/[id]/route';
import { POST as LOGO } from '@/app/api/admin/sponsors/logo/route';
import { GET as MINE } from '@/app/api/sponsors/benefits/route';
import { GET as CARDS } from '@/app/api/sponsors/route';
import { GET as STAFF_LIST } from '@/app/api/sponsors/manage/route';
import { DELETE as STAFF_DELETE, PATCH as STAFF_PATCH } from '@/app/api/sponsors/manage/[id]/route';
import { MAX_BENEFIT } from '@/lib/sponsors/club';
import { audiencesOf, NEW_MEMBER_DAYS } from '@/lib/sponsors/club-audience';

const OLD = ['id', 'name', 'tagline', 'logo_url', 'link', 'placement', 'event_id', 'active_from', 'active_until', 'sort_order', 'created_by', 'created_at', 'updated_at'];
const NEW = ['kind', 'is_open', 'signed', 'logo_path', 'updated_by'];
const PERSON = ['id', 'name', 'status', 'approved', 'removed_at', 'role', 'is_core_runner', 'is_academy', 'group_id', 'birth_date', 'is_youth', 'approved_at', 'created_at'];
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1];
const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString();
let mem: ReturnType<typeof createMemoryDb>; let failing: string | null; let stored: Map<string, { bytes: number[]; mime: string; size?: number }>; let noBucket: boolean;
/** What somebody else does right before the first update of a sponsor's row reaches the database. */
let meanwhile: (() => void) | null;

function setUp(o: { draft?: boolean; table?: boolean } = {}) {
  const draft = o.draft ?? true;
  mem = createMemoryDb({
    schema: {
      ...(o.table === false ? {} : { sponsors: draft ? [...OLD, ...NEW] : OLD }), ...(draft && o.table !== false ? { sponsor_benefits: ['id', 'created_at', 'sponsor_id', 'audience', 'body'] } : {}),
      athletes: PERSON, groups: ['id', 'name'], events: ['id'], club_perks: ['id', 'sponsor_name', 'tier', 'active'], feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'created_at', 'updated_at', 'updated_by'],
    },
    unique: { sponsors: [['id']], sponsor_benefits: [['sponsor_id', 'audience']] },
    fail: (q) => (q.table === failing ? { code: '57014', message: 'slow' } : null),
    wait: (q) => { if (q.table === 'sponsors' && q.op === 'update' && meanwhile) { const go = meanwhile; meanwhile = null; go(); } return null; },
  });
  for (const feature of ['club_sponsors', 'club_sponsor_benefits', 'native_sponsors']) mem.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled: true });
  mem.tables.athletes.push({ id: 'boss', name: 'Boss', status: 'active' });
  mem.tables.groups.push({ id: 'g2', name: 'Group B' }, { id: 'gx', name: 'Walkers' });
  const gone = { data: null, error: { message: 'Bucket not found' } };
  h.client = Object.assign(Object.create(mem.client as object), { from: (t: string) => (mem.client as any).from(t), storage: { from: () => ({
    createSignedUploadUrl: async (p: string) => (noBucket ? gone : { data: { signedUrl: `https://store/put/${p}` }, error: null }),
    createSignedUrl: async (p: string) => (noBucket ? gone : stored.has(p) ? { data: { signedUrl: `https://store/get/${p}` }, error: null } : { data: null, error: { message: 'Object not found' } }),
    createSignedUrls: async (ps: string[]) => (noBucket ? gone : { data: ps.map((path) => ({ path, signedUrl: stored.has(path) ? `https://store/get/${path}` : null, error: null })), error: null }),
  }) } });
}
beforeEach(() => {
  vi.restoreAllMocks(); failing = null; stored = new Map(); noBucket = false; meanwhile = null; setUp();
  h.caller = { athleteId: 'boss', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string) => {
    const s = stored.get(url.replace('https://store/get/', '')); if (!s) throw new Error(`a call to the network: ${url}`);
    return new Response(new Uint8Array(s.bytes), { status: 206, headers: { 'content-type': s.mime, 'content-range': `bytes 0-8/${s.size ?? s.bytes.length}` } });
  });
});

const out = async (r: Response) => ({ status: r.status, body: r.status === 204 ? null : await r.json() });
const req = (body: unknown, method = 'POST') => new Request('https://x', { method, body: JSON.stringify(body) });
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const list = async () => out(await LIST(new Request('https://x')));
const add = async (body: unknown) => out(await ADD(req(body)));
const patch = async (id: string, body: unknown) => out(await PATCH(req(body, 'PATCH'), at(id)));
const mine = async () => out(await MINE(new Request('https://x')));
const ALL = { core: 'for core', packs: 'for packs', academy: 'for academy', new: 'for new' };
/** A member of the club for years, unless said otherwise, and the one who asks from here on. */
function member(over: Row = {}) {
  mem.tables.athletes.push({ id: 'me', name: 'Member', status: 'active', approved: true, removed_at: null, role: 'runner', is_core_runner: false, is_academy: false, group_id: null, birth_date: '1985-01-01', is_youth: false, approved_at: day(900), created_at: day(901), ...over });
  h.caller = { athleteId: 'me', role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false };
}

describe('an admin alone', () => {
  const every = () => Promise.all([list(), add({ name: 'a' }), patch(ID(1), { open: true }), LOGO(req({ name: 'a.png', size: 5 })).then(out)]);
  it.each([['a coach', { role: 'coach', roles: ['coach'], isStaff: true }], ['a member', { role: 'runner', roles: ['runner'], isStaff: false }]])('%s: 403 everywhere, nothing written', async (_n, who) => {
    h.caller = { athleteId: 'x', isSuperUser: false, ...who };
    for (const r of await every()) expect(r.status).toBe(403);
    expect(mem.tables.sponsors).toEqual([]);
  });
  it('viewing as somebody: no write; off: 404; the switch not read: 503', async () => {
    h.caller = { ...h.caller, viewingAsBy: 'boss' };
    for (const r of (await every()).slice(1)) expect(r).toMatchObject({ status: 403, body: { code: 'view_as_read_only' } });
    delete h.caller.viewingAsBy; mem.tables.feature_enablements.length = 0;
    for (const r of await every()) expect(r.status).toBe(404);
    failing = 'feature_enablements';
    for (const r of await every()) expect(r.status).toBe(503);
  });
});

describe('the list', () => {
  it('a name is enough: closed, not signed, last; then opened and closed by the same small call', async () => {
    const one = (await add({ name: '  Blue   Shoes ' })).body.sponsor;
    expect(one).toMatchObject({ name: 'Blue Shoes', kind: null, open: false, signed: false, sortOrder: 1, logoUrl: null, benefits: { core: '', packs: '', academy: '', new: '' }, updatedBy: 'Boss', inPerks: false });
    await add({ name: 'Green Bar', kind: 'gear', open: true, signed: true, benefits: ALL });
    const all = (await list()).body.sponsors;
    expect(all.map((s: Row) => [s.name, s.open, s.sortOrder])).toEqual([['Blue Shoes', false, 1], ['Green Bar', true, 2]]); expect(all[1].benefits).toEqual(ALL);
    expect((await patch(one.id, { open: true })).body.sponsor.open).toBe(true); expect((await patch(one.id, { open: false })).body.sponsor.open).toBe(false);
  });
  it('an edit changes what is in it and leaves the rest', async () => {
    const { id } = (await add({ name: 'Blue Shoes', kind: 'gear', signed: true, benefits: ALL })).body.sponsor;
    expect((await patch(id, { benefits: { packs: ' other ', new: '' }, kind: null })).body.sponsor).toMatchObject({ name: 'Blue Shoes', kind: null, signed: true, benefits: { core: 'for core', packs: 'other', academy: 'for academy', new: '' } });
  });
  it('sent twice with one id: one sponsor', async () => {
    await add({ id: ID(7), name: 'Blue Shoes' }); expect((await add({ id: ID(7), name: 'Blue Shoes', benefits: { core: 'x' } })).body.sponsor.benefits.core).toBe('x');
    expect(mem.tables.sponsors).toHaveLength(1);
  });
  it.each([[{}, ['name']], [{ name: ' ' }, ['name']], [{ name: 'a', kind: 'money', open: 'yes', signed: 1, sortOrder: 1.5, logo: '../x.png' }, ['kind', 'open', 'signed', 'sortOrder', 'logo']],
    [{ name: 'a', benefits: { coaches: 'x', core: 'x'.repeat(MAX_BENEFIT + 1) } }, ['benefits.coaches', 'benefits.core']], [{ name: 'a', benefits: [] }, ['benefits']], [{ name: 'a', id: 'x' }, ['id']]])('a bad field is named: %o', async (body, fields) => {
    expect(await add(body)).toMatchObject({ status: 400, body: { fields } }); expect(mem.tables.sponsors).toEqual([]);
  });
  it('nothing to change: 400; nobody by that id: 404', async () => {
    expect((await patch(ID(1), {})).status).toBe(400); expect((await patch(ID(1), { open: true })).status).toBe(404); expect((await patch('x', { open: true })).status).toBe(404); expect(mem.tables.sponsor_benefits).toEqual([]);
  });
  it('says when members already have it in the benefits page', async () => {
    mem.tables.club_perks.push({ id: 'p', sponsor_name: 'BLUE-SHOES', tier: 'all', active: true });
    expect((await add({ name: 'Blue Shoes' })).body.sponsor.inPerks).toBe(true);
  });
});

const READ = '2026-12-27T07:36:00.123456+00:00';
const LATER = '2026-12-27T07:36:00.123999+00:00';
/** One saved sponsor, last saved at READ. */
async function saved(over: Row = {}) {
  const { id } = (await add({ name: 'Blue Shoes', kind: 'gear', benefits: ALL, ...over })).body.sponsor as { id: string };
  const row = mem.tables.sponsors.find((s) => s.id === id)!; row.updated_at = READ; mem.log.length = 0;
  return { id, row, text: (who: string) => mem.tables.sponsor_benefits.find((t) => t.sponsor_id === id && t.audience === who)!.body as string };
}
const writes = () => mem.log.filter((q) => q.op !== 'select').map((q) => [q.table, q.op, q.filters.join('&')]);

// These pass on the commit before `ifUpdatedAt` too: the website's page sends none.
describe('a save that does not say what it read', () => {
  it('goes over whatever is there, by the same writes in the same order', async () => {
    const { id, row, text } = await saved();
    meanwhile = () => { row.name = 'Theirs'; row.updated_at = LATER; };
    const r = await patch(id, { name: 'Mine', open: true, benefits: { core: 'mine' } });
    expect(r).toMatchObject({ status: 200, body: { sponsor: { name: 'Mine', open: true, benefits: { ...ALL, core: 'mine' } } } });
    expect(Object.keys(r.body)).toEqual(['sponsor']); expect(text('core')).toBe('mine');
    expect(writes()).toEqual([['sponsor_benefits', 'upsert', ''], ['sponsors', 'update', `id=eq.${id}&placement=eq.club`]]);
  });
  it.each<[string, Row]>([['a name', { name: 'Mine' }], ['the switch', { open: true }], ['only a text', { benefits: { core: 'mine' } }], ['the logo', { logo: null }]])('%s: updatedAt is another one after it', async (_n, body) => {
    const { id, row } = await saved(); const r = await patch(id, body);
    expect(r.status).toBe(200); expect(r.body.sponsor.updatedAt).not.toBe(READ); expect(row.updated_at).toBe(r.body.sponsor.updatedAt);
  });
});

describe('a save over the version that was read', () => {
  it.each<[string, Row]>([['a name', { name: 'Mine' }], ['the switch', { open: true }], ['a text', { benefits: { core: 'mine' } }], ['all of them', { name: 'Mine', open: true, benefits: { core: 'mine' } }]])('%s: saved, and what comes back is the next version', async (_n, body) => {
    const { id, row } = await saved(); const r = await patch(id, { ...body, ifUpdatedAt: READ });
    expect(r).toMatchObject({ status: 200, body: { sponsor: { ...body, benefits: { ...ALL, ...body.benefits } } } });
    expect(r.body.sponsor.updatedAt).not.toBe(READ); expect(row.updated_at).toBe(r.body.sponsor.updatedAt);
    expect((await patch(id, { signed: true, ifUpdatedAt: r.body.sponsor.updatedAt })).status).toBe(200);
    expect((await patch(id, { name: 'Late', ifUpdatedAt: READ })).status).toBe(409);
  });
  it.each<[string, Row]>([['a name', { name: 'Mine' }], ['the switch', { open: true }], ['a text', { benefits: { core: 'mine' } }], ['all of them', { name: 'Mine', open: true, benefits: { core: 'mine' } }]])('%s, changed right before the write: 409 with what is saved, nothing written', async (_n, body) => {
    const { id, row, text } = await saved();
    meanwhile = () => { row.kind = 'benefit'; row.updated_at = LATER; };
    const r = await patch(id, { ...body, ifUpdatedAt: READ });
    expect(r).toMatchObject({ status: 409, body: { error: 'changed', code: 'changed', sponsor: { id, name: 'Blue Shoes', kind: 'benefit', open: false, benefits: ALL, updatedAt: LATER } } });
    expect(row).toMatchObject({ name: 'Blue Shoes', is_open: false, updated_at: LATER }); expect(text('core')).toBe('for core');
    expect(writes()).toEqual([['sponsors', 'update', `id=eq.${id}&placement=eq.club&updated_at=eq.${READ}`]]);
  });
  it('two at once over one version: one is saved, the other is told', async () => {
    const { id, text } = await saved();
    const both = await Promise.all([patch(id, { benefits: { core: 'one' }, ifUpdatedAt: READ }), patch(id, { benefits: { core: 'two' }, ifUpdatedAt: READ })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(text('core')).toBe(both[0].status === 200 ? 'one' : 'two');
  });
  it('the texts do not go in: 503, not opened, and the version is spent', async () => {
    const { id, row } = await saved(); mem.tables.sponsor_benefits.length = 0; failing = 'sponsor_benefits';
    expect((await patch(id, { open: true, benefits: { core: 'mine' }, ifUpdatedAt: READ })).status).toBe(503);
    failing = null; expect(row.is_open).toBe(false); expect((await patch(id, { open: true, ifUpdatedAt: READ })).status).toBe(409);
  });
  it('gone right before the write: 404', async () => {
    const { id } = await saved(); meanwhile = () => { mem.tables.sponsors.length = 0; };
    expect(await patch(id, { name: 'Mine', ifUpdatedAt: READ })).toMatchObject({ status: 404, body: { code: 'not_found' } });
  });
  it.each([null, '', 'yesterday', 5, '2026-13-40T07:36:00Z', '2026-12-27'])('%o is no version: 400, nothing written', async (ifUpdatedAt) => {
    const { id } = await saved(); expect(await patch(id, { name: 'Mine', ifUpdatedAt })).toMatchObject({ status: 400, body: { fields: ['ifUpdatedAt'] } }); expect(writes()).toEqual([]);
  });
  it('a version and nothing to change: 400', async () => { const { id } = await saved(); expect((await patch(id, { ifUpdatedAt: READ })).status).toBe(400); });
});

describe('a logo', () => {
  const send = async (name = 'Logo.PNG') => out(await LOGO(req({ name, size: 9 })));
  it('is sent to storage, looked at when the sponsor is saved, and shown by a link', async () => {
    const { body } = await send(); expect(body.contentType).toBe('image/png'); expect(body.logo).toMatch(/^[0-9a-f-]{36}\.png$/);
    expect(await add({ name: 'a', logo: body.logo })).toMatchObject({ status: 409, body: { code: 'not_uploaded' } }); expect(mem.tables.sponsors).toEqual([]);
    stored.set(body.logo, { bytes: PNG, mime: 'image/png' });
    expect((await add({ name: 'a', logo: body.logo })).body.sponsor.logoUrl).toBe(`https://store/get/${body.logo}`);
  });
  it.each([[{ bytes: [60, 104, 116, 109, 108], mime: 'image/png' }, 'bad_content'], [{ bytes: PNG, mime: 'text/html' }, 'bad_content'], [{ bytes: PNG, mime: 'image/png', size: 6e6 }, 'too_big']])('%o: %s, the old one stays', async (file, code) => {
    const { id } = (await add({ name: 'a' })).body.sponsor; const { body } = await send(); stored.set(body.logo, file);
    expect(await patch(id, { logo: body.logo })).toMatchObject({ status: 422, body: { code } }); expect(mem.tables.sponsors[0].logo_path ?? null).toBeNull();
  });
  it('another type: no address', async () => { expect((await send('a.svg')).status).toBe(415); });
});

describe('what a member is given', () => {
  const give = async (over: Row = {}) => (await add({ name: 'Blue Shoes', kind: 'gear', open: true, signed: true, benefits: ALL, ...over })).body.sponsor as Row;
  it.each([
    ['pack 2', { group_id: 'g2' }, ['for packs']], ['core', { is_core_runner: true }, ['for core']], ['core in a pack', { is_core_runner: true, group_id: 'g2' }, ['for core', 'for packs']],
    ['academy', { is_academy: true }, ['for academy']], ['academy and core', { is_academy: true, is_core_runner: true, group_id: 'g2' }, ['for core', 'for academy']], ['academy with a pack to run with', { is_academy: true, group_id: 'g2' }, ['for academy']],
    ['joined this month', { approved_at: day(5), created_at: day(6) }, ['for new']], ['joined long ago', { approved_at: day(NEW_MEMBER_DAYS + 3), created_at: day(NEW_MEMBER_DAYS + 4) }, null], ['approved again after years', { approved_at: day(2) }, null],
    ['another group', { group_id: 'gx' }, null], ['no group', {}, null],
    ['waits to be approved', { status: 'pending', approved: false, group_id: 'g2', created_at: day(1), approved_at: null }, null], ['left', { status: 'removed', group_id: 'g2' }, null],
    ['under 21 by the date', { birth_date: day(365 * 20).slice(0, 10), group_id: 'g2', is_core_runner: true }, null], ['no birth date and no mark', { birth_date: null, is_youth: null, group_id: 'g2', is_core_runner: true }, null], ['no birth date, the mark says no', { birth_date: null, group_id: 'g2' }, null], ['marked as youth', { is_youth: true, birth_date: null, group_id: 'g2' }, null],
  ])('%s: only their own', async (_n, over, texts) => {
    const { id } = await give(); member(over);
    const r = await mine(); expect(r.status).toBe(200);
    expect(r.body.sponsors).toEqual(texts ? [{ id, name: 'Blue Shoes', logoUrl: null, kind: 'gear', texts }] : []); // and no other key
  });
  it('closed: never leaves; closing takes it away at once', async () => {
    const { id } = await give(); await give({ name: 'Closed One', open: false });
    const boss = h.caller; member({ group_id: 'g2' });
    expect(JSON.stringify((await mine()).body)).not.toContain('Closed'); expect((await mine()).body.sponsors).toHaveLength(1);
    const me = h.caller; h.caller = boss; await patch(id, { open: false }); h.caller = me; expect((await mine()).body.sponsors).toEqual([]);
  });
  it('an empty text: this audience sees nothing; other audiences are not even read', async () => {
    await give({ benefits: { ...ALL, packs: '' } }); member({ group_id: 'g2' }); mem.log.length = 0;
    expect((await mine()).body.sponsors).toEqual([]);
    expect(mem.log.find((q) => q.table === 'sponsor_benefits')!.filters).toContain('audience=in.(packs)');
  });
  it('in the benefits page already: not shown twice; a core row counts only for whom it is shown to', async () => {
    await give(); mem.tables.club_perks.push({ id: 'p', sponsor_name: 'blue shoes', tier: 'core_runner', active: true });
    member({ group_id: 'g2' }); expect((await mine()).body.sponsors).toHaveLength(1);
    mem.tables.athletes.find((a) => a.id === 'me')!.is_core_runner = true; expect((await mine()).body.sponsors).toEqual([]);
    mem.tables.club_perks[0].active = false; expect((await mine()).body.sponsors).toHaveLength(1);
  });
  it.each(['athletes', 'groups', 'sponsors', 'sponsor_benefits', 'club_perks', 'feature_enablements'])('%s not read: 503 and nothing in it', async (table) => {
    await give(); member({ group_id: 'g2' }); failing = table;
    const r = await mine(); expect(r.status).toBe(503); expect(r.body.sponsors).toBeUndefined();
  });
  it('off: 404; an account without a member: nothing', async () => {
    await give(); h.caller = { athleteId: null, isStaff: true, role: 'coach' }; expect((await mine()).body).toEqual({ sponsors: [] });
    mem.tables.feature_enablements = mem.tables.feature_enablements.filter((f) => f.feature !== 'club_sponsor_benefits'); member({ group_id: 'g2' });
    expect(await mine()).toMatchObject({ status: 404, body: { code: 'feature_off' } });
  });
  it('nobody read: nothing; a birth date on file is what opens it', () => { expect(audiencesOf(null, 'Group A', '2026-12-27')).toEqual([]); expect(audiencesOf({ status: 'active', is_core_runner: true }, null, '2026-12-27')).toEqual([]); expect(audiencesOf({ status: 'active', is_core_runner: true, birth_date: '1985-01-01' }, null, '2026-12-27')).toEqual(['core']); });
});

describe('the routes in use', () => {
  it.each<[string, { draft?: boolean; table?: boolean }]>([['412 without the draft', { draft: false }], ['not even 412', { table: false }]])('%s: not set up for an admin, nothing for a member, the cards as today', async (_n, o) => {
    setUp(o);
    for (const r of [await list(), await add({ name: 'a' }), await patch(ID(1), { open: true })]) expect(r).toMatchObject({ status: 503, body: { code: 'not_set_up' } });
    mem.tables.sponsors?.push({ id: ID(3), name: 'Card', placement: 'home', sort_order: 0, tagline: null, logo_url: null, link: null, active_from: null, active_until: null });
    member({ group_id: 'g2' }); expect((await mine()).body).toEqual({ sponsors: [] });
    expect((await out(await CARDS(new Request('https://x/api/sponsors?placement=home')))).body).toEqual({ sponsors: o.table === false ? [] : [{ id: ID(3), name: 'Card', tagline: null, logoUrl: null, link: null }] });
  });
  it('a sponsor of the list is in no card, and staff neither see, edit nor remove it there', async () => {
    const { id } = (await add({ name: 'Blue Shoes', open: true, benefits: ALL })).body.sponsor;
    mem.tables.sponsors.push({ id: ID(3), name: 'Card', placement: 'home', sort_order: 0 });
    expect((await out(await CARDS(new Request('https://x/api/sponsors?placement=home')))).body.sponsors.map((s: Row) => s.name)).toEqual(['Card']);
    expect((await out(await STAFF_LIST(new Request('https://x')))).body.sponsors.map((s: Row) => s.name)).toEqual(['Card']);
    expect((await STAFF_PATCH(req({ name: 'x' }, 'PATCH'), at(id))).status).toBe(404); expect((await STAFF_DELETE(new Request('https://x', { method: 'DELETE' }), at(id))).status).toBe(404);
    expect((await patch(ID(3), { open: true })).status).toBe(404); expect((await add({ id: ID(3), name: 'x', benefits: ALL })).status).toBe(404);
    expect(mem.tables.sponsors.find((s) => s.id === ID(3))!.name).toBe('Card'); expect(mem.tables.sponsor_benefits.some((t) => t.sponsor_id === ID(3))).toBe(false);
  });
});
