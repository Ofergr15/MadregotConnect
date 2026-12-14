import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Owner 01.12: the app's Valencia countdowns (feed band and tab) count to race_live_config.race_start_at. A member
 * with race_live OFF got `{enabled:false}` and no gun, so their app fell back to the organiser's 08:15 while a
 * flagged member's counted to the real start. The off answer now carries `startAt` (null when unset), additively.
 * Synthetic ids only.
 */

const EVENT = uid();
const FAN = uid();
const START = '2026-12-06T08:00:00.000Z';   // 09:00 Madrid — not the organiser's 08:15

const flag = { on: false };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: FAN, isStaff: false, isSuperUser: false, role: 'runner', email: 'x' } }),
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flag.on, enablementRows: async () => [] }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET: BOARD } = await import('@/app/api/race-live/[eventId]/route');
const { raceStartAt } = await import('@/lib/race-live/server');
const ctx = { params: Promise.resolve({ eventId: EVENT }) };
const board = async () => (await BOARD(new Request('http://x') as never, ctx)).json();

function seed(start: string | null, withRow = true) {
  db = createMemoryDb({
    schema: { race_live_config: ['event_id', 'source', 'active', 'last_polled_at', 'poll_from', 'poll_to', 'race_start_at'] },
  });
  if (withRow) db.tables.race_live_config.push({ event_id: EVENT, source: 'manual', active: false, last_polled_at: null, poll_from: null, poll_to: null, race_start_at: start });
}

beforeEach(() => { flag.on = false; seed(START); });

describe('GET /api/race-live/{eventId} with race_live off', () => {
  it('answers enabled:false WITH the gun', async () => {
    expect(await board()).toEqual({ enabled: false, startAt: START });
  });
  it('startAt null when unset or when the event has no config row', async () => {
    seed(null);
    expect(await board()).toEqual({ enabled: false, startAt: null });
    seed(null, false);
    expect(await board()).toEqual({ enabled: false, startAt: null });
  });
  it('no runners, nothing else leaks', async () => {
    const body = await board();
    expect(Object.keys(body).sort()).toEqual(['enabled', 'startAt']);
  });
});

describe('raceStartAt (contract: the same field name and value the on-board sends as startAt)', () => {
  it('reads race_live_config.race_start_at', async () => {
    expect(await raceStartAt(db.client as never, EVENT)).toBe(START);
    expect(await raceStartAt(db.client as never, uid())).toBeNull();
  });
});
