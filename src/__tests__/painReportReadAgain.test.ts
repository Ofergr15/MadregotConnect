// A pain report's alert goes out once. When a read of who should hear it fails, it is read again before the
// send; if it still fails the report is saved, those who are known are told, and the log says which read it was.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads, filtersBy, type ReadCall } from './helpers/failing-reads';

const REPORT = '00000000-0000-4000-8000-00000000f001';
const state = vi.hoisted(() => ({ me: 'trainee', left: 0, tries: 0, told: [] as string[] }));
let fails: (t: string, c: ReadCall[]) => boolean = () => false;
let onFail = () => {};
const mem = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'email', 'status', 'role', 'extra_roles', 'is_academy', 'is_super_user', 'coach_id', 'academy_coach_id', 'avatar_url'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    notification_routing: ['kind', 'role', 'enabled'],
    pain_reports: ['id', 'athlete_id', 'area', 'side', 'severity', 'since', 'effect', 'note', 'activity_id', 'status', 'resolved_by', 'created_at', 'edited_at', 'withdrawn_at', 'resolved_at', 'seen_at', 'seen_by', 'last_followup_on', 'escalated_at'],
  },
  defaults: { pain_reports: () => ({ id: REPORT, status: 'open' }) },
});
const db = failingReads(mem.client, (t, c) => {
  if (!fails(t, c)) return false;
  state.tries++;
  if (state.left <= 0) return false;
  state.left--;
  onFail();
  return true;
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: state.me, isStaff: false, isSuperUser: false, roles: ['runner'] } }) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => ({}) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (a: { athleteId: string }) => { state.told.push(a.athleteId); return { subscriptions: 1, delivered: 1 }; } }));
const { POST } = await import('@/app/api/pain-reports/route');
const { painRecipientIds } = await import('@/lib/feedback/pain-server');

const file = async () => {
  const res = await POST(new Request('http://x/api/pain-reports', { method: 'POST', body: JSON.stringify({ area: 'knee', side: 'left', severity: 7, since: 'today', effect: 'none', note: 'private words' }) }));
  return { status: res.status, body: await res.json(), told: [...state.told].sort() };
};
let errors: ReturnType<typeof vi.spyOn>;
const ours = () => errors.mock.calls.map((c: unknown[]) => c.map(String).join(' ')).filter((l: string) => l.includes(REPORT));

beforeEach(() => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.assign(state, { me: 'trainee', left: 0, tries: 0, told: [] });
  fails = () => false;
  onFail = () => {};
  const p = (id: string, over = {}) => ({ id, name: `Name ${id}`, email: `${id}@x`, status: 'active', role: 'runner', extra_roles: [], is_academy: false, is_super_user: false, avatar_url: null, ...over });
  for (const t of Object.values(mem.tables)) t.length = 0;
  mem.tables.athletes.push(
    p('trainee', { is_academy: true, academy_coach_id: 'ac'}), p('club'), p('ac', { role: 'academy_coach' }), p('ac2', { role: 'academy_coach' }),
    p('am', { extra_roles: ['academy_manager'] }), p('cc', { role: 'coach' }), p('cc2', { extra_roles: ['coach'] }), p('ad', { role: 'admin' }));
  for (const a of mem.tables.athletes) a.coach_id = COACH_ID;
  mem.tables.academy_trainee_coaches.push({ athlete_id: 'trainee', coach_id: 'ac' }, { athlete_id: 'trainee', coach_id: 'ac2' });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const selects = (c: ReadCall[], cols: string) => c.some(([m, a]) => m === 'select' && a[0] === cols);
const has = (c: ReadCall[], role: string) => c.some(([m, a]) => m === 'contains' && (a[1] as string[])[0] === role);
// [the read, its name in the log, who files, everybody to tell, who is known without it]
const READS: Array<[string, string, (t: string, c: ReadCall[]) => boolean, string, string[], string[]]> = [
  ['the shared coaches', 'coaches', (t) => t === 'academy_trainee_coaches', 'trainee', ['ac', 'ac2', 'am'], ['ac', 'am']],
  ['the academy managers', 'managers', (t, c) => t === 'athletes' && has(c, 'academy_manager'), 'trainee', ['ac', 'ac2', 'am'], ['ac', 'ac2']],
  ['whether they are in the academy', 'membership', (t, c) => t === 'athletes' && selects(c, 'is_academy'), 'trainee', ['ac', 'ac2', 'am'], ['ad']],
  ['the club coaches', 'coaches', (t, c) => t === 'athletes' && has(c, 'coach'), 'club', ['cc', 'cc2'], ['cc']],
  ['the roles of those to tell', 'roles', (t, c) => t === 'athletes' && selects(c, 'id, role, extra_roles') && filtersBy(c, 'in', 'id'), 'trainee', ['ac', 'ac2', 'am'], ['am']],
];

describe.each(READS)('%s', (_name, source, which, who, everybody, known) => {
  beforeEach(() => { state.me = who; fails = which; });

  it('read: everybody is told once, and the read is not repeated', async () => {
    expect(await file()).toMatchObject({ status: 200, body: { recipients: everybody.length }, told: everybody });
    expect(state.tries).toBe(1);
    expect(ours()).toEqual([]);
  });

  it('failed twice: read again, and everybody is told once', async () => {
    state.left = 2;
    expect(await file()).toMatchObject({ status: 200, body: { recipients: everybody.length }, told: everybody });
    expect(ours()).toEqual([]);
  });

  it('never read: the report is saved, those who are known are told once, and it is in the log', async () => {
    state.left = 99;
    expect(await file()).toMatchObject({ status: 200, body: { report: { id: REPORT }, recipients: known.length }, told: known });
    expect(mem.tables.pain_reports).toHaveLength(1);
    expect(state.tries).toBeLessThanOrEqual(8);
    expect(ours()).toEqual([`[pain] report ${REPORT}: somebody may not be told, not read: ${source}`]);
    const log = errors.mock.calls.flat().map((x: unknown) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
    expect(log).not.toMatch(/knee|private words|severity|Name /);
  });
});

it('neither the academy question nor one of the admins\' reads: those found are told, and both are named once', async () => {
  fails = (t, c) => t === 'athletes' && (selects(c, 'is_academy') || has(c, 'admin') || filtersBy(c, 'eq', 'is_super_user'));
  state.left = 99;
  expect((await file()).told).toEqual(['ad']);
  expect(ours()).toEqual([`[pain] report ${REPORT}: somebody may not be told, not read: membership, admins`]);
});

it('who may be told by role, not read: read again; still not read is no choice of roles, as before', async () => {
  mem.tables.notification_routing.push({ kind: 'pain_report', role: 'admin', enabled: true }, { kind: 'pain_report', role: 'academy_coach', enabled: false });
  fails = (t) => t === 'notification_routing';
  state.left = 2;
  expect((await file()).told).toEqual(['am']);
  state.told = [];
  state.left = 99;
  expect((await file()).told).toEqual(['ac', 'ac2', 'am']);
  expect(ours()).toEqual([expect.stringMatching(/routing$/)]);
});

it('a read that took long to fail is not tried again', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  fails = (t) => t === 'academy_trainee_coaches';
  state.left = 99;
  onFail = () => { vi.setSystemTime(Date.now() + 6_000); };
  expect((await file()).told).toEqual(['ac', 'am']);
  expect(state.tries).toBe(2); // the one that failed, and the last look for those who are known
});

it('the other readers of the same list read once, as before', async () => {
  fails = (t) => t === 'academy_trainee_coaches';
  state.left = 99;
  expect((await painRecipientIds(db as never, 'trainee')).ids.sort()).toEqual(['ac', 'am']);
  expect(state.tries).toBe(1);
});
