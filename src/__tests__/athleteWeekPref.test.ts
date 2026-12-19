// lib/athletes/week-pref — whose week start an athlete's numbers are cut on.
// Settings rev 3 removed the personal week start: the flag is off, every athlete
// gets the Monday (watch) week, and athletes.week_start_day is never read.
import { describe, expect, it } from 'vitest';
import { PERSONAL_WEEK_START_ENABLED, readWeekStartDay } from '@/lib/athletes/week-pref';
import { MONDAY_WEEK, SUNDAY_WEEK } from '@/lib/utils';
import { createMemoryDb } from './helpers/memory-db';

/** A client that records every table it is asked for, and fails the test's query if one runs. */
function spyClient() {
  const tables: string[] = [];
  const client = {
    from(table: string) {
      tables.push(table);
      throw new Error(`unexpected query on ${table}`);
    },
  };
  return { client: client as never, tables };
}

describe('PERSONAL_WEEK_START_ENABLED', () => {
  it('is off (settings rev 3)', () => {
    expect(PERSONAL_WEEK_START_ENABLED).toBe(false);
  });
});

describe('readWeekStartDay (flag off)', () => {
  it('answers the Monday week', async () => {
    const { client } = spyClient();
    await expect(readWeekStartDay(client, 'athlete-1')).resolves.toBe(MONDAY_WEEK);
    expect(MONDAY_WEEK).toBe(1);
  });

  it('does not query the database at all', async () => {
    const { client, tables } = spyClient();
    await readWeekStartDay(client, 'athlete-1');
    expect(tables).toEqual([]);
  });

  it('ignores a stored Sunday preference (the column stays for history only)', async () => {
    const db = createMemoryDb({ schema: { athletes: ['id', 'week_start_day'] } });
    db.tables.athletes.push({ id: 'sunday-athlete', week_start_day: SUNDAY_WEEK });
    await expect(readWeekStartDay(db.client, 'sunday-athlete')).resolves.toBe(MONDAY_WEEK);
    expect(db.log).toEqual([]);
  });

  it('answers Monday before migration 119 too (column missing), without a query', async () => {
    const db = createMemoryDb({ schema: { athletes: ['id'] } });
    await expect(readWeekStartDay(db.client, 'x')).resolves.toBe(MONDAY_WEEK);
    expect(db.log).toEqual([]);
  });

  it('answers Monday for an unknown or empty athlete id', async () => {
    const { client } = spyClient();
    await expect(readWeekStartDay(client, '')).resolves.toBe(MONDAY_WEEK);
    await expect(readWeekStartDay(client, 'no-such-athlete')).resolves.toBe(MONDAY_WEEK);
  });

  it('does not touch the client even when it is null', async () => {
    await expect(readWeekStartDay(null as never, 'athlete-1')).resolves.toBe(MONDAY_WEEK);
  });
});
