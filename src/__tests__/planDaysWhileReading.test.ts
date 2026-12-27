// P-13: the days a reading has finished are there while it still runs, for the coach whose reading it is. No AI service: the
// model's answer is a script that is given piece by piece. Synthetic plans only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { daysReader } from '@/lib/ai/finished-days';

const h = vi.hoisted(() => ({
  db: null as unknown, me: 'c1', on: true, wait: null as Promise<void> | null, asked: [] as string[],
  /** One script for each call to the model: a piece of text, or something that happens between two pieces. */
  calls: [] as Array<Array<string | (() => unknown)>>, listened: 0,
}));
vi.mock('@anthropic-ai/sdk', () => ({ default: class {
  messages = { stream: () => {
    const script = h.calls.shift() ?? [], hear: Array<(t: string) => void> = [];
    return {
      on: (_e: string, f: (t: string) => void) => { h.listened++; hear.push(f); },
      finalMessage: async () => {
        let text = '';
        for (const s of script) {
          if (typeof s === 'string') { text += s; for (const f of hear) f(s); } else await s();
        }
        return { content: [{ type: 'text', text }] };
      },
    };
  } };
} }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (f: string, who: string) => { h.asked.push(`${f} ${who}`); await h.wait; return h.on && f === 'plan_days_while_reading'; } }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => ({})), notifyAthletes: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db }));
vi.mock('@/lib/plan-builder/route-helpers', async (orig) => ({ ...(await orig<object>()), staff: async () => ({ denied: null, me: h.me }) }));
const { runParseJob } = await import('@/lib/plan-builder/server');
const route = await import('@/app/api/plan-builder/parse-jobs/[id]/route');

const NOW = Date.parse('2026-12-25T10:00:00Z');
const COLUMNS = ['id', 'week_start', 'input_kind', 'created_by', 'status', 'stage', 'started_at', 'finished_at', 'error', 'error_code', 'result', 'created_at'];
let db: ReturnType<typeof createMemoryDb>, fail: ((q: { op: string }) => boolean) | null;
const day = (d: number, name: string, note = '') => JSON.stringify({ dayOfWeek: d, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'open', notes: note }] });
const job = () => db.tables.plan_parse_jobs[0];
const p = { params: Promise.resolve({ id: 'j1' }) };
const settle = () => new Promise((r) => setTimeout(r, 0));
const look = async (me = 'c1') => { await settle(); h.me = me; return (await route.GET(new Request('http://x') as never, p)).json(); };
const run = () => runParseJob(db.client as never, 'j1', { text: 'תוכנית שאף קורא אחר לא מבין 12 ??' }, 'c1', '2026-12-27');
const seen: Array<unknown> = [];
const peek = (me?: string) => async () => { seen.push((await look(me)).daysSoFar); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  Object.assign(h, { on: true, wait: null, me: 'c1', asked: [], calls: [], listened: 0 }); seen.length = 0; fail = null;
  db = createMemoryDb({ schema: { plan_parse_jobs: COLUMNS }, fail: (q) => (fail?.(q) ? { code: '57014', message: 'timeout' } : null) });
  h.db = db.client;
  db.tables.plan_parse_jobs.push({ id: 'j1', week_start: '2026-12-27', input_kind: 'text', created_by: 'c1', status: 'queued', stage: 'upload', result: { file: 'hash' }, started_at: null, finished_at: null, error: null, error_code: null, created_at: new Date(NOW).toISOString() });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the days that are finished in half an answer', () => {
  const all = (text: string, size: number) => { const read = daysReader(), out: unknown[] = []; for (let i = 0; i < text.length; i += size) { const d = read(text.slice(i, i + size)); if (d) out.push(d); } return out; };
  const text = `{"workouts": [${day(0, 'קלה', 'ציטוט " וסוגר } ] וגם \\ בפנים')}, ${day(2, 'חימום')}, ${day(2, 'אינטרוולים')}, ${day(4, 'טמפו')}]}`;
  it.each([[1], [7], [10_000]])('in pieces of %i: a day with two parts comes whole, and the last one at the end of the list', (size) => {
    const out = all(text, size);
    expect(out.at(-1)).toEqual([{ dayOfWeek: 0, names: ['קלה'] }, { dayOfWeek: 2, names: ['חימום', 'אינטרוולים'] }, { dayOfWeek: 4, names: ['טמפו'] }]);
    if (size === 1) expect(out).toHaveLength(3);
    expect(out.every((d) => !JSON.stringify(d).includes('"חימום"]'))).toBe(true);
  });
  it('words around it, a workout with no day or no name, and an answer that is no plan: nothing made up', () => {
    expect(all('```json\n{"workouts":[{"name":"x"},{"dayOfWeek":9,"name":"y"},{"dayOfWeek":1,"name":" "},{"dayOfWeek":3,"name":"טוב"}]}\n```', 3)).toEqual([[{ dayOfWeek: 3, names: ['טוב'] }]]);
    expect(all('אי אפשר לקרוא את זה {"error": [1, 2]}', 2)).toEqual([]);
  });
});

describe('a reading that runs', () => {
  it('its coach sees the finished days, names alone; at the end the result takes their place', async () => {
    h.calls = [['{"workouts": [', day(0, 'קלה', 'סוד'), ',', peek(), day(2, 'טמפו'), peek(), ']', peek(), '}']];
    await run();
    expect(seen).toEqual([undefined, [{ dayOfWeek: 0, names: ['קלה'] }], [{ dayOfWeek: 0, names: ['קלה'] }, { dayOfWeek: 2, names: ['טמפו'] }]]);
    const end = await look();
    expect(end).toMatchObject({ status: 'done', result: { workouts: [{ dayOfWeek: 0 }, { dayOfWeek: 2 }] } });
    expect(end).not.toHaveProperty('daysSoFar');
    expect(job().result).not.toHaveProperty('days');
    expect(h.asked).toEqual(['plan_days_while_reading c1']);
  });
  it('another coach who has its number does not, and there is still no result', async () => {
    h.calls = [['{"workouts": [', day(0, 'קלה'), ',', day(1, 'ב'), async () => { seen.push(await look('c2'), await look('c1')); }, ']}']];
    await run();
    expect(seen[0]).toMatchObject({ status: 'running' });
    expect(seen[0]).not.toHaveProperty('result');
    expect(seen[0]).not.toHaveProperty('daysSoFar');
    expect(seen[1]).toMatchObject({ status: 'running', daysSoFar: [{ dayOfWeek: 0, names: ['קלה'] }] });
    expect(seen[1]).not.toHaveProperty('result');
  });
  it('the file is still known by its hash, so it is not read twice', async () => {
    h.calls = [['{"workouts": [', day(0, 'קלה'), ',', day(1, 'ב'), async () => { await settle(); seen.push({ ...(job().result as object) }); }, ']}']];
    await run();
    expect(seen).toEqual([{ file: 'hash', days: [{ dayOfWeek: 0, names: ['קלה'] }] }]);
  });
  it('the answer was cut and is asked for again: the days go, and start over', async () => {
    h.calls = [['{"workouts": [', day(0, 'ישן'), ',', day(1, 'ב'), peek(), ',{'], [peek(), '{"workouts": [', day(0, 'חדש'), ',', day(3, 'ג'), peek(), ']}']];
    await run();
    expect(seen).toEqual([[{ dayOfWeek: 0, names: ['ישן'] }], undefined, [{ dayOfWeek: 0, names: ['חדש'] }]]);
    expect(job()).toMatchObject({ status: 'done' });
  });
  it('failed for good: no days are left, in the answer or in the row', async () => {
    const half = ['{"workouts": [', day(0, 'קלה'), ',', day(1, 'ב'), ',{'];
    h.calls = [half, half];
    await run();
    expect(await look()).toMatchObject({ status: 'failed', error: { code: 'parse_failed' } });
    expect(await look()).not.toHaveProperty('result');
    expect(await look()).not.toHaveProperty('daysSoFar');
    expect(job().result).toEqual({ file: 'hash' });
  });
  it('stopped by the coach: nothing is written after it, and its days are gone', async () => {
    h.calls = [['{"workouts": [', day(0, 'קלה'), ',', day(1, 'ב'), async () => { await settle(); await route.DELETE(new Request('http://x') as never, p); seen.push(await look()); }, ',', day(2, 'ג'), ']}']];
    await run();
    expect(seen[0]).not.toHaveProperty('daysSoFar');
    expect(job()).toMatchObject({ status: 'cancelled', result: { file: 'hash' } });
  });
  it('a reading whose server was cut: its days are not shown for ever', async () => {
    Object.assign(job(), { status: 'running', result: { file: 'hash', days: [{ dayOfWeek: 0, names: ['קלה'] }] } });
    expect((await look()).daysSoFar).toHaveLength(1);
    vi.setSystemTime(NOW + 7 * 60_000);
    expect(await look()).not.toHaveProperty('daysSoFar');
  });
  it('the days could not be written: the reading itself goes on', async () => {
    h.calls = [['{"workouts": [', day(0, 'קלה'), ',', day(1, 'ב'), () => { fail = (q) => q.op === 'update'; }, ',', day(2, 'ג'), ',', day(3, 'ד'), async () => { await settle(); fail = null; }, ']}']];
    await run();
    expect(job()).toMatchObject({ status: 'done', result: { workouts: [{}, {}, {}, {}] } });
  });
});

it('the switch is off: the model is not listened to, and the row is written as before', async () => {
  h.on = false;
  h.calls = [['{"workouts": [', day(0, 'קלה'), ',', day(1, 'ב'), async () => { seen.push(await look(), { ...(job().result as object) }); }, ']}']];
  await run();
  expect(h.listened).toBe(0);
  expect(seen[0]).not.toHaveProperty('daysSoFar');
  expect(seen[1]).toEqual({ file: 'hash' });
  expect(job()).toMatchObject({ status: 'done' });
});

it('no answer about the switch within two seconds: read as with the switch off', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW });
  h.wait = new Promise(() => {});
  h.calls = [['{"workouts": [', day(0, 'קלה'), ',', day(1, 'ב'), ']}']];
  const done = run();
  await vi.advanceTimersByTimeAsync(1_900);
  expect(h.calls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(200);
  await done;
  expect(h.listened).toBe(0);
  expect(job()).toMatchObject({ status: 'done', result: { workouts: [{}, {}] } });
});
