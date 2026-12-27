import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { club, db, decide, FAST, fastRun, FIRST, MATE, ME, NOW, OLD, run, state, tenK as tenKm, turn } from './helpers/approval-db';

/** `club_result_approval` on: what each screen about one runner says while a result of theirs waits (design RESULT-APPROVAL-27-12, S3). */
let caller: Record<string, unknown> = {};
const pushed = vi.hoisted(() => [] as unknown[]);
const staff = vi.hoisted(() => ({ told: [] as Array<{ kind: string; tag?: string }>, fails: false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (job: () => void) => job() }));
vi.mock('@/lib/push', async (o) => ({ ...(await o<object>()), notifyAthlete: async (p: unknown) => { pushed.push(p); } }));

vi.mock('@/lib/notifications/staff', async (o) => ({ ...(await o<object>()), notifyStaff: async (p: { kind: string; tag?: string }) => {
  if (staff.fails) throw new Error('push is down');
  staff.told.push(p); return { recipients: 1, sent: 1 };
} }));

import { decide as decideAsAdmin } from '@/lib/result-approval/admin';
import { getClubRecords, markClubRecordsStale } from '@/lib/prs/club-records-store';
import { notifyNewRecords, postCardOnApproval } from '@/lib/prs/new-record-alert';
import { cheerSuggestions } from '@/lib/publish/server';
import { publicYear } from '@/lib/result-approval/readers';
import type { YearStats } from '@/lib/birthday-year/stats';
import * as analysis from '@/app/api/activities/analysis/route';
import * as runRecords from '@/app/api/athletes/[id]/records/run/[activityId]/route';
import * as stats from '@/app/api/athletes/[id]/stats/route';
import * as prs from '@/app/api/athletes/prs/route';
import * as progress from '@/app/api/records/progress/route';
import * as season from '@/app/api/season/next/route';

type Body = Record<string, any>;
const as = (athleteId: string, role = 'runner') => { caller = { athleteId, role, roles: [role], isStaff: role !== 'runner', isSuperUser: false }; };
const req = (path: string) => new Request(`http://x/api/${path}`);
const body = async (p: Promise<Response>): Promise<Body> => { const r = await p; expect(r.status).toBe(200); return r.json(); };
const tenK = async () => (await body(prs.GET(req(`athletes/prs?athleteId=${ME}`)))).distanceBests.find((b: Body) => b.key === '10k');
const profile = (qs = '') => body(stats.GET(req(`s${qs}`), { params: Promise.resolve({ id: ME }) }));
const ofRun = (activityId: string) => body(runRecords.GET(req('r'), { params: Promise.resolve({ id: ME, activityId }) }));
const analysed = async (activityId: string) => (await body(analysis.GET(req(`a?activityId=${activityId}`)))).prs['10k'];
const rows = () => state.t.result_approvals.filter((r) => r.athlete_id === ME && r.status === 'waiting');
const cards = () => state.t.feed_items.filter((f) => f.payload?.kind === 'personal_record');

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
  club(); pushed.length = 0; staff.told = []; staff.fails = false;
  turn(true); await getClubRecords(db); // the first table: everything in it is approved
  fastRun();
});
afterAll(() => { vi.useRealTimers(); });
const recompute = async () => { await markClubRecordsStale(db); await getClubRecords(db); };

describe('the runner', () => {
  it('sees the time at once, that it waits, and the place of the public one', async () => {
    as(ME);
    expect(await tenK()).toMatchObject({ seconds: 2300, clubRank: 13, approval: { state: 'waiting', publicSeconds: 2500 } });
    expect((await body(prs.GET(req(`athletes/prs?athleteId=${ME}`)))).distanceBests.find((b: Body) => b.key === '5k').approval).toBeNull();
    await recompute();
    expect(await tenK()).toMatchObject({ seconds: 2300, clubRank: 13, approval: { state: 'waiting', publicSeconds: 2500 } });
    const p = await profile();
    expect([p.prs.find((x: Body) => x.key === '10k').seconds, p.prHistory['10k'].length]).toEqual([2300, 3]);
  });

  it('an admin is told, a coach sees the time and no mark', async () => {
    as(MATE, 'admin'); expect((await tenK()).approval.state).toBe('waiting');
    as(MATE, 'coach'); const seen = await tenK();
    expect(seen).toMatchObject({ seconds: 2300, clubRank: 13 }); expect(seen).not.toHaveProperty('approval');
  });

  it('turned down, only me, approved', async () => {
    as(ME); await recompute();
    decide(FAST, 'rejected'); expect((await tenK()).approval).toEqual({ state: 'not_in_table', publicSeconds: 2500 });
    decide(FAST, 'approved'); await recompute(); expect(await tenK()).toMatchObject({ seconds: 2300, clubRank: 1, approval: null });
    state.t.result_approvals = state.t.result_approvals.filter((r) => r.activity_id !== FAST);
    state.t.feed_items = [{ id: 'f', activity_id: FAST, visibility: 'private', payload: null }]; await recompute();
    expect((await tenK()).approval).toEqual({ state: 'private', publicSeconds: 2500 });
  });

  it('their curve, their season and the run page keep the real best', async () => {
    as(ME); await recompute();
    const p = await body(progress.GET(req('p?distance=10k')));
    expect([p.breaks.at(-1).seconds, p.mine[0].seconds, p.series.at(-1)]).toEqual([2300, 2300, 2300]);
    expect((await body(season.GET(req('s')))).ending.prs).toBe(3);
    expect((await analysed(FAST)).seconds).toBe(2500);
    expect((await analysed(OLD)).seconds).toBe(2300); // not "a new record" on a slower run
  });
});

describe('a teammate', () => {
  it('finds the waiting time in no record, history, year best or run', async () => {
    for (const again of [false, true]) {
      if (again) await recompute();
      as(MATE); const p = await profile();
      const records = JSON.stringify([p.prs, p.prHistory, p.prYearBests, p.prExcluded]);
      expect(records).not.toMatch(new RegExp(`2300|${FAST}`));
      expect(p.prs.find((x: Body) => x.key === '10k')).toMatchObject({ seconds: 2500, activityId: OLD });
      expect(p.recentRuns[0].id).toBe(FAST); // the run itself stays where it was
      expect((await ofRun(FAST)).records).toEqual([]);
      expect((await ofRun(OLD)).records).toMatchObject([{ bucket: '10k', seconds: 2500, current: true, instead: { activityId: FIRST } }]);
      expect(await analysed(FAST)).toBeNull(); // nothing to beat, so no "new record"
      as(ME); expect(JSON.stringify((await profile('?as=member')).prs)).not.toContain('2300');
    }
    decide(FAST, 'approved'); await recompute(); as(MATE);
    expect((await profile()).prs.find((x: Body) => x.key === '10k').seconds).toBe(2300);
    expect((await ofRun(FAST)).records).toHaveLength(1);
    expect((await analysed(FAST)).seconds).toBe(2500);
  });

  it('a turned down run does not come back through its copy', async () => {
    await recompute(); decide(FAST, 'rejected');
    state.t.athlete_activities.push({ ...run(ME, '00000000-0000-4000-8000-000000000009', 2299, '2026-12-26'), source: 'strava' });
    as(MATE); expect((await profile()).prs.find((x: Body) => x.key === '10k').seconds).toBe(2500);
  });

  it('a result far from the top is shown at once', async () => {
    state.t.athlete_activities = state.t.athlete_activities.filter((r) => r.id !== FAST);
    state.t.athlete_activities.push(run(ME, FAST, 2480, '2026-12-26'));
    as(MATE); expect((await profile()).prs.find((x: Body) => x.key === '10k').seconds).toBe(2480);
    as(ME); expect((await tenK()).approval).toBeNull();
  });

  it('a stated time waits too', async () => {
    state.t.athlete_pr_overrides = [{ athlete_id: ME, bucket_key: '10k', seconds: 2200, achieved_on: '2025-05-05', note: null, hidden: false }];
    as(MATE); expect(JSON.stringify((await profile()).prs)).not.toMatch(/2200|2300/);
    as(ME); expect(await tenK()).toMatchObject({ seconds: 2200, approval: { state: 'waiting', publicSeconds: 2500 } });
  });

  it('the year story leaves out the waiting best and its run', async () => {
    const half = '00000000-0000-4000-8000-000000000021';
    state.t.athlete_activities.push({ ...run(ME, half, 0, '2026-04-01'), distance: 21097, duration: 7000 });
    const best = { key: '10k', seconds: 2300, date: '2026-12-26', activityId: FAST };
    const year = { bests: [best, { key: 'hm', seconds: 7000, date: '2026-04-01', activityId: half }], moment: { key: 'hm', activityId: half } } as unknown as YearStats;
    expect(await publicYear(db, ME, year)).toEqual({ bests: [], moment: null });
    const slower = { bests: [{ ...best, seconds: 2600, activityId: FIRST }], moment: null } as unknown as YearStats;
    expect(await publicYear(db, ME, slower)).toBe(slower);
  });
});

describe('not read is not public, and the runner still has a page', () => {
  it.each(['feature_enablements', 'result_approvals', 'app_settings'])('%s', async (table) => {
    await recompute(); as(MATE); state.broken.add(table);
    expect(JSON.stringify((await profile()).prs)).not.toContain('2300');
    expect((await ofRun(FAST)).records).toEqual([]);
    expect((await analysed(FAST)) ?? null).toBeNull();
    if (table !== 'app_settings') expect((await profile()).prs.find((x: Body) => x.key === '10k').seconds).toBe(2500);
    state.t.scheduled_notifications = [{ audience_id: ME, kind: 'record', url: `/dashboard/teammate/${ME}/records/10k?new=${FAST}`, last_sent_at: '2026-12-26T09:00:00Z' }];
    expect(await cheerSuggestions(db, NOW)).toEqual([]);
    state.t.scheduled_notifications = [];
    as(ME); const mine = await tenK();
    expect(mine.seconds).toBe(2300); expect(mine.clubRank).not.toBe(1); expect(mine).not.toHaveProperty('approval');
    expect((await profile()).prs.find((x: Body) => x.key === '10k').seconds).toBe(2300);
    await notifyNewRecords(ME);
    expect(pushed).toHaveLength(1); expect(cards()).toEqual([]);
  });

  it('only what the runner alone sees failed: their curve is the public one', async () => {
    await recompute(); state.t.app_settings.find((r) => r.key === 'club_records_held')!.value = '{broken'; as(ME);
    expect((await body(progress.GET(req('p?distance=10k')))).breaks.at(-1).seconds).toBe(2500);
  });
});

describe('a new record after a sync', () => {
  it('is told to the runner, asked about at once and only once, and gets no card', async () => {
    await notifyNewRecords(ME); await notifyNewRecords(ME);
    expect(pushed[0]).toMatchObject({ athleteId: ME, kind: 'record' });
    expect(cards()).toEqual([]);
    expect(rows().map((r) => [r.activity_id, r.bucket_key, r.seconds])).toEqual([[FAST, '10k', 2300]]);
    expect(state.t.result_approval_events).toHaveLength(1);
    await recompute(); expect(rows()).toHaveLength(1);
  });

  it('nobody is asked about a run marked only me, or before the first table made with approvals', async () => {
    state.t.feed_items = [{ id: 'f', activity_id: FAST, visibility: 'private', payload: null }];
    await notifyNewRecords(ME); expect(rows()).toEqual([]);
    state.t.feed_items = []; const s = state.t.app_settings.find((r) => r.key === 'club_records')!;
    s.value = JSON.stringify({ ...JSON.parse(s.value), approvals: undefined });
    await notifyNewRecords(ME); expect(rows()).toEqual([]); expect(cards()).toEqual([]);
  });

  it('one that is public gets its card as before', async () => {
    Object.assign(state.t.athlete_activities.find((r) => r.id === FAST)!, tenKm(2480));
    await notifyNewRecords(ME); expect(cards()).toHaveLength(1); expect(rows()).toEqual([]);
  });

  it('the card held back is posted once on approval, for a run of the last week that was a record', async () => {
    const d = { athleteId: ME, activityId: FAST, bucket: '10k' };
    expect(await postCardOnApproval(db, { ...d, activityId: OLD })).toBe(false);
    expect(await postCardOnApproval(db, { ...d, bucket: '5k' })).toBe(false);
    expect([await postCardOnApproval(db, d), await postCardOnApproval(db, d)]).toEqual([true, false]);
    expect(cards()).toHaveLength(1); expect(JSON.stringify(cards())).not.toMatch(/2300|38:20/);
  });
});

describe('the admins hear of a new record from the sync itself', () => {
  const told = () => staff.told.map((p) => [p.kind, p.tag]);
  const once = [['result_approval', `result-approval-run:${FAST}`]];
  it('once, however many syncs and computations of the table follow', async () => {
    await notifyNewRecords(ME); expect(told()).toEqual(once);
    await notifyNewRecords(ME); await recompute(); await recompute();
    expect(told()).toEqual(once); expect(rows()[0].told_at).toBeTruthy();
  });
  it('once, when the sync and the table find it side by side', async () => {
    await Promise.all([notifyNewRecords(ME), recompute(), notifyNewRecords(ME)]);
    expect(rows()).toHaveLength(1); expect(told()).toEqual(once);
  });
  it('a notice that fails does not fail the sync: the runner is told and the result waits in the list', async () => {
    staff.fails = true;
    expect(await notifyNewRecords(ME)).toHaveLength(1);
    expect(pushed).toHaveLength(1); expect(rows()).toHaveLength(1);
  });
  it('switch off: nobody is asked or told, and the card is there at once', async () => {
    state.t.feature_enablements = state.t.feature_enablements.filter((r) => r.feature !== 'club_result_approval');
    await notifyNewRecords(ME);
    expect(told()).toEqual([]); expect(rows()).toEqual([]); expect(cards()).toHaveLength(1);
  });
});

describe('the decision and the card that waited', () => {
  const answer = async (action: 'approve' | 'reject') => {
    const own = db as unknown as { rpc: (name: string, a: Body) => Promise<unknown> }; const before = own.rpc;
    own.rpc = async () => { decide(FAST, action === 'approve' ? 'approved' : 'rejected'); return { data: 'ok', error: null }; };
    try {
      const [row] = state.t.result_approvals.filter((r) => r.activity_id === FAST);
      return await decideAsAdmin(db, { action, items: [{ id: row.id, version: row.version }], note: null, me: MATE });
    } finally { own.rpc = before; }
  };
  it('approved: posted, once', async () => {
    await notifyNewRecords(ME); expect(cards()).toEqual([]);
    expect(await answer('approve')).toMatchObject({ ok: true }); await answer('approve');
    expect(cards().map((c) => [c.payload.activityId, c.payload.buckets])).toEqual([[FAST, ['10k']]]);
  });
  it('turned down: never', async () => {
    await notifyNewRecords(ME);
    expect(await answer('reject')).toMatchObject({ ok: true }); expect(cards()).toEqual([]);
  });
});

it('nobody is offered a cheer for a run that waits', async () => {
  state.t.scheduled_notifications = [{ audience_id: ME, kind: 'record', url: `/dashboard/teammate/${ME}/records/10k?new=${FAST}`, last_sent_at: '2026-12-26T09:00:00Z' }];
  state.t.race_matches = [{ athlete_id: ME, activity_id: FAST, event_id: null, is_race: true }];
  expect(await cheerSuggestions(db, NOW)).toEqual([]);
  await recompute(); expect(await cheerSuggestions(db, NOW)).toEqual([]);
  decide(FAST, 'approved'); expect((await cheerSuggestions(db, NOW)).map((s) => s.reason).sort()).toEqual(['race', 'record']);
});
