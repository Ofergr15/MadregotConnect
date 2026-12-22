import { describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import {
  compareSchema, countFromContentRange, liveTablesFromOpenApi, probePublicKey, runSchemaCheck,
  SCHEMA_CHECK_KEY, type ExpectedSchema,
} from '@/lib/supabase/live-schema';

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn() }));

/**
 * The daily schema check (lib/supabase/live-schema.ts): production vs what main expects,
 * and whether the public key is shown any rows. Synthetic specs and a fake fetch only.
 */
const EXP: ExpectedSchema = {
  tables: {
    athletes: { from: 'schema.sql', columns: { id: 'schema.sql', name: 'schema.sql', is_youth: '414_youth_closed_world.sql' } },
    ai_coach_messages: { from: '423_ai_coach.sql', columns: { id: '423_ai_coach.sql' } },
    feed_items: { from: '090_feed.sql', columns: { id: '090_feed.sql', audience: '409_x.sql' } },
  },
};

describe('compareSchema', () => {
  it('names each missing table and column with the migration that would add it, in apply order', () => {
    const live = new Map([['athletes', new Set(['id', 'name'])], ['feed_items', new Set(['id'])]]);
    const r = compareSchema(EXP, live);
    expect(r.missingTables).toEqual([{ table: 'ai_coach_messages', migration: '423_ai_coach.sql' }]);
    expect(r.missingColumns).toEqual([
      { table: 'feed_items', column: 'audience', migration: '409_x.sql' },
      { table: 'athletes', column: 'is_youth', migration: '414_youth_closed_world.sql' },
    ]);
    expect(r.migrations).toEqual(['409_x.sql', '414_youth_closed_world.sql', '423_ai_coach.sql']);
  });

  it('reports nothing when production has everything (extra live tables are fine)', () => {
    const live = new Map([
      ['athletes', new Set(['id', 'name', 'is_youth', 'old_col'])],
      ['ai_coach_messages', new Set(['id'])],
      ['feed_items', new Set(['id', 'audience'])],
      ['some_view', new Set(['x'])],
    ]);
    expect(compareSchema(EXP, live)).toEqual({ missingTables: [], missingColumns: [], migrations: [] });
  });
});

describe('helpers', () => {
  it('reads tables and columns from PostgREST OpenAPI', () => {
    const m = liveTablesFromOpenApi({ definitions: { athletes: { properties: { id: {}, Name: {} } }, empty: {} } });
    expect([...m.keys()]).toEqual(['athletes', 'empty']);
    expect([...m.get('athletes')!]).toEqual(['id', 'name']);
    expect(liveTablesFromOpenApi(null).size).toBe(0);
  });

  it('reads the count from Content-Range', () => {
    expect(countFromContentRange('*/0')).toBe(0);
    expect(countFromContentRange('0-0/12')).toBe(12);
    expect(countFromContentRange('0-9/*')).toBeNull();
    expect(countFromContentRange(null)).toBeNull();
  });
});

describe('probePublicKey', () => {
  const fake = (answers: Record<string, { status: number; range?: string }>) => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const f = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      const table = /\/rest\/v1\/([^?]+)/.exec(String(url))![1];
      const a = answers[table] ?? { status: 401 };
      return new Response(null, { status: a.status, headers: a.range ? { 'content-range': a.range } : {} });
    }) as typeof fetch;
    return { f, calls };
  };

  it('lists only tables that showed the public key at least one row, and transfers no rows', async () => {
    const { f, calls } = fake({
      athletes: { status: 401 }, // grant revoked: refused
      feed_items: { status: 200, range: '*/0' }, // RLS on, no policy: shown nothing
      push_subscriptions: { status: 200, range: '*/37' }, // readable
    });
    const r = await probePublicKey('https://db', 'anon-key', ['athletes', 'feed_items', 'push_subscriptions'], { fetchImpl: f });
    expect(r).toEqual({ readable: [{ table: 'push_subscriptions', rows: 37 }], checked: 3, unchecked: 0 });
    for (const c of calls) {
      expect(c.init?.method).toBe('HEAD');
      expect((c.init?.headers as Record<string, string>).apikey).toBe('anon-key');
      expect((c.init?.headers as Record<string, string>).Prefer).toBe('count=exact');
    }
  });

  it('stops at its time budget and says how many it did not check', async () => {
    const { f } = fake({});
    const r = await probePublicKey('https://db', 'k', ['a', 'b', 'c'], { fetchImpl: f, budgetMs: -1 });
    expect(r).toEqual({ readable: [], checked: 0, unchecked: 3 });
  });
});

describe('runSchemaCheck', () => {
  const all = expected as ExpectedSchema;
  const spec = (drop: { table?: string; column?: [string, string] }) => ({
    definitions: Object.fromEntries(Object.entries(all.tables)
      .filter(([t]) => t !== drop.table)
      .map(([t, d]) => [t, { properties: Object.fromEntries(Object.keys(d.columns).filter((c) => !(drop.column && drop.column[0] === t && drop.column[1] === c)).map((c) => [c, {}])) }])),
  });
  const env = { NEXT_PUBLIC_SUPABASE_URL: 'https://db', SUPABASE_SERVICE_ROLE_KEY: 'service', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon' };

  function harness(openapi: unknown) {
    const upserts: Array<Record<string, unknown>> = [];
    const db = { from: () => ({ upsert: async (row: Record<string, unknown>) => { upserts.push(row); return { error: null }; } }) } as unknown as Parameters<typeof runSchemaCheck>[0];
    const f = (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === 'https://db/rest/v1/') {
        expect((init?.headers as Record<string, string>).apikey).toBe('service');
        return new Response(JSON.stringify(openapi), { status: 200 });
      }
      return new Response(null, { status: 401 });
    }) as typeof fetch;
    return { db, f, upserts };
  }

  it('finds a column production lacks, names its migration, and stores the result', async () => {
    const { db, f, upserts } = harness(spec({ column: ['athletes', 'is_youth'] }));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const r = await runSchemaCheck(db, { fetchImpl: f, env, now: new Date('2026-12-22T03:12:00Z') });
    expect(r.error).toBeUndefined();
    expect(r.missingColumns).toEqual([{ table: 'athletes', column: 'is_youth', migration: all.tables.athletes.columns.is_youth }]);
    expect(r.missingTables).toEqual([]);
    expect(r.publicKey).toMatchObject({ readable: [], unchecked: 0 });
    expect(upserts).toHaveLength(1);
    expect(upserts[0].key).toBe(SCHEMA_CHECK_KEY);
    expect(JSON.parse(upserts[0].value as string).migrations).toEqual(r.migrations);
  });

  it('reports a clean production as clean', async () => {
    const { db, f } = harness(spec({}));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const r = await runSchemaCheck(db, { fetchImpl: f, env });
    expect(r.migrations).toEqual([]);
  });

  it('never throws: a failed read is the result’s error', async () => {
    const { db } = harness({});
    const f = (async () => { throw new Error('network down'); }) as typeof fetch;
    const r = await runSchemaCheck(db, { fetchImpl: f, env });
    expect(r.error).toBe('network down');
    expect(await runSchemaCheck(db, { fetchImpl: f, env: {} })).toMatchObject({ error: 'supabase env not set' });
  });
});
