import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_CLEAR, confirmationPhrase, executeYouthGpsPurge, findYouthAthletes, formatPlan, planYouthGpsPurge,
  runYouthGpsPurgeCli, YOUTH_GPS_ACTIVITY_COLUMNS, YOUTH_GPS_DRY_RUN_SQL, type YouthGpsBackup,
} from '@/lib/youth/gps-purge';

/**
 * The youth GPS purge script (owner 15.12). Run against an in-memory fake of the Supabase client. It pins:
 *  - dry-run is the default: it reads, prints per table / column / bucket, and never writes
 *  - youth = is_youth OR role u21, and adults are never touched
 *  - --execute = backup first, then the typed phrase, then the purge; a wrong phrase or a failed read changes nothing
 */

type Row = Record<string, unknown>;
type Err = { message: string; code?: string } | null;

function fakeDb(tables: Record<string, Row[]>, files: Record<string, Record<string, string>>, opts: { failTable?: string; noIsYouth?: boolean } = {}) {
  const writes: string[] = [];
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    let op: 'select' | 'update' | 'delete' = 'select';
    let values: Row = {};
    let range: [number, number] | null = null;
    let err: Err = null;
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (c: string, v: unknown) => {
        if (opts.noIsYouth && c === 'is_youth') err = { message: 'column athletes.is_youth does not exist', code: '42703' };
        filters.push((r) => r[c] === v); return b;
      },
      in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return b; },
      not: (c: string, _op: 'is', _v: null) => { filters.push((r) => r[c] != null); return b; },
      order: () => b,
      range: (a: number, z: number) => { range = [a, z]; return b; },
      update: (v: Row) => { op = 'update'; values = v; return b; },
      delete: () => { op = 'delete'; return b; },
      then: (res: (x: { data: unknown; error: Err }) => unknown, rej?: (e: unknown) => unknown) => {
        if (opts.failTable === table) return Promise.resolve({ data: null, error: { message: 'timeout' } }).then(res, rej);
        if (err) return Promise.resolve({ data: null, error: err }).then(res, rej);
        const rows = tables[table];
        if (!rows) return Promise.resolve({ data: null, error: { message: `relation "${table}" does not exist`, code: '42P01' } }).then(res, rej);
        let hit = rows.filter((r) => filters.every((f) => f(r)));
        if (op === 'update') { writes.push(`update ${table}`); for (const r of hit) Object.assign(r, values); }
        if (op === 'delete') { writes.push(`delete ${table}`); tables[table] = rows.filter((r) => !hit.includes(r)); }
        if (range) hit = hit.slice(range[0], range[1] + 1);
        return Promise.resolve({ data: hit.map((r) => ({ ...r })), error: null }).then(res, rej);
      },
    };
    return b;
  };
  const storage = {
    from: (bucket: string) => ({
      list: async (prefix: string) => {
        if (!files[bucket]) return { data: null, error: { message: 'Bucket not found' } };
        return { data: Object.keys(files[bucket]).filter((p) => p.startsWith(`${prefix}/`)).map((p) => ({ name: p.slice(prefix.length + 1) })), error: null };
      },
      download: async (path: string) => ({ data: { text: async () => files[bucket][path] }, error: null }),
      remove: async (paths: string[]) => { writes.push(`remove ${bucket}`); for (const p of paths) delete files[bucket][p]; return { data: paths.map((name) => ({ name })), error: null }; },
    }),
  };
  return { db: { from, storage } as never, writes, tables, files };
}

const gps = { start_lat: 32.1, start_lng: 34.8, end_lat: 32.2, end_lng: 34.9, location_name: 'Yarkon', gps_points: [{ lat: 1, lng: 2 }], has_polyline: true, strava_gpx_url: 'storage:run-gpx/y1/9.gpx', route_preview: [1], route_preview_hd: [1] };
const noGps = Object.fromEntries(YOUTH_GPS_ACTIVITY_COLUMNS.map((c) => [c, c === 'has_polyline' ? false : null]));

function world() {
  return fakeDb(
    {
      athletes: [
        { id: 'y1', is_youth: true, role: 'runner' },
        { id: 'y2', is_youth: true, role: 'u21' },
        { id: 'y3', is_youth: true, role: 'u21' }, // youth with nothing stored
        { id: 'adult', is_youth: false, role: 'runner' },
      ],
      athlete_activities: [
        { id: 'a1', athlete_id: 'y1', distance: 10000, ...gps },
        { id: 'a2', athlete_id: 'y1', distance: 5000, ...noGps, location_name: 'Park' },
        { id: 'a3', athlete_id: 'y2', distance: 8000, ...noGps, start_lat: 31, start_lng: 35 },
        { id: 'a4', athlete_id: 'y3', distance: 3000, ...noGps },
        { id: 'adult-run', athlete_id: 'adult', distance: 12000, ...gps },
      ],
      race_positions: [{ event_id: 'e', athlete_id: 'y2', lat: 1, lon: 2 }, { event_id: 'e', athlete_id: 'adult', lat: 3, lon: 4 }],
      race_entries: [{ event_id: 'e', athlete_id: 'y2', livetrack_url: 'https://livetrack/x' }, { event_id: 'e', athlete_id: 'adult', livetrack_url: 'https://lt/a' }],
      run_meetups: [{ id: 'm', host_athlete_id: 'y1' }],
    },
    {
      'run-gpx': { 'y1/9.gpx': '<gpx/>', 'y1/notes.txt': 'x', 'adult/1.gpx': '<gpx/>' },
      'run-chat': { 'y2/7.gpx': '<gpx old/>', 'adult/2.gpx': '<gpx/>' },
    },
  );
}

describe('who is youth', () => {
  it('is_youth OR role u21', async () => {
    const { db } = world();
    expect((await findYouthAthletes(db)).ids).toEqual(['y1', 'y2', 'y3']);
  });
  it('before migration 414 (no is_youth column): role u21 only, with a note', async () => {
    const { db } = fakeDb({ athletes: [{ id: 'y2', role: 'u21' }, { id: 'x', role: 'runner' }] }, {}, { noIsYouth: true });
    const r = await findYouthAthletes(db);
    expect(r.ids).toEqual(['y2']);
    expect(r.notes[0]).toMatch(/migration 414/);
  });
  it('a failed youth read throws: never a silent 0', async () => {
    const { db } = fakeDb({}, {}, { failTable: 'athletes' });
    await expect(findYouthAthletes(db)).rejects.toThrow(/read failed/);
  });
});

describe('dry run (the default)', () => {
  it('counts per column / bucket / table and the youth affected; adults never counted', async () => {
    const { db } = world();
    const plan = await planYouthGpsPurge(db);
    expect(plan.youthAthletes).toEqual(['y1', 'y2', 'y3']);
    expect(plan.affectedAthletes).toEqual(['y1', 'y2']);
    expect(plan.activityRows).toEqual(['a1', 'a2', 'a3']);
    expect(plan.activityColumns).toMatchObject({ start_lat: 2, location_name: 2, gps_points: 1, has_polyline: 1, strava_gpx_url: 1, route_preview_hd: 1 });
    expect(plan.gpxFiles).toEqual([{ bucket: 'run-gpx', path: 'y1/9.gpx' }, { bucket: 'run-chat', path: 'y2/7.gpx' }]);
    expect(plan.racePositions).toBe(1);
    expect(plan.raceLivetrackLinks).toBe(1);
    expect(plan.meetupsHosted).toBe(1);
    const text = formatPlan(plan);
    expect(text).toContain('youth athletes with stored GPS/location: 2');
    expect(text).toContain('athlete_activities.start_lat IS NOT NULL: 2');
    expect(text).toContain('athlete_activities.has_polyline = true: 1');
    expect(text).toContain('storage run-gpx: 1 .gpx file(s)');
    expect(text).toContain('storage run-chat: 1 .gpx file(s)');
    expect(text).toContain('NOT purged');
  });
  it('the CLI with no flags writes nothing and never asks', async () => {
    const w = world();
    const out: string[] = [];
    let asked = false;
    const code = await runYouthGpsPurgeCli({
      db: w.db, argv: [], log: (l) => out.push(l),
      ask: async () => { asked = true; return ''; }, writeBackup: async () => { throw new Error('no backup in a dry run'); },
    });
    expect(code).toBe(0);
    expect(asked).toBe(false);
    expect(w.writes).toEqual([]);
    expect(out[0]).toMatch(/DRY RUN/);
    expect(w.tables.athlete_activities.find((r) => r.id === 'a1')).toMatchObject(gps);
  });
  it('a missing table is 0 with a note, not an error', async () => {
    const w = world();
    delete (w.tables as Record<string, unknown>).race_positions;
    const plan = await planYouthGpsPurge(w.db);
    expect(plan.racePositions).toBe(0);
    expect(plan.errors).toEqual([]);
    expect(plan.notes.join()).toMatch(/race_positions missing/);
  });
  it('--sql prints the read-only SQL and connects to nothing', async () => {
    const out: string[] = [];
    expect(await runYouthGpsPurgeCli({ db: null as never, argv: ['--sql'], log: (l) => out.push(l), ask: async () => '', writeBackup: async () => '' })).toBe(0);
    expect(out[0]).toBe(YOUTH_GPS_DRY_RUN_SQL);
    expect(YOUTH_GPS_DRY_RUN_SQL).not.toMatch(/\b(UPDATE|DELETE|INSERT|DROP|ALTER|TRUNCATE)\b/i);
    for (const c of YOUTH_GPS_ACTIVITY_COLUMNS) expect(YOUTH_GPS_DRY_RUN_SQL).toContain(c);
  });
});

describe('--execute', () => {
  const run = async (w: ReturnType<typeof world>, typed: (phrase: string) => string, order: string[] = []) => {
    const out: string[] = [];
    let backup: YouthGpsBackup | null = null;
    const code = await runYouthGpsPurgeCli({
      db: w.db, argv: ['--execute', '--backup-dir=/tmp/x'], log: (l) => out.push(l),
      ask: async (q) => { order.push('ask'); return typed(q.match(/"(.+)"/)![1]); },
      writeBackup: async (b, dir) => { order.push(`backup ${w.writes.length}`); backup = b; return dir; },
      now: () => new Date('2026-12-15T05:00:00Z'),
    });
    return { code, out, backup: backup as YouthGpsBackup | null };
  };

  it('a wrong confirmation changes nothing (after the backup was taken)', async () => {
    const w = world();
    const order: string[] = [];
    const r = await run(w, () => 'yes', order);
    expect(r.code).toBe(1);
    expect(order).toEqual(['backup 0', 'ask']);
    expect(w.writes).toEqual([]);
    expect(r.out.join('\n')).toMatch(/REFUSED: the confirmation did not match/);
  });
  it('the phrase carries the count of youth affected', async () => {
    const { db } = world();
    expect(confirmationPhrase(await planYouthGpsPurge(db))).toBe('DELETE GPS FOR 2 YOUTH');
  });
  it('backup first, then the typed phrase, then it clears the youth only', async () => {
    const w = world();
    const order: string[] = [];
    const r = await run(w, (phrase) => phrase, order);
    expect(r.code).toBe(0);
    expect(order).toEqual(['backup 0', 'ask']); // the backup was written before any write
    expect(r.backup!.activities.map((a) => a.id).sort()).toEqual(['a1', 'a2', 'a3']);
    expect(r.backup!.activities.find((a) => a.id === 'a1')).toMatchObject(gps);
    expect(r.backup!.gpx).toEqual([{ bucket: 'run-gpx', path: 'y1/9.gpx', content: '<gpx/>' }, { bucket: 'run-chat', path: 'y2/7.gpx', content: '<gpx old/>' }]);
    expect(r.backup!.racePositions).toHaveLength(1);
    expect(r.backup!.raceEntries).toHaveLength(1);
    // youth: place/route gone, the run itself kept
    for (const id of ['a1', 'a2', 'a3']) expect(w.tables.athlete_activities.find((x) => x.id === id)).toMatchObject({ ...ACTIVITY_CLEAR });
    expect(w.tables.athlete_activities.find((x) => x.id === 'a1')).toMatchObject({ distance: 10000 });
    expect(w.files['run-gpx']).toEqual({ 'y1/notes.txt': 'x', 'adult/1.gpx': '<gpx/>' });
    expect(w.files['run-chat']).toEqual({ 'adult/2.gpx': '<gpx/>' });
    expect(w.tables.race_positions.map((p) => p.athlete_id)).toEqual(['adult']);
    expect(w.tables.race_entries.find((e) => e.athlete_id === 'y2')).toMatchObject({ livetrack_url: null });
    // adults untouched
    expect(w.tables.athlete_activities.find((x) => x.id === 'adult-run')).toMatchObject(gps);
    expect(w.tables.race_entries.find((e) => e.athlete_id === 'adult')).toMatchObject({ livetrack_url: 'https://lt/a' });
    // meetups are reported only
    expect(w.tables.run_meetups).toHaveLength(1);
    // the after-report shows nothing left
    const after = r.out.slice(r.out.indexOf('After:')).join('\n');
    expect(after).toContain('youth athletes with stored GPS/location: 0');
  });
  it('refuses when a read failed: no backup, no question, no write', async () => {
    const w = world();
    const base = w.db as unknown as { from: (t: string) => unknown };
    const from = base.from;
    base.from = (t: string) => (t === 'race_entries' ? fakeDb({}, {}, { failTable: 'race_entries' }).db : { from }).from(t);
    const order: string[] = [];
    const r = await run(w, (p) => p, order);
    expect(r.code).toBe(1);
    expect(order).toEqual([]);
    expect(w.writes).toEqual([]);
    expect(r.out.join('\n')).toMatch(/ERROR: race_entries.livetrack_url: timeout/);
  });
  it('executeYouthGpsPurge never reaches outside the plan', async () => {
    const w = world();
    const plan = await planYouthGpsPurge(w.db);
    plan.gpxFiles.push({ bucket: 'run-gpx', path: 'adult/1.gpx' }); // a tampered plan
    await executeYouthGpsPurge(w.db, plan);
    expect(w.files['run-gpx']['adult/1.gpx']).toBe('<gpx/>');
  });
});
