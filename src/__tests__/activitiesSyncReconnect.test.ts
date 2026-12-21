import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A dead Garmin or Strava credential used to come back from "Sync" as "everything is up
 * to date": the routes put the refusal only in free-text `results[].error`, which the page
 * deliberately ignores (it also carries "No runs. Types found: cycling"). The routes now
 * mark it `authFailed`, and the page says to reconnect instead.
 */
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const page = read('src/app/(app)/dashboard/activities/page.tsx');

describe('activities sync on a dead credential', () => {
  it('both sync routes report a refused credential as authFailed', () => {
    expect(read('src/app/api/strava/sync-activities/route.ts')).toMatch(/refreshRefused \? \{ authFailed: true \} : \{\}\),\s*error: refreshRefused \? 'Token refresh failed'/);
    expect(read('src/app/api/garmin/sync-activities/route.ts')).toMatch(/authFailed \? \{ authFailed: true \}/);
  });

  it('the page reads authFailed for this athlete and says reconnect before "failed" or "up to date"', () => {
    const sync = page.slice(page.indexOf('const syncNow = async'), page.indexOf('const syncAndFetch = async'));
    expect(sync).toMatch(/r\.athleteId === id && r\.authFailed/);
    const order = ['kind: \'new\'', 'kind: \'reconnect\'', 'kind: \'failed\'', 'kind: \'upToDate\''].map(k => sync.lastIndexOf(k));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(page.match(/t\('syncReconnect', \{ provider: syncStatus\.provider \}\)/g)).toHaveLength(2);
  });

  it('has the message in both languages', () => {
    for (const l of ['he', 'en']) {
      expect(JSON.parse(read(`messages/${l}.json`)).activities.syncReconnect).toContain('{provider, select,');
    }
  });
});
