import { beforeEach, describe, expect, it, vi } from 'vitest';

// A mark typed one way finds the same mark written another way, in events and in runs, and nothing that only looks alike.
const like = (pattern: string, text: string | null) => new RegExp(`^${[...pattern].map((c) => (c === '%' ? '.*' : c === '_' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`, 'i').test(text ?? '');
const day = new Date().toISOString();
const run = (id: string, activity_name: string) => ({ id, athlete_id: 'me', start_time: day, activity_name, distance: 9000, average_pace: 300, garmin_activity_id: 1, workout_title: null });
const event = (id: string, name: string, location = 'x') => ({ id, name, location, kind: 'race', date: '2099-01-01' });
let RUNS: Array<ReturnType<typeof run>> = [];
let EVENTS: Array<ReturnType<typeof event>> = [];

function from(table: string) {
  let pattern: string | null = null;
  let max = 1000;
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'ilike', 'order', 'gte', 'neq', 'eq', 'in']) b[m] = () => b;
  b.or = (f: string) => { const m = /ilike\."((?:[^"\\]|\\.)*)"/.exec(f); if (m) pattern = m[1].replace(/\\(.)/g, '$1'); return b; };
  b.limit = (n: number) => { max = n; return b; };
  b.maybeSingle = async () => ({ data: null, error: null });
  const rows = (): unknown[] => {
    if (table === 'athletes') return [{ id: 'me', name: 'Me Runner', status: 'active' }];
    if (pattern === null) return [];
    if (table === 'athlete_activities') return RUNS.filter((r) => like(pattern!, r.activity_name)).slice(0, max);
    if (table === 'events') return EVENTS.filter((e) => like(pattern!, e.name) || like(pattern!, e.location)).slice(0, max);
    return [];
  };
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'me', isStaff: false, isSuperUser: false } }) }));
vi.mock('@/lib/auth/pending-athletes', () => ({ pendingAthleteIds: async () => new Set() }));
vi.mock('@/lib/photos/drive-browse', () => ({ THUMB: 480, signedImageUrl: () => '', listPhotoFolders: async () => [] }));
vi.mock('@/lib/photos/mirror', () => ({ mirroredUrls: async () => ({ thumb: {}, full: {}, lqip: {} }) }));
const { GET } = await import('@/app/api/search/route');
const { quoteSearch } = await import('@/lib/search/quotes');

const ids = async (q: string) => {
  const r = await (await GET(new Request(`http://x/api/search?q=${encodeURIComponent(q)}`))).json();
  return { events: r.events.map((e: { id: string }) => e.id), runs: r.runs.runs.map((x: { id: string }) => x.id) };
};
beforeEach(() => { RUNS = []; EVENTS = []; });

describe('marks', () => {
  it('double marks: straight, curly and gershayim find each other, in both directions', async () => {
    EVENTS = [event('e1', '10 ק״מ בפארק'), event('e2', '5 ק"מ בפארק'), event('e3', '3 ק”מ'), event('no', '7 קומ')];
    RUNS = [run('r1', '10 ק״מ'), run('r2', '10 ק"מ'), run('no', '10 קום')];
    for (const mark of ['"', '״', '”', '“']) {
      expect(await ids(`ק${mark}מ`)).toEqual({ events: ['e1', 'e2', 'e3'], runs: ['r1', 'r2'] });
    }
  });
  it('single marks, also in the place of an event', async () => {
    EVENTS = [event('e1', "Runner's day"), event('e2', 'x', 'ג׳בל'), event('e3', 'x', "ג'בל")];
    RUNS = [run('r1', 'ג’וג קל'), run('r2', 'ג׳וג'), run('no', 'גזוג')];
    expect((await ids('runner’s')).events).toEqual(['e1']);
    for (const mark of ["'", '׳', '’']) {
      expect((await ids(`ג${mark}בל`)).events).toEqual(['e2', 'e3']);
      expect((await ids(`ג${mark}וג`)).runs).toEqual(['r1', 'r2']);
    }
  });
  it('rows that only look alike to the database do not push out the ones that answer', async () => {
    EVENTS = [...Array.from({ length: 12 }, (_, i) => event(`no${i}`, '12 דקה')), event('yes', '12 דק׳')];
    expect((await ids("דק'")).events).toEqual(['yes']);
  });
  it('without a mark nothing changes, and typed wildcards stay letters', async () => {
    expect(quoteSearch('a_b%')).toMatchObject({ pattern: '%a\\_b\\%%', marks: false });
    expect(quoteSearch('a').keeps(null)).toBe(true);
    EVENTS = [event('e1', 'חצי מרתון')];
    expect((await ids('מרתון')).events).toEqual(['e1']);
  });
});
