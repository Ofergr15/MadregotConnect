import { createHash } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { club, db, FAST, fastRun, MATE, ME, NOW, OLD, state, turn } from './helpers/approval-db';

/**
 * `club_result_approval` off, or on before its table exists: every answer about one runner's records is the very text it was before
 * the readers knew about approvals. The marks below were taken from commit 1165bdbac, with this same file.
 */
let caller: Record<string, unknown> = {};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (job: () => void) => job() }));
vi.mock('@/lib/push', async (o) => ({ ...(await o<object>()), notifyAthlete: async () => undefined }));

import { getClubRecords } from '@/lib/prs/club-records-store';
import { notifyNewRecords } from '@/lib/prs/new-record-alert';
import { cheerSuggestions } from '@/lib/publish/server';
import * as analysis from '@/app/api/activities/analysis/route';
import * as runRecords from '@/app/api/athletes/[id]/records/run/[activityId]/route';
import * as stats from '@/app/api/athletes/[id]/stats/route';
import * as prs from '@/app/api/athletes/prs/route';
import * as progress from '@/app/api/records/progress/route';
import * as season from '@/app/api/season/next/route';

const as = (athleteId: string, role = 'runner') => ({ athleteId, role, roles: [role], isStaff: role !== 'runner', isSuperUser: false });
const req = (path: string) => new Request(`http://x/api/${path}`);
const READS: Record<string, [Record<string, unknown>, () => Promise<Response>]> = {
  'prs, the runner': [as(ME), () => prs.GET(req(`athletes/prs?athleteId=${ME}`))],
  'prs, a coach': [as(MATE, 'coach'), () => prs.GET(req(`athletes/prs?athleteId=${ME}`))],
  'stats, the runner': [as(ME), () => stats.GET(req('s'), { params: Promise.resolve({ id: ME }) })],
  'stats, a teammate': [as(MATE), () => stats.GET(req('s'), { params: Promise.resolve({ id: ME }) })],
  'run records, a teammate': [as(MATE), () => runRecords.GET(req('r'), { params: Promise.resolve({ id: ME, activityId: FAST }) })],
  'analysis, the runner': [as(ME), () => analysis.GET(req(`a?activityId=${FAST}`))],
  'analysis, a teammate': [as(MATE), () => analysis.GET(req(`a?activityId=${OLD}`))],
  progress: [as(ME), () => progress.GET(req('p?distance=10k'))],
  season: [as(ME), () => season.GET(req('s'))],
};
const SAME: Record<string, string> = {
  'prs, the runner': '9436fb99ff1845fa', 'prs, a coach': '9436fb99ff1845fa', 'stats, the runner': 'a1fe99af736dc3fc', 'stats, a teammate': 'f94d7d1356e51a96',
  'run records, a teammate': '652205ee320c43ff', 'analysis, the runner': 'd1dfd37725a2c1ba', 'analysis, a teammate': '60494ecb28e039b7',
  progress: '83c302921e52e03c', season: '6ef08923129eed49', 'the card': '5b9a4aa6cc93ac80', cheers: '1fa558408c755889',
};

async function answers(): Promise<Record<string, string>> {
  await getClubRecords(db); // the table is there, and has the new run
  const out: Record<string, string> = {};
  for (const [name, [who, call]] of Object.entries(READS)) {
    caller = who;
    const res = await call();
    out[name] = `${res.status} ${await res.text()}`;
  }
  await notifyNewRecords(ME);
  out['the card'] = JSON.stringify(state.t.feed_items);
  state.t.scheduled_notifications = [{ audience_id: ME, kind: 'record', url: `/dashboard/teammate/${ME}/records/10k?new=${FAST}`, last_sent_at: '2026-12-26T09:00:00Z' }];
  state.t.race_matches = [{ athlete_id: ME, activity_id: FAST, event_id: null, is_race: true }];
  out.cheers = JSON.stringify(await cheerSuggestions(db, NOW));
  return out;
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); club(); fastRun(); });
afterAll(() => { vi.useRealTimers(); });

describe('the answers are the ones from before', () => {
  it.each([['nobody turned it on', () => {}], ['turned off', () => turn(false)], ['on, and the table does not exist', () => { turn(true); state.missing.add('result_approvals'); }]])('%s', async (_name, set) => {
    set();
    const got = await answers();
    expect(Object.values(got).filter((x) => x.startsWith('5'))).toEqual([]);
    const marks = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, createHash('sha256').update(v).digest('hex').slice(0, 16)]));
    expect(marks).toEqual(SAME);
  });
});
