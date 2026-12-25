import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `/api/reminder-config` — a failed read is an error, never 200 + the default times, and
 * PUT checks the body before writing it.
 *
 * Before 12.12 a read that failed answered 200 with DEFAULT; an editor that loaded those
 * times and saved one change overwrote the club's real reminder times with the defaults.
 * PUT persisted whatever `config` it was handed, so a malformed body (a string, hours as
 * text) went straight into the one row every reminder cron reads.
 */

let readResult: { data: unknown; error: unknown } = { data: null, error: null };
let readThrows = false;
const upserts: Array<{ key: string; value: string }> = [];

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (readThrows) throw new Error('socket hang up: db-host-17 password=hunter2');
            return readResult;
          },
        }),
      }),
      upsert: async (row: { key: string; value: string }) => { upserts.push(row); return { error: null }; },
    }),
  }),
}));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { canApprove: false } }) }));
vi.mock('@/lib/auth/require-approver', () => ({ requireApprover: async () => ({ denied: null }) }));

const URL_ = 'https://madregot.app/api/reminder-config';
const put = (body: unknown) =>
  new Request(URL_, { method: 'PUT', body: typeof body === 'string' ? body : JSON.stringify(body) });

beforeEach(() => {
  vi.resetModules(); // the route memoises its read
  readResult = { data: null, error: null };
  readThrows = false;
  upserts.length = 0;
});

describe('GET /api/reminder-config — a failed read', () => {
  it('answers 503 with a fixed body, no config and no database text', async () => {
    readResult = { data: null, error: { message: 'relation "app_settings" permission denied for host db-17' } };
    const { GET } = await import('@/app/api/reminder-config/route');
    const res = await GET(new Request(URL_));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({ error: 'Could not read the reminder config', code: 'unavailable' });
    expect(JSON.stringify(body)).not.toContain('db-17');
  });

  it('answers 503 when the read throws, too', async () => {
    readThrows = true;
    const { GET } = await import('@/app/api/reminder-config/route');
    const res = await GET(new Request(URL_));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.config).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('hunter2');
  });

  it('still answers 200 + DEFAULT when the club simply has no config row', async () => {
    const { GET } = await import('@/app/api/reminder-config/route');
    const res = await GET(new Request(URL_));
    expect(res.status).toBe(200);
    expect((await res.json()).config).toMatchObject({ teamDays: [2, 5], workoutHour: 18 });
  });
});

describe('PUT /api/reminder-config — body validation', () => {
  it('saves a valid config and echoes it', async () => {
    const config = {
      teamDays: [2, 5],
      dayBefore: { enabled: true, hour: 8 },
      eveningBefore: { enabled: false, hour: 18 },
      workoutHour: 19,
      location: 'מדרגות הירקון',
    };
    const { PUT } = await import('@/app/api/reminder-config/route');
    const res = await PUT(put({ config }));
    expect(res.status).toBe(200);
    expect((await res.json()).config).toEqual(config);
    expect(upserts).toHaveLength(1);
    expect(JSON.parse(upserts[0].value)).toEqual(config);
  });

  it('accepts a partial config (older callers send a subset) and drops unknown keys', async () => {
    const { PUT } = await import('@/app/api/reminder-config/route');
    const res = await PUT(put({ config: { teamDays: [3], workoutHour: 20, junk: { a: 1 } } }));
    expect(res.status).toBe(200);
    expect(JSON.parse(upserts[0].value)).toEqual({ teamDays: [3], workoutHour: 20 });
  });

  const bad: Array<[string, unknown]> = [
    ['no config', {}],
    ['config is a string', { config: 'x' }],
    ['config is an array', { config: [1, 2] }],
    ['teamDays not an array', { config: { teamDays: 2 } }],
    ['teamDays out of range', { config: { teamDays: [7] } }],
    ['teamDays duplicated', { config: { teamDays: [2, 2] } }],
    ['hour as text', { config: { workoutHour: '18' } }],
    ['hour out of range', { config: { workoutHour: 24 } }],
    ['slot without enabled', { config: { dayBefore: { hour: 8 } } }],
    ['slot hour fractional', { config: { eveningBefore: { enabled: true, hour: 8.5 } } }],
    ['location not a string', { config: { location: 5 } }],
  ];
  it.each(bad)('rejects %s with 400 and a fixed message, writing nothing', async (_label, body) => {
    const { PUT } = await import('@/app/api/reminder-config/route');
    const res = await PUT(put(body));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid reminder config', code: 'bad_request' });
    expect(upserts).toHaveLength(0);
  });

  it('rejects a body that is not JSON with the same 400', async () => {
    const { PUT } = await import('@/app/api/reminder-config/route');
    const res = await PUT(put('{not json'));
    expect(res.status).toBe(400);
    expect(upserts).toHaveLength(0);
  });
});
