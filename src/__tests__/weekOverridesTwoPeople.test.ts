import { beforeEach, describe, expect, it } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { changeOverrides } from '@/lib/week-setup/server';
import { withOverride } from '@/lib/week-setup/model';

/** All of the week's changes live in one settings row: two saves at once, and the later one erased the other. */
const WEEK = '2026-12-20', KEY = 'week_notif_overrides';
let db: ReturnType<typeof createMemoryDb>;
beforeEach(() => { db = createMemoryDb({ schema: { app_settings: ['key', 'value', 'updated_at'] }, unique: { app_settings: [['key']] } }); });
const save = (slot: string, title: string) => changeOverrides(db.client, (s) => withOverride(s, WEEK, slot, { title }, WEEK));
const stored = () => JSON.parse(db.tables.app_settings.find((r) => r.key === KEY)!.value)[WEEK];

describe('two people save at once', () => {
  it('both changes stay, on a row that exists', async () => {
    db.tables.app_settings.push({ key: KEY, value: '{}', updated_at: '2026-12-20T08:00:00+00:00' });
    await Promise.all([save('dayBefore:2', 'a'), save('eveningBefore:2', 'b'), save('dayBefore:5', 'c')]);
    expect(stored()).toEqual({ 'dayBefore:2': { title: 'a' }, 'eveningBefore:2': { title: 'b' }, 'dayBefore:5': { title: 'c' } });
  });
  it('and on the very first save, with no row yet', async () => {
    await Promise.all([save('dayBefore:2', 'a'), save('eveningBefore:2', 'b')]);
    expect(stored()).toEqual({ 'dayBefore:2': { title: 'a' }, 'eveningBefore:2': { title: 'b' } });
  });
  it('a row that keeps moving ends in an error, not in a lost change', async () => {
    db.tables.app_settings.push({ key: KEY, value: '{}', updated_at: 'x' });
    let n = 0;
    await expect(changeOverrides(db.client, (s) => { n += 1; db.tables.app_settings[0].updated_at = `y${n}`; return s; })).rejects.toThrow(/busy/);
  });
});
