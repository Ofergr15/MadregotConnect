import { describe, expect, it, vi } from 'vitest';

/**
 * Sentry WEB-6: an N+1 on athlete_activities in cron/tick. The story runners (birthday every
 * tick from 06:00, annual from Dec 31) loaded each due story's year on its own — one
 * athlete_activities read per person, every tick, and again on the next tick for everyone the
 * push skipped (no runs, under the minimum). The runs are now read once for all due stories
 * (chunked by 50 ids) and each story takes its window from that pool.
 */
vi.mock('@/lib/notifications/copy', () => ({ birthdayYearCopy: (_l: string, p: { name: string; km: number }) => ({ title: `🎂 ${p.name}`, body: `${p.km}` }) }));
vi.mock('@/lib/prs/exclusions-store', () => ({ readPrExclusions: async () => undefined, isExcluded: () => false }));

const { runBirthdayStoryPushes, runAnnualStoryPushes } = await import('@/lib/stories/runners');
const server = await import('@/lib/birthday-year/server');
type Settings = import('@/lib/stories/gate').StorySettingsRow;

const birthday: Settings = { feature: 'birthday', state: 'all', send_push: true, feed_post: true, generate_at: '07:00', weekday: null, annual_date: null, display_days: 7, min_runs: 1 };
const annual: Settings = { ...birthday, feature: 'annual', generate_at: '18:00', annual_date: '12-31', display_days: 31 };

type Row = Record<string, unknown>;

/** A PostgREST stand-in that records every athlete_activities query it is asked. */
function fakeDb(tables: Record<string, Row[]>) {
  const activityQueries: Array<{ athleteIds: unknown[] }> = [];
  return {
    tables,
    activityQueries,
    from(table: string) {
      const preds: Array<(r: Row) => boolean> = [];
      let ids: unknown[] = [];
      let range: [number, number] | null = null;
      let op: 'select' | 'update' = 'select';
      let patch: Row = {};
      const rows = () => (tables[table] ||= []);
      const run = () => {
        if (table === 'athlete_activities') activityQueries.push({ athleteIds: ids });
        let hit = rows().filter((r) => preds.every((p) => p(r)));
        if (op === 'update') for (const r of hit) Object.assign(r, patch);
        hit = [...hit].sort((a, b) => String(a.start_time ?? '').localeCompare(String(b.start_time ?? '')) || String(a.id ?? '').localeCompare(String(b.id ?? '')));
        if (range) hit = hit.slice(range[0], range[1] + 1);
        return { data: hit.map((r) => ({ ...r })), error: null };
      };
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (k: string, v: unknown) => { if (k === 'athlete_id') ids = [v]; preds.push((r) => r[k] === v); return b; },
        not: (k: string, _o: string, v: unknown) => { preds.push((r) => r[k] !== v && r[k] !== undefined); return b; },
        in: (k: string, vs: unknown[]) => { if (k === 'athlete_id') ids = vs; preds.push((r) => vs.includes(r[k])); return b; },
        is: (k: string, v: unknown) => { preds.push((r) => (r[k] ?? null) === v); return b; },
        gte: (k: string, v: string) => { preds.push((r) => String(r[k]) >= v); return b; },
        lte: (k: string, v: string) => { preds.push((r) => String(r[k]) <= v); return b; },
        order: () => b, limit: () => b,
        range: (a: number, z: number) => { range = [a, z]; return b; },
        maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: null }; },
        update: (p: Row) => { op = 'update'; patch = p; return b; },
        upsert: async (row: Row) => { rows().push({ pushed_at: null, ...row }); return { error: null }; },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
      };
      return b;
    },
  };
}

const athlete = (id: string, birth: string | null) => ({ id, name: `${id} x`, avatar_url: null, birth_date: birth, gender: null, coach_id: undefined as unknown, status: 'active' });

function runs(athleteId: string, days: string[]): Row[] {
  return days.map((d, i) => ({ id: `${athleteId}-${i}`, athlete_id: athleteId, activity_type: 'running', activity_name: 'Run', start_time: `${d}T06:00:00+00:00`, distance: 10000 + i * 100, duration: 3000 + i, elevation_gain: 20, calories: 500 }));
}

async function withCoach() {
  const { COACH_ID } = await import('@/lib/constants');
  return COACH_ID;
}

describe('story runners read athlete_activities once, not once per story (WEB-6)', () => {
  it('birthday: three due stories → one activities read, and the same stories as reading each alone', async () => {
    const coach = await withCoach();
    const people = ['dana', 'noa', 'idan'].map((id) => ({ ...athlete(id, '1990-10-19'), coach_id: coach }));
    const acts = [...runs('dana', ['2026-01-10', '2026-05-02', '2026-10-01']), ...runs('noa', ['2025-11-01', '2026-10-18']), ...runs('idan', [])];
    const db = fakeDb({ athletes: people, athlete_activities: acts, story_instances: [], app_settings: [] });
    const loaded: Array<{ id: string; km: number; runs: number }> = [];
    const sent: string[] = [];
    const d = {
      readSettings: async () => birthday,
      gateMany: async (_f: string, ids: string[]) => new Set(ids),
      loadBirthday: async (dbx: never, id: string, today: string, pool?: import('@/lib/birthday-year/server').YearRowsPool | null) => {
        const s = await server.loadStory(dbx, id, today, { lookbackDays: 31, pool });
        if (s) loaded.push({ id, km: s.stats.km, runs: s.stats.runs });
        return s;
      },
      loadAnnual: async () => null,
      preload: server.preloadYearRows,
      notify: async (o: { athleteId: string }) => { sent.push(o.athleteId); },
    };
    const at = new Date('2026-10-19T04:10:00Z'); // 07:10 Israel
    await runBirthdayStoryPushes(db as never, at, { already: async () => false, markFired: async () => {} }, d as never);
    expect(db.activityQueries).toHaveLength(1);
    expect(new Set(db.activityQueries[0].athleteIds as string[])).toEqual(new Set(['dana', 'noa', 'idan']));
    expect(sent.sort()).toEqual(['dana', 'noa']);

    // Same numbers as the per-story read (a fresh db, so the 10-minute year cache is not hit).
    const solo = fakeDb({ athletes: people.map((p) => ({ ...p })), athlete_activities: acts.map((a) => ({ ...a })), app_settings: [] });
    for (const l of loaded) {
      const alone = await server.loadStory(solo as never, l.id, '2026-10-20', { lookbackDays: 31 });
      expect({ id: l.id, km: alone!.stats.km, runs: alone!.stats.runs }).toEqual(l);
    }
  });

  it('annual: every active member in one read', async () => {
    const coach = await withCoach();
    const people = Array.from({ length: 7 }, (_, i) => ({ ...athlete(`m${i}`, null), coach_id: coach }));
    const acts = people.flatMap((p, i) => runs(p.id, i % 2 ? ['2026-03-01', '2026-12-20'] : []));
    const db = fakeDb({ athletes: people, athlete_activities: acts, story_instances: [] });
    const sent: string[] = [];
    const d = {
      readSettings: async () => annual,
      gateMany: async (_f: string, ids: string[]) => new Set(ids),
      loadBirthday: async () => null,
      loadAnnual: (dbx: never, id: string, year: number, today: string, pool?: import('@/lib/birthday-year/server').YearRowsPool | null) => server.loadAnnualStory(dbx, id, year, today, pool),
      preload: server.preloadYearRows,
      notify: async (o: { athleteId: string }) => { sent.push(o.athleteId); },
    };
    await runAnnualStoryPushes(db as never, new Date('2026-12-31T16:10:00Z'), { already: async () => false, markFired: async () => {} }, d as never);
    expect(db.activityQueries).toHaveLength(1);
    expect(sent.sort()).toEqual(['m1', 'm3', 'm5']);
  });

  it('a failed batched read falls back to each story reading its own', async () => {
    const coach = await withCoach();
    const db = fakeDb({ athletes: [{ ...athlete('dana', '1990-10-19'), coach_id: coach }], athlete_activities: runs('dana', ['2026-02-02']), story_instances: [], app_settings: [] });
    const sent: string[] = [];
    const d = {
      readSettings: async () => birthday,
      gateMany: async (_f: string, ids: string[]) => new Set(ids),
      loadBirthday: (dbx: never, id: string, today: string, pool?: import('@/lib/birthday-year/server').YearRowsPool | null) => server.loadStory(dbx, id, today, { lookbackDays: 31, pool }),
      loadAnnual: async () => null,
      preload: async () => { throw new Error('boom'); },
      notify: async (o: { athleteId: string }) => { sent.push(o.athleteId); },
    };
    await runBirthdayStoryPushes(db as never, new Date('2026-10-19T04:10:00Z'), { already: async () => false, markFired: async () => {} }, d as never);
    expect(sent).toEqual(['dana']);
  });
});
