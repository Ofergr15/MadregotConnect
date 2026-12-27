import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads, type ReadCall } from './helpers/failing-reads';

/**
 * GET/POST /api/packs/:id/attendance when a read fails. A save used to go through without the watch's runners and
 * answer as if all was well, so a practice of 13 was kept as the one marked by hand.
 */

let db: ReturnType<typeof createMemoryDb>;
let fails: (table: string, calls: ReadCall[]) => boolean;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client, (t, c) => fails(t, c)) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requirePackLeader: async () => ({ denied: null, caller: { athleteId: 'm1', isStaff: false, isSuperUser: false } }),
}));
vi.mock('@/lib/athletes/test-caller-scope', async (orig) => ({ ...(await orig<object>()), callerVisibility: async () => ({ sees: () => true }) }));

const { GET, POST } = await import('@/app/api/packs/[id]/attendance/route');
const { israelToday } = await import('@/lib/utils');

const TODAY = israelToday();
const ctx = { params: Promise.resolve({ id: 'p' }) };
const url = `http://x/api/packs/p/attendance?date=${TODAY}`;
const get = () => GET(new Request(url), ctx);
const save = () => POST(new Request('http://x/api/packs/p/attendance', {
  method: 'POST', body: JSON.stringify({ date: TODAY, marks: [{ athleteId: 'm3', status: 'present' }] }),
}), ctx);
const stored = () => db.tables.pack_attendance.map((r) => `${r.athlete_id}:${r.source}`).sort();
type Row = { athleteId: string; status: string | null };
const present = (body: { rows: Row[] }) => body.rows.filter((r) => r.status === 'present').map((r) => r.athleteId).sort();

beforeEach(() => {
  fails = () => false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ unique: { pack_attendance: [['pack_id', 'session_date', 'athlete_id']] }, schema: {
    groups: ['id', 'name'],
    athletes: ['id', 'name', 'avatar_url', 'last_seen_at', 'status', 'group_id'],
    pack_attendance: ['pack_id', 'session_date', 'athlete_id', 'status', 'source', 'watch_note', 'marked_by', 'marked_at'],
    day_sessions: ['session_date', 'start_time', 'place', 'title', 'pack_paces', 'published_at'],
    weekly_plans: ['id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts', 'created_at'],
    athlete_activities: ['id', 'athlete_id', 'start_time', 'distance'],
  } });
  db.tables.groups.push({ id: 'p', name: 'Group 1' });
  for (const n of [1, 2, 3]) db.tables.athletes.push({ id: `m${n}`, name: `M${n}`, avatar_url: null, last_seen_at: null, status: 'active', group_id: 'p' });
  db.tables.day_sessions.push({ session_date: TODAY, start_time: '05:30', place: null, title: 'Tempo', pack_paces: [], published_at: `${TODAY}T00:00:00Z` });
  for (const n of [1, 2]) db.tables.athlete_activities.push({ id: `r${n}`, athlete_id: `m${n}`, start_time: `${TODAY}T05:40:00+00:00`, distance: 12_000 });
});

describe('saving the register', () => {
  it('everything read: the watch and the hand are both kept', async () => {
    expect((await save()).status).toBe(200);
    expect(stored()).toEqual(['m1:watch', 'm2:watch', 'm3:leader']);
  });

  it.each(['athlete_activities', 'day_sessions', 'pack_attendance'])('%s not read: an error, and nothing is saved', async (table) => {
    fails = (t, c) => t === table && c[0][0] === 'select';
    expect((await save()).status).toBe(500);
    expect(stored()).toEqual([]);
  });
});

describe('showing the register', () => {
  it('the runs not read: the marks stay, and the answer says the watch is missing', async () => {
    db.tables.pack_attendance.push({ pack_id: 'p', session_date: TODAY, athlete_id: 'm3', status: 'present', source: 'leader', watch_note: null });
    const whole = await (await get()).json();
    expect(present(whole)).toEqual(['m1', 'm2', 'm3']);
    expect(whole.watchMissing).toBeUndefined();
    fails = (t) => t === 'athlete_activities';
    const part = await (await get()).json();
    expect(present(part)).toEqual(['m3']);
    expect(part.watchMissing).toBe(true);
    expect(part.planRead).toBeUndefined();
  });

  it('the practice not read: the answer says so, because `session: null` alone is "no practice that day"', async () => {
    fails = (t) => t === 'day_sessions';
    expect(await (await get()).json()).toMatchObject({ session: null, watchMissing: true, planRead: false });
  });

  it('the marks not read: an error, not an unmarked list', async () => {
    fails = (t) => t === 'pack_attendance';
    expect((await get()).status).toBe(500);
  });
});
