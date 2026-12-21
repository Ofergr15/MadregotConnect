import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * cronPaused() — the move's cron kill switch (lib/cron-pause.ts). Paused only on
 * app_settings `cron_paused` = exactly 'on'; every failure fails OPEN so the club's
 * reminders keep running. (cronPause.test.ts checks that every cron route asks it.)
 */
type Answer = { data: unknown; error: unknown } | (() => never);

let answer: Answer = { data: null, error: null };
const calls: Array<{ table?: string; select?: string; eq?: [string, unknown] }> = [];
let clientThrows = false;

function fakeClient() {
  if (clientThrows) throw new Error('no service key');
  const call: (typeof calls)[number] = {};
  calls.push(call);
  const q = {
    select(cols: string) { call.select = cols; return q; },
    eq(col: string, val: unknown) { call.eq = [col, val]; return q; },
    async maybeSingle() {
      if (typeof answer === 'function') answer();
      return answer;
    },
  };
  return { from(table: string) { call.table = table; return q; } };
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeClient() }));

const { cronPaused } = await import('@/lib/cron-pause');

beforeEach(() => {
  answer = { data: null, error: null };
  calls.length = 0;
  clientThrows = false;
});

describe('cronPaused', () => {
  it("is paused when cron_paused is 'on'", async () => {
    answer = { data: { value: 'on' }, error: null };
    await expect(cronPaused()).resolves.toBe(true);
  });

  it('reads the cron_paused row of app_settings, value column only', async () => {
    answer = { data: { value: 'on' }, error: null };
    await cronPaused();
    expect(calls).toEqual([{ table: 'app_settings', select: 'value', eq: ['key', 'cron_paused'] }]);
  });

  it("is not paused when the value is 'off'", async () => {
    answer = { data: { value: 'off' }, error: null };
    await expect(cronPaused()).resolves.toBe(false);
  });

  it.each([['ON'], [' on'], ['on '], ['true'], ['1'], ['']])("only the exact string 'on' pauses (%j does not)", async (value) => {
    answer = { data: { value }, error: null };
    await expect(cronPaused()).resolves.toBe(false);
  });

  it.each([[true], [1], [null], [undefined], [{ on: true }]])('a non-string value %j does not pause', async (value) => {
    answer = { data: { value }, error: null };
    await expect(cronPaused()).resolves.toBe(false);
  });

  it('is not paused when the row is missing', async () => {
    answer = { data: null, error: null };
    await expect(cronPaused()).resolves.toBe(false);
  });

  it('fails open on a read error (supabase answers { error })', async () => {
    answer = { data: null, error: { message: 'relation "app_settings" does not exist' } };
    await expect(cronPaused()).resolves.toBe(false);
  });

  it('fails open when the query throws', async () => {
    answer = () => { throw new Error('fetch failed'); };
    await expect(cronPaused()).resolves.toBe(false);
  });

  it('fails open when the client cannot be built', async () => {
    clientThrows = true;
    await expect(cronPaused()).resolves.toBe(false);
  });

  it('reads fresh each call (no caching across a toggle)', async () => {
    answer = { data: { value: 'on' }, error: null };
    await expect(cronPaused()).resolves.toBe(true);
    answer = { data: { value: 'off' }, error: null };
    await expect(cronPaused()).resolves.toBe(false);
    expect(calls).toHaveLength(2);
  });
});
