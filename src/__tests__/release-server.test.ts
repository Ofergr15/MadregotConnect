import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN_SHA_URL, RELEASE_BRANCH, notesUrlAt } from '@/lib/release-notes';

// The server half of the release train (src/lib/release-server.ts), on synthetic
// data: no network, and an in-memory `release_approvals` table.

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);
const OLD_SHIP = '2026-01-01T00:00:00.000Z';
const NOW = '2026-02-03T04:05:06.000Z';

interface Row { id: number; sha: string; note_ids: string[]; approved_at: string; shipped_at: string | null }
const row = (id: number, sha: string, shipped_at: string | null = null): Row =>
  ({ id, sha, note_ids: [`note-${id}`], approved_at: '2026-01-02T00:00:00.000Z', shipped_at });

type Op = 'select' | 'update';

/** Just enough of the query builder to really filter, order and write `rows`. */
function approvalsDb(rows: Row[]) {
  const ops: Op[] = [];
  const failing = new Set<Op>();
  const from = (table: string) => {
    expect(table).toBe('release_approvals');
    let op: Op = 'select';
    let columns: string[] = [];
    let patch: Partial<Row> = {};
    let take = Infinity;
    let sort: ((a: Row, b: Row) => number) | null = null;
    const filters: ((r: Row) => boolean)[] = [];
    const run = () => {
      ops.push(op);
      if (failing.has(op)) return { data: null, error: { message: 'db down' } };
      const hit = rows.filter(r => filters.every(f => f(r)));
      if (op === 'update') {
        hit.forEach(r => Object.assign(r, patch));
        return { data: null, error: null };
      }
      if (sort) hit.sort(sort);
      const data = hit.slice(0, take).map(r => Object.fromEntries(columns.map(c => [c, r[c as keyof Row]])));
      return { data, error: null };
    };
    const q = {
      select: (cols: string) => { columns = cols.split(',').map(c => c.trim()); return q; },
      update: (p: Partial<Row>) => { op = 'update'; patch = p; return q; },
      eq: (c: keyof Row, v: unknown) => { filters.push(r => r[c] === v); return q; },
      is: (c: keyof Row, v: unknown) => { filters.push(r => r[c] === v); return q; },
      lte: (c: 'id', v: number) => { filters.push(r => r[c] <= v); return q; },
      order: (c: 'id', o: { ascending: boolean }) => {
        sort = (a, b) => (o.ascending ? a[c] - b[c] : b[c] - a[c]);
        return q;
      },
      limit: (n: number) => { take = n; return q; },
      maybeSingle: async () => {
        const { data, error } = run();
        return { data: data?.[0] ?? null, error };
      },
      then: (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
        Promise.resolve().then(run).then(ok, fail),
    };
    return q;
  };
  return { db: { from } as never, ops, failing };
}

const stubFetch = (impl: () => Response | Promise<Response>) => {
  const f = vi.fn(async (_url: string, _init?: RequestInit) => impl());
  vi.stubGlobal('fetch', f);
  return f;
};

const deployAs = (ref: string | undefined, sha: string | undefined) => {
  vi.stubEnv('VERCEL_GIT_COMMIT_REF', ref);
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA', sha);
};

// markShipped remembers the sha in module state, so every test gets a fresh "instance".
let m: typeof import('@/lib/release-server');
beforeEach(async () => {
  vi.resetModules();
  m = await import('@/lib/release-server');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('mainHead', () => {
  it('asks GitHub for the bare sha of main and trims it', async () => {
    const f = stubFetch(() => new Response(`${SHA_A}\n`));
    expect(await m.mainHead()).toBe(SHA_A);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0][0]).toBe(MAIN_SHA_URL);
    expect(f.mock.calls[0][1]).toMatchObject({ headers: { Accept: 'application/vnd.github.sha' } });
  });

  it.each([
    ['an empty body', ''],
    ['a short sha', 'abc1234'],
    ['an uppercase sha', 'A'.repeat(40)],
    ['a JSON commit', JSON.stringify({ sha: SHA_A })],
  ])('is null for %s', async (_name, body) => {
    stubFetch(() => new Response(body));
    expect(await m.mainHead()).toBeNull();
  });

  it('is null on an error status, even when the body looks like a sha', async () => {
    stubFetch(() => new Response(SHA_A, { status: 403 }));
    expect(await m.mainHead()).toBeNull();
  });

  it('is null when GitHub is unreachable', async () => {
    stubFetch(() => { throw new Error('offline'); });
    expect(await m.mainHead()).toBeNull();
  });
});

describe('notesAt', () => {
  it('reads the notes file at that exact commit', async () => {
    const notes = [{ id: 'n1', date: '2026-01-01', kind: 'fix', icon: 'x', title: 't', body: 'b' }];
    const f = stubFetch(() => Response.json(notes));
    expect(await m.notesAt(SHA_B)).toEqual(notes);
    expect(f.mock.calls[0][0]).toBe(notesUrlAt(SHA_B));
  });

  it('keeps an empty file apart from an unreadable one', async () => {
    stubFetch(() => Response.json([]));
    expect(await m.notesAt(SHA_B)).toEqual([]);
  });

  it.each<[string, () => Response]>([
    ['a missing commit', () => new Response('[]', { status: 404 })],
    ['a non-array', () => Response.json({ notes: [] })],
    ['a JSON null', () => Response.json(null)],
    ['broken JSON', () => new Response('[{')],
    ['a network error', () => { throw new Error('offline'); }],
  ])('is null for %s', async (_name, impl) => {
    stubFetch(impl);
    expect(await m.notesAt(SHA_B)).toBeNull();
  });
});

describe('onProduction / deployedSha', () => {
  it('reads the deploy from the Vercel env', () => {
    deployAs(RELEASE_BRANCH, SHA_A);
    expect(m.onProduction()).toBe(true);
    expect(m.deployedSha()).toBe(SHA_A);
  });

  it('a preview of another branch is not production', () => {
    deployAs('main', SHA_A);
    expect(m.onProduction()).toBe(false);
  });

  it('local dev has neither', () => {
    deployAs(undefined, undefined);
    expect(m.onProduction()).toBe(false);
    expect(m.deployedSha()).toBeNull();
  });
});

describe('markShipped', () => {
  it('spends the deployed approval and the older ones, not a newer one or one already shipped', async () => {
    vi.useFakeTimers({ now: new Date(NOW), toFake: ['Date'] });
    deployAs(RELEASE_BRANCH, SHA_B);
    const rows = [row(1, SHA_A, OLD_SHIP), row(2, SHA_A), row(3, SHA_B), row(4, SHA_C)];
    await m.markShipped(approvalsDb(rows).db);
    expect(rows.map(r => r.shipped_at)).toEqual([OLD_SHIP, NOW, NOW, null]);
  });

  it('a commit approved twice is spent up to its newest approval', async () => {
    deployAs(RELEASE_BRANCH, SHA_A);
    const rows = [row(1, SHA_A), row(2, SHA_B), row(3, SHA_A)];
    await m.markShipped(approvalsDb(rows).db);
    expect(rows.every(r => r.shipped_at !== null)).toBe(true);
  });

  it.each<[string, string | undefined, string | undefined]>([
    ['a preview deploy', 'main', SHA_A],
    ['local dev', undefined, undefined],
    ['production with no sha', RELEASE_BRANCH, undefined],
  ])('never touches the DB on %s', async (_name, ref, sha) => {
    deployAs(ref, sha);
    const t = approvalsDb([row(1, SHA_A)]);
    await m.markShipped(t.db);
    expect(t.ops).toEqual([]);
  });

  it('a deploy nobody approved spends nothing, and is looked up once', async () => {
    deployAs(RELEASE_BRANCH, SHA_C);
    const rows = [row(1, SHA_A)];
    const t = approvalsDb(rows);
    await m.markShipped(t.db);
    await m.markShipped(t.db);
    expect(t.ops).toEqual(['select']);
    expect(rows[0].shipped_at).toBeNull();
  });

  it('runs once per deployed sha', async () => {
    deployAs(RELEASE_BRANCH, SHA_A);
    const t = approvalsDb([row(1, SHA_A), row(2, SHA_B)]);
    await m.markShipped(t.db);
    await m.markShipped(t.db);
    expect(t.ops).toEqual(['select', 'update']);
    deployAs(RELEASE_BRANCH, SHA_B);
    await m.markShipped(t.db);
    expect(t.ops).toEqual(['select', 'update', 'select', 'update']);
  });

  // A failure remembered as done left the spent approval "waiting" for the life of the instance.
  it.each<[Op]>([['select'], ['update']])('tries again after a failed %s', async (op) => {
    deployAs(RELEASE_BRANCH, SHA_A);
    const rows = [row(1, SHA_A)];
    const t = approvalsDb(rows);
    t.failing.add(op);
    await m.markShipped(t.db);
    expect(rows[0].shipped_at).toBeNull();
    t.failing.clear();
    await m.markShipped(t.db);
    expect(rows[0].shipped_at).not.toBeNull();
  });
});

describe('activeApproval', () => {
  it('is the newest approval still waiting, without its bookkeeping columns', async () => {
    const rows = [row(1, SHA_A), row(2, SHA_B), row(3, SHA_C, OLD_SHIP)];
    expect(await m.activeApproval(approvalsDb(rows).db)).toEqual({
      id: 2, sha: SHA_B, note_ids: ['note-2'], approved_at: '2026-01-02T00:00:00.000Z',
    });
  });

  it.each<[string, Row[]]>([
    ['no approvals', []],
    ['only shipped ones', [row(1, SHA_A, OLD_SHIP)]],
  ])('is null with %s', async (_name, rows) => {
    expect(await m.activeApproval(approvalsDb(rows).db)).toBeNull();
  });

  it('is null when the read fails, so nothing ships on a guess', async () => {
    const t = approvalsDb([row(1, SHA_A)]);
    t.failing.add('select');
    expect(await m.activeApproval(t.db)).toBeNull();
  });

  it('has nothing left once the approved commit is live', async () => {
    deployAs(RELEASE_BRANCH, SHA_A);
    const t = approvalsDb([row(1, SHA_A)]);
    await m.markShipped(t.db);
    expect(await m.activeApproval(t.db)).toBeNull();
  });
});
