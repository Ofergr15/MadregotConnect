import { describe, expect, it } from 'vitest';
import { isRoutineSync } from '@/lib/activities/recent';
import { errorStatus } from '@/lib/garmin/auth-guard';

const now = new Date('2026-12-23T10:00:00Z');
const minutesAgo = '2026-12-23T09:55:00Z';

describe('isRoutineSync: may a run synced days late still be news?', () => {
  it('yes, when the last sync was recent and most of the list was already stored', () => {
    expect(isRoutineSync({ lastSyncAt: minutesAgo, stored: 98, added: 2 }, now)).toBe(true);
  });
  it.each([
    ['the first sync', { lastSyncAt: null, stored: 0, added: 100 }],
    ['the retry after a first sync that failed half way', { lastSyncAt: minutesAgo, stored: 0, added: 100 }],
    ['the same, after the import stored its overlap', { lastSyncAt: minutesAgo, stored: 10, added: 90 }],
    ['a reconnect after months', { lastSyncAt: '2026-08-01T00:00:00Z', stored: 70, added: 30 }],
    ['no sync time known', { lastSyncAt: undefined, stored: 98, added: 2 }],
    ['a broken sync time', { lastSyncAt: 'x', stored: 98, added: 2 }],
  ])('no: %s', (_label, sync) => {
    expect(isRoutineSync(sync, now)).toBe(false);
  });
});

describe('errorStatus reads garmin-connect\'s text, strictly', () => {
  it('its own prefix only', () => {
    expect(errorStatus(new Error('ERROR: (429), Too Many Requests, {}'))).toBe(429);
    expect(errorStatus({ response: { status: 503 }, message: 'ERROR: (429), x' })).toBe(503);
  });
  it.each(['Track (429)', 'Request 429 failed', 'saving "ERROR: (429), run"', 'ERROR: 429', 'ERROR: (4290), x'])('not %s', (message) => {
    expect(errorStatus(new Error(message))).toBeUndefined();
  });
});
