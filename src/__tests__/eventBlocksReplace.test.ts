import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { replaceBlocks } from '@/lib/events/server';

/** R128-06: the parts of an event's page were deleted and then written, so a write that failed left the page empty. */
const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
let db: ReturnType<typeof createMemoryDb>;
let fail: (q: { op: string }) => boolean;
/** How many parts the page has whenever something is about to be written. */
let seen: number[];
const texts = (e = 'e1') => db.tables.event_blocks.filter((b) => b.event_id === e).sort((a, b) => a.position - b.position).map((b) => b.config.text);
const blocks = (...t: string[]) => t.map((text) => ({ kind: 'free_text', enabled: true, config: { text } })) as never;
const save = (...t: string[]) => replaceBlocks(db.client, 'e1', blocks(...t));

beforeEach(async () => {
  fail = () => false; seen = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    schema: { event_blocks: ['id', 'event_id', 'kind', 'position', 'enabled', 'config', 'created_at'] },
    fail: (q) => { seen.push(texts().length); return fail(q) ? TIMEOUT : null; },
  });
  await save('a', 'b');
  await replaceBlocks(db.client, 'e2', blocks('other'));
  seen = [];
});

it('replaced, in order, with no moment when the page is empty; another event is not touched', async () => {
  await save('c', 'd', 'e');
  expect(texts()).toEqual(['c', 'd', 'e']);
  expect(Math.min(...seen)).toBeGreaterThan(0);
  expect(texts('e2')).toEqual(['other']);
});
it('saved with no parts: they go', async () => {
  await save();
  expect(texts()).toEqual([]);
});
it.each(['select', 'insert', 'delete'])('the %s fails: an error, and the page is as it was', async (op) => {
  let once = false;
  fail = (q) => q.op === op && !once && (once = true);
  await expect(save('c', 'd')).rejects.toBe(TIMEOUT);
  expect(texts()).toEqual(['a', 'b']);
});
it('the old ones went but the answer was lost: saved, the new ones stay', async () => {
  const from = db.client.from.bind(db.client);
  db.client.from = (t: string) => { const q = from(t); const del = q.delete.bind(q); q.delete = () => { const d = del(); const then = d.then.bind(d); d.then = (ok: any, no: any) => then(() => ({ data: null, error: TIMEOUT })).then(ok, no); return d; }; return q; };
  await save('c', 'd');
  expect(texts()).toEqual(['c', 'd']);
});
it('nor can it be seen whether they went: an error, and nothing is taken off the page', async () => {
  let deleted = false;
  fail = (q) => { if (q.op === 'delete') deleted = true; return deleted; };
  await expect(save('c')).rejects.toBe(TIMEOUT);
  expect(texts()).toEqual(expect.arrayContaining(['a', 'b', 'c']));
});
it('nothing can be deleted: an error, and the next save puts it right', async () => {
  fail = (q) => q.op === 'delete';
  await expect(save('c')).rejects.toBe(TIMEOUT);
  expect(texts()).toEqual(expect.arrayContaining(['a', 'b']));
  fail = () => false;
  await save('c');
  expect(texts()).toEqual(['c']);
});
