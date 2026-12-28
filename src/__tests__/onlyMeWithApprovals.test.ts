import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { club, db, decide, FAST, fastRun, FIRST, MATE, ME, NOW, OLD, state, turn } from './helpers/approval-db';

/** `only_me_everywhere` and `club_result_approval` on together: what takes the place of a marked run is a public result too. */
let caller: Record<string, unknown> = {};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (job: () => void) => job() }));
vi.mock('@/lib/notifications/staff', async (o) => ({ ...(await o<object>()), notifyStaff: async () => ({ recipients: 0, sent: 0 }) }));

import * as runRecords from '@/app/api/athletes/[id]/records/run/[activityId]/route';
import * as stats from '@/app/api/athletes/[id]/stats/route';
import { getClubRecords, markClubRecordsStale } from '@/lib/prs/club-records-store';
import { boardForViewer, readBoardMarks } from '@/lib/prs/only-me-board';

const mate = { athleteId: MATE, role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false };
const recompute = async () => { await markClubRecordsStale(db); return (await getClubRecords(db)).snapshot; };
const seen = async (snapshot: Awaited<ReturnType<typeof recompute>>) => {
  const board = await boardForViewer(db, snapshot, await readBoardMarks(db, mate));
  const mine = board.buckets.find((b) => b.key === '10k')!.entries.filter((e) => e.athleteId === ME);
  return { mine: mine.map((e) => [e.activityId, e.seconds]), breaks: (board.breaks?.['10k']?.[ME] ?? []).map((x) => x.activityId) };
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
  club(); turn(true); await getClubRecords(db); // what stands in the first table is approved
  fastRun(); // 38:20, it waits
  state.t.feature_enablements.push({ feature: 'only_me_everywhere', scope_type: 'club', scope_id: '*', enabled: true });
  state.t.feed_items.push({ id: 'f', activity_id: OLD, author_athlete_id: ME, visibility: 'private', payload: null });
  caller = mate;
});
afterAll(() => { vi.useRealTimers(); });

it('the board: the run before the marked one, and not the one that waits; once approved, that one', async () => {
  const table = await recompute();
  state.broken.add('result_approvals');
  expect(await seen(table)).toEqual({ mine: [], breaks: [FIRST] }); // approvals not read: nothing takes its place
  state.broken.clear();
  expect(await seen(table)).toEqual({ mine: [[FIRST, 2600]], breaks: [FIRST] });
  decide(FAST, 'approved'); vi.setSystemTime(NOW.getTime() + 60_000);
  expect((await seen(await recompute())).mine).toEqual([[FAST, 2300]]);
});

it('the profile and the run page of a teammate: neither the marked run nor the one that waits', async () => {
  await recompute();
  const p = await (await stats.GET(new Request('http://x/api/s'), { params: Promise.resolve({ id: ME }) })).json();
  expect(p.prs.find((x: { key: string }) => x.key === '10k')).toMatchObject({ seconds: 2600, activityId: FIRST });
  expect(JSON.stringify([p.prs, p.prHistory, p.prYearBests])).not.toMatch(new RegExp(`${OLD}|${FAST}|2300|2500`));
  const of = async (activityId: string) => (await (await runRecords.GET(new Request('http://x/api/r'), { params: Promise.resolve({ id: ME, activityId }) })).json()).records;
  expect(await of(FAST)).toEqual([]);
  expect(await of(FIRST)).toMatchObject([{ bucket: '10k', seconds: 2600, current: true, instead: null }]);
});
