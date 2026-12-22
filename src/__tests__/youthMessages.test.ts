import { readFileSync } from 'fs';
import { join } from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { parseSendBody, rateLimitRetryAfter, YOUTH_PER_HOUR, YOUTH_PER_MINUTE, YOUTH_TEXT_MAX } from '@/lib/youth/messages';
import { youthMessageCopy } from '@/lib/notifications/copy';
import { resolveNavItems } from '@/lib/nav-items';

/**
 * Set 13.12 C10 — the U21 youth ↔ staff thread, /api/youth/messages (flag youth_u21, migration 415).
 * Both directions of access, the flag off, view-as, bad input, the youth rate limit, closed-world
 * notifications, and that no adult runner can read or write.
 */

const COACH = uid(), ADMIN = uid(), YOUTH = uid(), YOUTH2 = uid(), ADULT = uid(), YOUTH_COACHROLE = uid();
type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; role: string; roles: string[]; viewingAsBy?: string };
const caller: { current: Caller | null } = { current: null };
const as = (athleteId: string, role: string, isStaff = false, extra: Partial<Caller> = {}): Caller =>
  ({ athleteId, isStaff, isSuperUser: false, role, roles: [role], ...extra });
const COACH_C = as(COACH, 'coach', true);
const YOUTH_C = as(YOUTH, 'u21');
const YOUTH2_C = as(YOUTH2, 'u21');
const ADULT_C = as(ADULT, 'runner');

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => caller.current
    ? { denied: null, caller: { email: 'x', isCoreRunner: false, canApprove: false, ...caller.current } }
    : { denied: Response.json({ error: 'unauthorized' }, { status: 401 }), caller: {} },
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flagOn = { current: true };
vi.mock('@/lib/features/server', () => ({
  enablementRows: async (feature: string) => [{ feature, scope_type: 'club', scope_id: '*', enabled: flagOn.current }],
}));
const pushed: Array<{ athleteId: string; kind: string; actorAthleteId: string; url: string; title: string; body: string }> = [];
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: { athleteId: string; kind: string; actorAthleteId: string; url: string; copy: (l: 'he') => { title: string; body: string } }) => {
    pushed.push({ athleteId: o.athleteId, kind: o.kind, actorAthleteId: o.actorAthleteId, url: o.url, ...o.copy('he') });
    return { subscriptions: 1, delivered: 1 };
  },
}));

const MSG_COLS = ['id', 'athlete_id', 'sender_id', 'sender_seat', 'body', 'created_at'];
let clock = Date.now();
function makeDb(opts: { migrated?: boolean; youthColumn?: boolean } = {}) {
  const { migrated = true, youthColumn = true } = opts;
  // Inserts are stamped now, 1 ms apart (a stable order inside one test).
  clock = Date.now();
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'role', 'extra_roles', 'status', 'group_id', ...(youthColumn ? ['is_youth'] : [])],
      role_mobile_tab_permissions: ['role', 'tab', 'enabled'],
      ...(migrated ? { youth_messages: MSG_COLS } : {}),
    },
    defaults: { youth_messages: () => ({ id: uid(), created_at: new Date((clock += 1)).toISOString() }) },
  });
  const row = (id: string, name: string, role: string, is_youth = false, extra_roles: string[] = []) =>
    ({ id, name, role, extra_roles, status: 'active', group_id: 1, ...(youthColumn ? { is_youth } : {}) });
  db.tables.athletes.push(
    row(COACH, 'דנה מאמנת', 'coach'),
    row(ADMIN, 'עופר', 'admin'),
    row(YOUTH, 'נועה כהן', 'u21', true),
    row(YOUTH2, 'איתי לוי', 'u21', true),
    row(ADULT, 'רון רץ', 'runner'),
    // A youth row that also carries a staff extra role: still the youth seat, never "staff".
    row(YOUTH_COACHROLE, 'גל', 'u21', true, ['coach']),
  );
  db.tables.role_mobile_tab_permissions.push({ role: 'u21', tab: 'messages', enabled: true });
}

const { GET, POST } = await import('@/app/api/youth/messages/route');
const routeModule = await import('@/app/api/youth/messages/route');
const H = { 'content-type': 'application/json' };
const json = async (r: Response) => ({ status: r.status, body: await r.json(), headers: r.headers });
const get = (q = '') => GET(new Request(`http://x/api/youth/messages${q}`)).then(json);
const post = (b: unknown) => POST(new Request('http://x/api/youth/messages', { method: 'POST', headers: H, body: JSON.stringify(b) })).then(json);

// The youth list is cached 60 s per process (#572); every test here builds its own roster.
beforeEach(async () => (await import('@/lib/youth/world')).clearYouthCache());
beforeEach(() => {
  makeDb();
  flagOn.current = true;
  caller.current = YOUTH_C;
  pushed.length = 0;
});

describe('flag, session, migration', () => {
  it('flag off → 404 feature_off for youth and staff, both verbs', async () => {
    flagOn.current = false;
    for (const c of [YOUTH_C, COACH_C]) {
      caller.current = c;
      expect((await get()).body.code).toBe('feature_off');
      const p = await post({ text: 'hi', athleteId: YOUTH });
      expect(p).toMatchObject({ status: 404, body: { code: 'feature_off' } });
    }
    expect(db.tables.youth_messages).toHaveLength(0);
  });
  it('no session → 401', async () => {
    caller.current = null;
    expect((await get()).status).toBe(401);
    expect((await post({ text: 'hi' })).status).toBe(401);
  });
  it('before migration 415 → 503 unavailable', async () => {
    makeDb({ migrated: false });
    expect(await get()).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    expect(await post({ text: 'hi' })).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  });
  it('before migration 414 nobody is youth: a u21-role caller is refused', async () => {
    makeDb({ youthColumn: false });
    expect((await get()).status).toBe(403);
    caller.current = COACH_C;
    expect(await get()).toMatchObject({ status: 200, body: { seat: 'staff', threads: [] } });
  });
  it('no edit, no delete: the route exports only GET and POST, and the lib never updates or deletes a message', () => {
    expect(Object.keys(routeModule).filter((k) => /^[A-Z]+$/.test(k)).sort()).toEqual(['GET', 'POST']);
    const root = join(__dirname, '..');
    for (const f of ['lib/youth/messages-server.ts', 'lib/youth/messages.ts', 'app/api/youth/messages/route.ts']) {
      const src = readFileSync(join(root, f), 'utf8');
      expect(src).not.toMatch(/\.(delete|update|upsert)\(/);
    }
  });
});

describe('youth → own thread only', () => {
  it('a youth writes into their own thread; staff are notified without the text; adults and other youth are not', async () => {
    const r = await post({ text: '  מתי האימון מחר?  ' });
    expect(r.status).toBe(201);
    expect(r.body.message).toMatchObject({ athleteId: YOUTH, text: 'מתי האימון מחר?', from: 'youth', senderId: YOUTH, senderName: 'נועה' });
    expect(db.tables.youth_messages[0]).toMatchObject({ athlete_id: YOUTH, sender_id: YOUTH, sender_seat: 'youth', body: 'מתי האימון מחר?' });
    const to = pushed.map((p) => p.athleteId).sort();
    expect(to).toEqual([ADMIN, COACH].sort());
    for (const p of pushed) {
      expect(p.kind).toBe('youth_message');
      expect(p.url).toBe(`/dashboard?youth=${YOUTH}`); // staff: whose thread; no name, no text
      expect(`${p.title} ${p.body}`).not.toContain('האימון');
    }
  });
  it('reads only their own thread; naming another youth is 403 on read and write', async () => {
    await post({ text: 'שלי' });
    caller.current = YOUTH2_C;
    await post({ text: 'של איתי' });
    caller.current = YOUTH_C;
    const r = await get();
    expect(r).toMatchObject({ status: 200, body: { seat: 'youth', athleteId: YOUTH } });
    expect(r.body.messages.map((m: { text: string }) => m.text)).toEqual(['שלי']);
    expect((await get(`?athleteId=${YOUTH2}`)).status).toBe(403);
    expect((await post({ athleteId: YOUTH2, text: 'hi' })).status).toBe(403);
    expect(db.tables.youth_messages.filter((m) => m.athlete_id === YOUTH2)).toHaveLength(1);
  });
  it('a youth row with a staff extra role is the youth seat, and is not notified as staff', async () => {
    caller.current = as(YOUTH_COACHROLE, 'u21', true);
    const r = await post({ text: 'hi' });
    expect(r.body.message).toMatchObject({ athleteId: YOUTH_COACHROLE, from: 'youth' });
    expect((await get()).body.seat).toBe('youth');
    caller.current = YOUTH_C;
    pushed.length = 0;
    await post({ text: 'hi' });
    expect(pushed.map((p) => p.athleteId)).not.toContain(YOUTH_COACHROLE);
  });
  it('the u21 `messages` key off (or missing) → 403', async () => {
    db.tables.role_mobile_tab_permissions[0].enabled = false;
    expect((await get()).status).toBe(403);
    db.tables.role_mobile_tab_permissions.length = 0;
    expect((await post({ text: 'hi' })).status).toBe(403);
  });
});

describe('staff', () => {
  it('cannot open a thread (409 no_thread); answers once the youth wrote; only the youth is notified', async () => {
    caller.current = COACH_C;
    expect(await post({ athleteId: YOUTH, text: 'היי' })).toMatchObject({ status: 409, body: { code: 'no_thread' } });
    caller.current = YOUTH_C;
    await post({ text: 'שאלה' });
    caller.current = COACH_C;
    pushed.length = 0;
    const r = await post({ athleteId: YOUTH, text: 'תשובה' });
    expect(r).toMatchObject({ status: 201, body: { message: { athleteId: YOUTH, from: 'staff', senderId: COACH } } });
    expect(pushed.map((p) => p.athleteId)).toEqual([YOUTH]);
    expect(pushed[0].body).not.toContain('תשובה');
    expect(pushed[0].url).toBe('/dashboard');
    caller.current = YOUTH_C;
    expect((await get()).body.messages.map((m: { from: string; senderName: string }) => [m.from, m.senderName]))
      .toEqual([['youth', 'נועה'], ['staff', 'דנה']]);
  });
  it('lists youth threads, reads one by athleteId; an adult or unknown id is 404', async () => {
    await post({ text: 'a' });
    caller.current = YOUTH2_C;
    await post({ text: 'b' });
    caller.current = COACH_C;
    const l = await get();
    expect(l.body.seat).toBe('staff');
    expect(l.body.threads.map((t: { athleteId: string; awaitingReply: boolean }) => [t.athleteId, t.awaitingReply]))
      .toEqual([[YOUTH2, true], [YOUTH, true]]);
    expect(l.body.threads[0]).toMatchObject({ name: 'איתי לוי', lastMessage: { text: 'b' } });
    const one = await get(`?athleteId=${YOUTH}`);
    expect(one).toMatchObject({ status: 200, body: { athleteId: YOUTH, name: 'נועה כהן' } });
    expect(one.body.messages.map((m: { text: string }) => m.text)).toEqual(['a']);
    expect((await get(`?athleteId=${ADULT}`)).status).toBe(404);
    expect((await post({ athleteId: ADULT, text: 'x' })).status).toBe(404);
    expect((await post({ text: 'x' })).status).toBe(400);
  });
  it('a staff account with no athlete row reads but cannot send', async () => {
    caller.current = YOUTH_C;
    await post({ text: 'a' });
    caller.current = { athleteId: null, isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] };
    expect((await get()).status).toBe(200);
    expect(await post({ athleteId: YOUTH, text: 'x' })).toMatchObject({ status: 403, body: { code: 'no_identity' } });
  });
  it('view-as: writes refused (403 view_as), reads allowed', async () => {
    caller.current = { ...YOUTH_C, viewingAsBy: ADMIN };
    expect(await post({ text: 'x' })).toMatchObject({ status: 403, body: { code: 'view_as' } });
    expect((await get()).status).toBe(200);
    caller.current = { ...COACH_C, viewingAsBy: ADMIN };
    expect((await post({ athleteId: YOUTH, text: 'x' })).body.code).toBe('view_as');
    expect(db.tables.youth_messages).toHaveLength(0);
  });
});

describe('no adult runner reads or writes', () => {
  it('403 on every shape of request', async () => {
    caller.current = YOUTH_C;
    await post({ text: 'secret' });
    caller.current = ADULT_C;
    for (const q of ['', `?athleteId=${YOUTH}`, `?athleteId=${ADULT}`]) expect((await get(q)).status).toBe(403);
    for (const b of [{ text: 'x' }, { athleteId: YOUTH, text: 'x' }, { athleteId: ADULT, text: 'x' }]) expect((await post(b)).status).toBe(403);
    caller.current = as(ADULT, 'viewer');
    expect((await get()).status).toBe(403);
    expect(db.tables.youth_messages).toHaveLength(1);
  });
});

describe('input', () => {
  it('400 on empty, too long, non-string, a non-object, and any attachment / location key', async () => {
    expect((await post({ text: '   ' })).body.code).toBe('empty');
    expect((await post({ text: 'א'.repeat(YOUTH_TEXT_MAX + 1) })).body.code).toBe('too_long');
    expect((await post({ text: 'א'.repeat(YOUTH_TEXT_MAX) })).status).toBe(201);
    expect((await post({ text: 5 })).status).toBe(400);
    expect((await post([1])).status).toBe(400);
    for (const k of ['attachments', 'imageUrl', 'location', 'lat']) {
      const r = await post({ text: 'x', [k]: 'y' });
      expect(r).toMatchObject({ status: 400, body: { code: 'text_only' } });
    }
    expect(parseSendBody({ text: 'hi', athleteId: '' }).ok).toBe(false);
    expect((await get('?before=yesterday')).status).toBe(400);
  });
});

describe('youth rate limit', () => {
  it(`${YOUTH_PER_MINUTE} a minute, then 429 with Retry-After; staff are not limited`, async () => {
    for (let i = 0; i < YOUTH_PER_MINUTE; i++) expect((await post({ text: `m${i}` })).status).toBe(201);
    const r = await post({ text: 'one more' });
    expect(r).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
    expect(Number(r.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(db.tables.youth_messages).toHaveLength(YOUTH_PER_MINUTE);
    caller.current = COACH_C;
    for (let i = 0; i < YOUTH_PER_MINUTE + 1; i++) expect((await post({ athleteId: YOUTH, text: `s${i}` })).status).toBe(201);
  });
  it('the pure decision: minute and hour windows', () => {
    const now = Date.parse('2026-12-13T12:00:00Z');
    const at = (msAgo: number) => new Date(now - msAgo).toISOString();
    expect(rateLimitRetryAfter([], now)).toBeNull();
    expect(rateLimitRetryAfter(Array.from({ length: YOUTH_PER_MINUTE - 1 }, (_, i) => at(i * 1000)), now)).toBeNull();
    expect(rateLimitRetryAfter(Array.from({ length: YOUTH_PER_MINUTE }, (_, i) => at(10_000 + i * 1000)), now)).toBe(46);
    const hour = Array.from({ length: YOUTH_PER_HOUR }, (_, i) => at(120_000 + i * 60_000));
    expect(rateLimitRetryAfter(hour, now)).toBeGreaterThan(0);
    expect(rateLimitRetryAfter(hour.slice(1), now)).toBeNull();
  });
});

describe('closed-world notifications', () => {
  it('a failed youth read notifies nobody (the message is still stored)', async () => {
    const real = db.client.from.bind(db.client);
    // The gate's own reads pass; the recipients' youth read (`id, is_youth`) fails.
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = real(t);
      if (t !== 'athletes') return q;
      const sel = q.select.bind(q);
      q.select = ((cols: string) => {
        const b = sel(cols);
        if (cols === 'id, is_youth') return { eq: async () => ({ data: null, error: { code: 'XX000', message: 'boom' } }) } as never;
        return b;
      }) as never;
      return q;
    }) as never);
    const r = await post({ text: 'hi' });
    expect(r.status).toBe(201);
    expect(db.tables.youth_messages).toHaveLength(1);
    expect(pushed).toHaveLength(0);
    vi.restoreAllMocks();
  });
  it('the copy never carries the text, and the youth sees "the coaches", not a name', () => {
    expect(youthMessageCopy('he', { toStaff: false })).toEqual({ title: 'הודעה חדשה מהמאמנים 💬', body: 'לחצו לקריאה' });
    expect(youthMessageCopy('he', { toStaff: true, youthName: 'נועה כהן' }).title).toBe('הודעה מ־נועה (U21) 💬');
    expect(youthMessageCopy('en', { toStaff: true, youthName: null }).title).toContain('Someone');
  });
});

describe('the `messages` permission key changes nothing for other roles', () => {
  const sql = readFileSync(join(__dirname, '..', '..', 'supabase', 'migrations', '415_youth_messages.sql'), 'utf8')
    .replace(/--[^\n]*/g, '');
  it('migration 415 seeds `messages` for u21 only, in both matrices, without overwriting a staff toggle', () => {
    const rows = [...sql.matchAll(/\('([a-z_0-9]+)',\s*'([a-z/-]+)',\s*(true|false)\)/g)].map((m) => m.slice(1, 4));
    expect(rows).toEqual([['u21', 'messages', 'true'], ['u21', 'messages', 'true']]);
    expect(sql).toMatch(/INTO role_mobile_tab_permissions[\s\S]*DO NOTHING/);
    expect(sql).toMatch(/INTO role_tab_permissions[\s\S]*DO NOTHING/);
    expect(sql).toMatch(/REVOKE ALL ON youth_messages FROM anon, authenticated/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
  });
  it('a u21 `messages` row does not change any other role’s nav (unknown keys are ignored, missing rows are off)', () => {
    const base = [{ role: 'runner', tab: 'feed', enabled: true }, { role: 'coach', tab: 'athletes', enabled: true }];
    const withKey = [...base, { role: 'u21', tab: 'messages', enabled: true }];
    for (const role of ['runner', 'coach', 'academy_user', 'viewer', 'admin', 'core_runner']) {
      const tabs = (p: typeof base) => resolveNavItems({ permissions: p, effectiveRole: role, isAthlete: true }).map((i) => i.tab);
      expect(tabs(withKey)).toEqual(tabs(base));
    }
  });
});
