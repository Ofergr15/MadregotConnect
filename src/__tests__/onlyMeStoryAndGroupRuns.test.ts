import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** `only_me_everywhere` in two more places, through the real handlers: a teammate's birthday story and the card of a run together. Synthetic people. */
const h = vi.hoisted(() => ({ db: null as unknown as { client: unknown }, user: {} as Record<string, unknown> }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireAthlete: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()), requireMember: async () => null, resolveVerifiedCaller: async () => ({ denied: null, caller: h.user }),
}));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'c1' }));
vi.mock('@/lib/stories/access', () => ({ defaultAccessDeps: () => ({}), storyAccess: async () => ({ allowed: true, preview: false, tester: false, instance: null }) }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), hiddenFromCaller: async () => false }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: null, hidden: new Set(), sees: () => true }) }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => ({ ids: new Set(), failed: false }) }));
vi.mock('@/lib/privacy/hidden-areas', async (orig) => ({ ...(await orig<object>()), loadRouteAreas: async () => ({ of: () => [] }) }));
vi.mock('@/lib/privacy/route-trim', async (orig) => ({ ...(await orig<object>()), routeForViewer: (route: unknown) => route }));
vi.mock('@/lib/share/mask-server', () => ({ readYearShareHidden: async () => [] }));
vi.mock('@/lib/share/picture-route', () => ({ pictureMoment: async (_db: unknown, _id: string, moment: unknown) => moment }));
vi.mock('@/lib/runs/meetups-server', async (orig) => ({
  ...(await orig<object>()),
  rosterFull: async () => ({
    people: new Map(['ann', 'ben', 'cat'].map((id) => [id, { id, name: id, avatarUrl: null }])),
    groupOf: new Map(['ann', 'ben', 'cat'].map((id) => [id, 'g1'])),
  }),
}));

import { GET as storyGet } from '@/app/api/birthday-year/route';
import { GET as groupRunsGet } from '@/app/api/runs/meetups/group-runs/route';

const member = (who: string) => ({ athleteId: who, groupId: 'g1', isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] });
const COACH = { ...member('coach'), isStaff: true, role: 'coach', roles: ['coach'] };
let db: ReturnType<typeof createMemoryDb>;
let marksDown = false;
const isMarksRead = (q: { table: string; columns?: string }) => q.table === 'feed_items' && /activity_id, author_athlete_id, athlete_activities/.test(q.columns ?? '');
const marksRead = () => db.log.filter(isMarksRead).length;
const turn = (enabled: boolean) => { db.tables.feature_enablements = [{ feature: 'only_me_everywhere', scope_type: 'club', scope_id: '*', enabled }]; };
const answer = async (who: Record<string, unknown>, ask: () => Promise<Response>) => {
  h.user = who;
  const r = await ask();
  expect(r.status).toBe(200);
  return r.json();
};

const ROUTE = Array.from({ length: 30 }, (_, i) => ({ lat: 32 + i * 0.001, lng: 34.8 }));
const run = (id: string, who: string, start: string, distance: number, duration: number) => ({
  id, athlete_id: who, activity_type: 'running', activity_name: `name of ${id}`, start_time: start, distance, duration, elevation_gain: 10, calories: 100,
  route_preview: ROUTE, route_preview_hd: null, laps: null, splits: null,
});
const card = (id: string, who: string, visibility: string) => ({ id: `f-${id}`, activity_id: id, author_athlete_id: who, visibility, payload: null, deleted_at: null });

beforeEach(() => {
  marksDown = false;
  vi.useFakeTimers({ now: new Date('2026-12-15T10:00:00Z'), toFake: ['Date'] });
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
      feed_items: Object.keys(card('', '', '')),
      athlete_activities: Object.keys(run('', '', '', 0, 0)),
      athletes: ['id', 'name', 'avatar_url', 'birth_date', 'gender', 'coach_id'],
      app_settings: ['key', 'value'],
      athlete_pr_exclusions: ['athlete_id', 'activity_id', 'bucket_key'],
      run_meetups: ['id', 'date', 'start_time', 'status', 'host_athlete_id', 'visibility', 'plan_id', 'lat', 'lng', 'place_label', 'area_label'],
      run_meetup_requests: ['meetup_id', 'athlete_id', 'status'],
      run_meetup_invites: ['meetup_id', 'athlete_id'],
      run_meetup_activities: ['meetup_id', 'activity_id', 'athlete_id', 'created_at'],
    },
    fail: (q) => (marksDown && isMarksRead(q) ? { code: 'XX000', message: 'down' } : null),
  });
  h.db = db;
  turn(true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); });

describe('a birthday story opened by somebody else', () => {
  let n = 0;
  let owner = '';
  const story = async (who: Record<string, unknown>) => (await answer(who, () => storyGet(new Request(`http://x/api/birthday-year?athleteId=${owner}`)))).story;
  const COPY = 'copy';
  beforeEach(() => {
    owner = `runner-${n += 1}`; // the year is kept in memory by runner
    db.tables.athletes.push({ id: owner, name: 'Run Ner', avatar_url: null, birth_date: '1990-12-14', gender: null, coach_id: 'c1' });
    // The marathon three times: marked, a copy 20 seconds off, a copy an hour off. Then a half and a ten.
    db.tables.athlete_activities.push(
      run('marked', owner, '2026-03-01T06:00:00', 42_250, 10_500), run(COPY, owner, '2026-03-01T06:00:20', 42_400, 10_510), run('hour-off', owner, '2026-03-01T07:00:00', 42_260, 10_500),
      run('half', owner, '2026-05-01T06:00:00', 21_150, 5400), run('ten', owner, '2026-06-01T06:00:00', 10_050, 2400),
    );
    db.tables.feed_items.push(card('marked', owner, 'private'), card(COPY, owner, 'club'), card('half', owner, 'club'));
    db.tables.app_settings.push({
      key: `birthday_year:${owner}:2026-12-14`,
      value: JSON.stringify({ message: 'hi', momentSeconds: 10_480, momentTitle: 'Big race', photos: { intro: 'i.jpg', moment: 'm.jpg' } }),
    });
  });
  const full = { stats: { runs: 3, longest: { km: 42.4 }, moment: { key: 'fm', activityId: COPY, seconds: 10_480 } }, config: { momentTitle: 'Big race', photos: { moment: 'm.jpg' } } };

  it('off: the whole year as today, and the marks are not read', async () => {
    turn(false);
    const seen = await story(member('ben'));
    expect(seen).toMatchObject(full);
    expect(seen).toEqual({ ...(await story(COACH)) });
    expect(marksRead()).toBe(0);
  });

  it('on: counted without the marked run and its copies, and nothing about it is left', async () => {
    const seen = await story(member('ben'));
    expect(seen.stats).toMatchObject({ runs: 2, longest: { km: 21.2, name: 'name of half' }, moment: { key: 'hm', activityId: 'half', seconds: 5400 } });
    expect(seen.stats.bests.map((b: { key: string }) => b.key)).not.toContain('fm');
    expect(seen.stats.runDates).toEqual(['2026-05-01', '2026-06-01']);
    expect(seen.config).toEqual({ message: 'hi', photos: { intro: 'i.jpg' } });
    expect(JSON.stringify(seen)).not.toMatch(/marked|copy|hour-off|Big race|2026-03-01/);
  });

  it('on: the runner and staff get all of it, also right after a teammate, and the teammate right after them', async () => {
    for (const who of [member('ben'), member(owner), COACH, member('ben')]) {
      const seen = await story(who);
      if (who.athleteId === 'ben') expect(seen.stats.runs).toBe(2);
      else expect(seen).toMatchObject(full);
    }
  });

  it('on: opening the run again brings it back at once', async () => {
    expect((await story(member('ben'))).stats.runs).toBe(2);
    db.tables.feed_items.find((f) => f.activity_id === 'marked')!.visibility = 'club';
    expect(await story(member('ben'))).toMatchObject(full);
  });

  it('on, the marks not read: no single run is named; the runner still gets all', async () => {
    marksDown = true;
    const seen = await story(member('ben'));
    expect(seen.stats).toMatchObject({ bests: [], longest: null, moment: null });
    expect(JSON.stringify(seen)).not.toMatch(/marked|"copy|Big race|m\.jpg/);
    expect(await story(member(owner))).toMatchObject(full);
  });
});

describe('the card of a run together', () => {
  const ask = () => groupRunsGet(new Request('http://x/api/runs/meetups/group-runs?days=7'));
  const ids = async (who: Record<string, unknown>) => {
    const { groupRuns } = await answer(who, ask);
    return groupRuns.flatMap((g: { runners: Array<{ activityId: string }> }) => g.runners.map((r) => r.activityId)).sort();
  };
  beforeEach(() => {
    db.tables.run_meetups.push({ id: 'm1', date: '2026-12-14', start_time: '06:00', status: 'open', host_athlete_id: 'ben', visibility: 'club', plan_id: null, lat: null, lng: null, place_label: null, area_label: null });
    for (const who of ['ann', 'cat']) db.tables.run_meetup_requests.push({ meetup_id: 'm1', athlete_id: who, status: 'accepted' });
    db.tables.athlete_activities.push(run('ann-marked', 'ann', '2026-12-14T06:00:00', 10_000, 3000));
    // The run that was linked is the other copy, the one without the mark.
    for (const [id, who] of [['ann-copy', 'ann'], ['ben-run', 'ben'], ['cat-run', 'cat']]) {
      db.tables.athlete_activities.push(run(id, who, '2026-12-14T06:00:20', 10_050, 3010));
      db.tables.run_meetup_activities.push({ meetup_id: 'm1', activity_id: id, athlete_id: who, created_at: '2026-12-14T09:00:00' });
      db.tables.feed_items.push(card(id, who, 'club'));
    }
    db.tables.feed_items.push(card('ann-marked', 'ann', 'private'));
  });

  it('off: the copy is on the card as today, and the marks are not read', async () => {
    turn(false);
    expect(await ids(member('ben'))).toEqual(['ann-copy', 'ben-run', 'cat-run']);
    expect(await answer(member('ben'), ask)).not.toHaveProperty('missing');
    expect(marksRead()).toBe(0);
  });

  it('on: the copy is not on a teammate\'s card; the runner and staff see it', async () => {
    expect(await ids(member('ben'))).toEqual(['ben-run', 'cat-run']);
    for (const who of [member('ann'), COACH]) expect(await ids(who)).toEqual(['ann-copy', 'ben-run', 'cat-run']);
  });

  it('on, the marks not read: no cards, and the answer says so', async () => {
    marksDown = true;
    expect(await answer(member('ben'), ask)).toEqual({ groupRuns: [], missing: ['marks'] });
  });
});
