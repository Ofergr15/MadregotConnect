import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/notifications/inbox reads one audience at a time instead of all of them in one `or`.
 * The answer must be the same for everybody: here the route runs on a seeded table and is compared
 * with the old rule (one list, filtered, newest first, cut at 150) worked out on the same rows.
 */

type Row = {
  id: string; kind: string; title_he: string; body_he: string; url: string | null; status: string;
  last_sent_at: string | null; audience_type: string; audience_id: string | null; actor_athlete_id: string | null; actor: null;
};
type Person = { id: string; group_id: string | null; is_academy: boolean };

const h = vi.hoisted(() => ({
  rows: [] as unknown[],
  person: null as unknown,
  sessionGroup: null as string | null,
  noActorColumn: false,
  failAudience: null as string | null,
  reads: [] as string[],
  /** The marked track; 'down' = it can't be read. */
  track: null as string | null, trackReads: 0,
  scope: null as null | { athleteIds: Set<string>; groupIds: Set<string> },
}));

vi.mock('@/lib/athletes/test-caller-scope', () => ({
  callerVisibility: async () => ({ scope: h.scope, hidden: new Set<string>(), sees: (id: string) => !h.scope || h.scope.athleteIds.has(id) }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({
    denied: null,
    caller: { athleteId: (h.person as Person).id, groupId: h.sessionGroup, isStaff: false, isSuperUser: false },
  }),
}));
vi.mock('@/lib/notifications/read-sync', async (orig) => ({
  ...(await orig<typeof import('@/lib/notifications/read-sync')>()),
  readStateIfOn: async () => null,
}));

const newestFirst = (x: Row, y: Row) => {
  if (x.last_sent_at === y.last_sent_at) return 0;
  if (x.last_sent_at === null) return -1; // Postgres: DESC puts nulls first
  if (y.last_sent_at === null) return 1;
  return x.last_sent_at < y.last_sent_at ? 1 : -1;
};

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const eq: Record<string, unknown> = {};
      let limit = Infinity;
      let columns = '';
      const q: Record<string, unknown> = {};
      for (const m of ['or', 'is', 'gte', 'returns', 'order', 'not']) q[m] = () => q;
      const among: Record<string, unknown[]> = {};
      q.in = (c: string, v: unknown[]) => { among[c] = v; return q; };
      q.select = (c: string) => { columns = c; return q; };
      q.eq = (c: string, v: unknown) => { eq[c] = v; return q; };
      q.limit = (n: number) => { limit = n; return q; };
      const answer = async () => {
        if (table === 'athletes' && columns.includes('academy_track')) {
          h.trackReads += 1;
          return h.track === 'down' ? { data: null, error: { code: '57014', message: 'timeout' } } : { data: [{ id: (h.person as Person).id, academy_track: h.track, role: 'runner' }], error: null };
        }
        if (table === 'athletes') return { data: h.person, error: null };
        if (table !== 'scheduled_notifications') return { data: [], error: null };
        if (h.noActorColumn && columns.includes('actor_athlete_id')) return { data: null, error: { code: '42703', message: 'x' } };
        const asked = String(eq.audience_type ?? among.audience_type?.join('+'));
        h.reads.push(asked);
        if (h.failAudience === asked) return { data: null, error: { code: '57014', message: 'timeout' } };
        const rows = (h.rows as Row[])
          .filter((r) => Object.entries(eq).every(([c, v]) => (r as unknown as Record<string, unknown>)[c] === v))
          .filter((r) => !among.audience_type || among.audience_type.includes(r.audience_type))
          .filter((r) => r.url !== null && !r.url.startsWith('#ledger:'))
          .sort(newestFirst)
          .slice(0, limit);
        return { data: rows, error: null };
      };
      q.maybeSingle = answer;
      q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => answer().then(ok, no);
      return q;
    },
  }),
}));

const { GET } = await import('@/app/api/notifications/inbox/route');

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const G1 = uuid(901), G2 = uuid(902);
const PEOPLE: Array<[string, Person]> = [
  ['a member with a group', { id: uuid(1), group_id: G1, is_academy: false }],
  ['a member with no group', { id: uuid(2), group_id: null, is_academy: false }],
  ['an academy trainee in a group', { id: uuid(3), group_id: G2, is_academy: true }],
  ['an academy trainee with no group', { id: uuid(4), group_id: null, is_academy: true }],
  ['somebody with nothing of their own', { id: uuid(5), group_id: G2, is_academy: false }],
];

/** The old single read, on the same rows. */
function oldRule(p: Person): string[] {
  return (h.rows as Row[])
    .filter((r) => r.status === 'sent' && r.url !== null && !r.url.startsWith('#ledger:'))
    .filter((r) => r.audience_type === 'all'
      || (!!p.group_id && r.audience_type === 'group' && r.audience_id === p.group_id)
      || (p.is_academy && r.audience_type === 'academy')
      || (r.audience_type === 'athlete' && r.audience_id === p.id))
    .sort(newestFirst).slice(0, 150).map((r) => r.id);
}

/** A small repeatable random, so a failure can be run again. */
function random(seed: number) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

function seedRows(seed: number, count: number): Row[] {
  const r = random(seed);
  const audiences: Array<[string, string | null]> = [
    ['all', null], ['group', G1], ['group', G2], ['academy', null], ...[1, 2, 3, 4].map((n): [string, string] => ['athlete', uuid(n)]),
  ];
  return Array.from({ length: count }, (_, i) => {
    const [audience_type, audience_id] = audiences[Math.floor(r() * audiences.length)];
    // Unique times, some inside the same millisecond, as the database writes them.
    const t = new Date(Date.UTC(2026, 11, 1) + Math.floor(i / 3) * 60_000).toISOString().slice(0, 23);
    const kind = r();
    return {
      id: `n${i}`, kind: 'custom', title_he: `title ${i}`, body_he: `body ${i}`, audience_type, audience_id,
      url: kind < 0.2 ? `#ledger:${i}` : `/dashboard/x/${i}`,
      status: kind > 0.93 ? 'scheduled' : 'sent',
      last_sent_at: `${t}${String(100 + (i % 3))}+00:00`,
      actor_athlete_id: null, actor: null,
    };
  });
}

const inbox = async (p: Person) => {
  const res = await GET(new Request(`http://x/api/notifications/inbox?athleteId=${p.id}`));
  return { status: res.status, body: (await res.json()) as { items: Array<{ id: string }>; unread: number } };
};

beforeEach(() => {
  h.rows = []; h.sessionGroup = null; h.noActorColumn = false; h.failAudience = null; h.reads = []; h.scope = null; h.track = null; h.trackReads = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the inbox read per audience answers what the one read did', () => {
  for (const [who, person] of PEOPLE) {
    it(`${who}: few rows, about a page, many pages`, async () => {
      h.person = person;
      for (const count of [0, 12, 300, 2500]) {
        for (const seed of [1, 2, 3]) {
          h.rows = seedRows(seed * 7919 + count, count);
          for (const session of [null, person.group_id, G1]) { // no group in the session, the right one, an old one
            h.sessionGroup = session;
            const { status, body } = await inbox(person);
            expect(status).toBe(200);
            expect(body.items.map((i) => i.id)).toEqual(oldRule(person));
          }
        }
      }
    });
  }

  it('the session\'s old group is never shown once the member has moved', async () => {
    const person = { id: uuid(1), group_id: G2, is_academy: false };
    h.person = person;
    h.sessionGroup = G1;
    h.rows = seedRows(5, 400);
    const shown = new Set((await inbox(person)).body.items.map((i) => i.id));
    expect((h.rows as Row[]).filter((r) => r.audience_id === G1 && shown.has(r.id))).toEqual([]);
  });

  it('a test-account caller still gets only its own rows, out of the same window', async () => {
    const person = PEOPLE[0][1];
    h.person = person;
    h.scope = { athleteIds: new Set([person.id]), groupIds: new Set() };
    h.rows = seedRows(9, 2500);
    const own = new Set((h.rows as Row[]).filter((r) => r.audience_type === 'athlete' && r.audience_id === person.id).map((r) => r.id));
    expect((await inbox(person)).body.items.map((i) => i.id)).toEqual(oldRule(person).filter((id) => own.has(id)));
  });

  it('without the actor column every read falls back, same rows', async () => {
    const person = PEOPLE[2][1];
    h.person = person;
    h.noActorColumn = true;
    h.rows = seedRows(11, 300);
    expect((await inbox(person)).body.items.map((i) => i.id)).toEqual(oldRule(person));
  });

  it('one audience that could not be read is a failed inbox, never a shorter one', async () => {
    const person = PEOPLE[0][1];
    h.person = person;
    h.rows = seedRows(13, 300);
    for (const audience of ['all', 'group', 'athlete']) {
      h.failAudience = audience;
      const { status, body } = await inbox(person);
      expect(status).toBe(500);
      expect(body.items).toEqual([]);
    }
  });

  it('reads no audience the member is not in', async () => {
    h.person = PEOPLE[1][1];
    await inbox(PEOPLE[1][1]);
    expect(h.reads.sort()).toEqual(['all', 'athlete']);
  });
});

describe('what was sent to one track of the academy', () => {
  const TRACKS = 'academy_teams+academy_online';
  const person = PEOPLE[2][1];
  const to = (id: string, audience_type: string): Row => ({ id, kind: 'custom', title_he: id, body_he: 'b', url: `/dashboard/${id}`, status: 'sent', last_sent_at: '2026-12-02T10:00:00+00:00', audience_type, audience_id: null, actor_athlete_id: null, actor: null });
  const ids = async (p: Person = person) => { h.person = p; const { status, body } = await inbox(p); return [status, body.items.map((i) => i.id).sort()]; };
  beforeEach(() => { h.rows = [to('club', 'all'), to('both', 'academy'), to('teams', 'academy_teams'), to('online', 'academy_online')]; });

  it('only their own track, and nothing of it with no track or outside the academy', async () => {
    h.track = 'online'; expect(await ids()).toEqual([200, ['both', 'club', 'online']]);
    h.track = 'frontal'; expect(await ids()).toEqual([200, ['both', 'club', 'teams']]);
    h.track = null; expect(await ids()).toEqual([200, ['both', 'club']]);
    h.track = 'online'; expect(await ids(PEOPLE[0][1])).toEqual([200, ['club']]);
  });
  it('nothing was sent to a track: whose track it is is not read', async () => {
    h.track = 'online'; h.rows = [to('club', 'all'), to('both', 'academy')];
    expect(await ids()).toEqual([200, ['both', 'club']]);
    expect(h.trackReads).toBe(0);
  });
  it('the track, or these messages, not read: only they are missing', async () => {
    h.track = 'down'; expect(await ids()).toEqual([200, ['both', 'club']]);
    h.track = 'online'; h.failAudience = TRACKS; expect(await ids()).toEqual([200, ['both', 'club']]);
  });
});
