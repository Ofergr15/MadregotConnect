import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads, type ReadCall } from './helpers/failing-reads';

// Ofer, 25.12: only staff mark an injury and clear it; a runner marks a break, with its days, and it ends by itself.
// Behind `injury_staff_only`, off until the app that explains it is on phones. Invented people only.

let db: ReturnType<typeof createMemoryDb>;
let fails: (table: string, calls: ReadCall[]) => boolean = () => false;
let caller: Record<string, unknown>;
const notify = vi.fn(async () => {});
const alert = vi.fn(async () => 2);
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client, (t, c) => fails(t, c)) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: notify }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }), requireCallerForAthlete: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/feedback/pain-server', async (o) => ({ ...(await o<object>()), sendPainAlert: alert }));

const { GET, PUT } = await import('@/app/api/athletes/[id]/availability/route');
const { POST } = await import('@/app/api/pain-reports/route');
const { GET: ME } = await import('@/app/api/athletes/me/route');
const { readAthletes } = await import('@/lib/coach/roster-server');
const { computeQuiet } = await import('@/lib/coach/quiet');
const { awayById, injuryStaffOnly, readAway } = await import('@/lib/athletes/away-server');
const { notPausedToday } = await import('@/lib/athletes/away-server');
const { backOn } = await import('@/lib/coach/attention');
const { breakOf, breakText, settled } = await import('@/lib/athletes/away');
const { runnerWithoutPain } = await import('@/lib/feedback/pain-view');
const { COACH_ID } = await import('@/lib/constants');

const RUNNER = { athleteId: 'r', role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false };
const COACH = { athleteId: 'c', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false };
const row = () => db.tables.athletes.find((a) => a.id === 'r')!;
const put = async (body: object, id = 'r') => {
  const res = await PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  return { status: res.status, body: await res.json() };
};
const get = async (id = 'r') => {
  const res = await GET(new Request('http://x'), { params: Promise.resolve({ id }) });
  return { status: res.status, body: await res.json() };
};
const PAIN = { area: 'knee', side: 'left', severity: 5, since: 'today', effect: 'altered' };
const pain = async (more: object = {}) => {
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ ...PAIN, ...more }) }));
  return { status: res.status, body: await res.json() };
};
const turn = (feature: string, enabled = true) => db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: 'club', enabled });
const day = (d: string, time = '09:00') => vi.setSystemTime(new Date(`${d}T${time}:00Z`));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  day('2026-12-25');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  notify.mockClear(); alert.mockClear();
  fails = () => false;
  caller = RUNNER;
  db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'email', 'avatar_url', 'coach_id', 'group_id', 'groups', 'status', 'approved', 'role', 'extra_roles', 'is_academy', 'created_at', 'approved_at', 'academy_joined_on',
      'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason',
      'garmin_auth', 'has_garmin', 'strava_auth', 'has_strava', 'strava_enabled', 'data_source', 'onboarding_status', 'birth_date', 'gender', 'shoe_size', 'shirt_size', 'phone', 'discoverable',
      'pants_size', 'tights_size', 'socks_size', 'week_start_day', 'height_cm', 'weight_kg', 'garmin_last_sync_at', 'garmin_auth_failed_at', 'strava_last_sync_at', 'strava_auth_failed_at',
      'garmin_auth_failures', 'garmin_auth_retry_at', 'pending_group_id', 'pending_group_from', 'hr_trace_public', 'default_hidden_fields'],
    app_settings: ['key', 'value'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    pain_reports: ['id', 'athlete_id', 'area', 'side', 'severity', 'since', 'effect', 'note', 'activity_id', 'status', 'resolved_by', 'created_at', 'edited_at', 'withdrawn_at', 'resolved_at', 'seen_at', 'seen_by', 'last_followup_on', 'escalated_at'],
    groups: ['id', 'name'], athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type'],
  } });
  const { CLUB_SCOPE_ID } = await import('@/lib/features/flags');
  db.tables.athletes.push(
    { id: 'r', name: 'Runner', coach_id: COACH_ID, status: 'active', approved: true, role: 'runner', is_academy: false, availability: 'active', availability_since: '2026-11-01T08:00:00Z' },
    { id: 'c', name: 'Coach', coach_id: COACH_ID, status: 'active', approved: true, role: 'coach', is_academy: false, availability: 'active' });
  turn('feedback_pain'); turn('injury_staff_only');
  for (const r of db.tables.feature_enablements) r.scope_id = CLUB_SCOPE_ID;
});
afterEach(() => { vi.useRealTimers(); });
const off = () => { db.tables.feature_enablements = db.tables.feature_enablements.filter((r) => r.feature !== 'injury_staff_only'); };
const injured = (by = 'coach') => Object.assign(row(), { availability: 'injured', availability_set_by: by, availability_since: '2026-12-10T08:00:00Z' });

describe('an injury is for staff', () => {
  it('a runner cannot mark one for themself: refused in words, nothing written, nobody told', async () => {
    const before = JSON.stringify(db.tables);
    const r = await put({ availability: 'injured' });
    expect(r).toMatchObject({ status: 403, body: { error: 'injury_staff_only', message: expect.stringContaining('הצוות') } });
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(notify).not.toHaveBeenCalled();
  });

  it.each(['coach', 'self'])('nor clear one, whoever marked it (%s), nor go on a break over it', async (by) => {
    injured(by);
    const before = JSON.stringify(db.tables);
    for (const body of [{ availability: 'active' }, { availability: 'paused' }, { availability: 'paused', availabilityFrom: '2026-12-26', availabilityUntil: '2026-12-30', breakType: 'trip' }]) {
      expect(await put(body)).toMatchObject({ status: 403, body: { error: 'injury_staff_only', message: expect.any(String) } });
    }
    expect(JSON.stringify(db.tables)).toBe(before);
  });

  it('an older app that sends the injury there already is, is told so as before', async () => {
    injured('self');
    expect(await put({ availability: 'injured' })).toEqual({ status: 200, body: { availability: 'injured', setBy: 'self', injurySetByStaff: false } });
  });

  it('staff mark it and clear it', async () => {
    caller = COACH;
    expect(await put({ availability: 'injured' })).toEqual({ status: 200, body: { availability: 'injured', setBy: 'coach', injurySetByStaff: true } });
    expect(await put({ availability: 'active' })).toEqual({ status: 200, body: { availability: 'active', setBy: null } });
  });

  it('staff who run do it for themselves too, and it counts as marked by staff', async () => {
    caller = COACH;
    expect(await put({ availability: 'injured' }, 'c')).toMatchObject({ status: 200, body: { setBy: 'coach', injurySetByStaff: true } });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(await put({ availability: 'active' }, 'c')).toMatchObject({ status: 200 });
  });

  it('marked while the runner was asking for a break: the injury stays', async () => {
    let reads = 0;
    // Staff write it between the first read and the write.
    fails = (t, c) => { if (t === 'athletes' && c.some(([m]) => m === 'update') && !reads++) injured(); return false; };
    expect(await put({ availability: 'paused' })).toMatchObject({ status: 403, body: { error: 'injury_staff_only' } });
    expect(row().availability).toBe('injured');
  });
});

describe('a pain report from an app that still ticks "injured"', () => {
  it('is saved, staff are alerted as always, and the answer says the tick was left out', async () => {
    const r = await pain({ markInjured: true });
    expect(r).toMatchObject({ status: 200, body: { report: { area: 'knee' }, recipients: 2, availability: null, markInjuredIgnored: true, message: expect.any(String) } });
    expect(db.tables.pain_reports).toHaveLength(1);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(row().availability).toBe('active');
    expect(notify).not.toHaveBeenCalled();
  });
  it('without the tick the answer is what it was', async () => {
    expect((await pain()).body).not.toHaveProperty('markInjuredIgnored');
  });
  it('the switch was not read: saved, and not marked', async () => {
    let reads = 0;
    fails = (t) => t === 'feature_enablements' && ++reads > 1; // the first is the pain feature's own
    expect(await pain({ markInjured: true })).toMatchObject({ status: 200, body: { markInjuredIgnored: true } });
    expect(db.tables.pain_reports).toHaveLength(1);
    expect(row().availability).toBe('active');
  });
  it('of a staff member about themself: marked', async () => {
    caller = COACH;
    expect((await pain({ markInjured: true })).body).toMatchObject({ availability: 'injured' });
    expect(db.tables.athletes.find((a) => a.id === 'c')).toMatchObject({ availability: 'injured', availability_set_by: 'coach' });
  });
});

describe('a break', () => {
  const TRIP = { availability: 'paused', availabilityFrom: '2026-12-25', availabilityUntil: '2026-12-28', breakType: 'trip' };
  const now = async () => (await readAthletes(db.client as never)).rows.find((a) => a.id === 'r')!;

  it('is saved with its days and its kind, and staff are told', async () => {
    expect(await put(TRIP)).toEqual({ status: 200, body: { availability: 'paused', setBy: 'self', availabilityFrom: '2026-12-25', availabilityUntil: '2026-12-28', breakType: 'trip' } });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(await put(TRIP)).toMatchObject({ status: 200, body: { availabilityUntil: '2026-12-28' } });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(await put({ ...TRIP, availabilityUntil: '2026-12-30' })).toMatchObject({ body: { availabilityUntil: '2026-12-30' } });
  });

  it('ends by itself after its last day in Israel, and the day after is the day they came back', async () => {
    await put(TRIP);
    day('2026-12-28', '21:59');
    expect(await now()).toMatchObject({ availability: 'paused', break: { until: '2026-12-28' } });
    day('2026-12-28', '22:01');
    const back = await now();
    expect(back).toMatchObject({ availability: 'active', break: null });
    expect(backOn(back)).toBe('2026-12-29');
    // The app's "back" after it is no news.
    notify.mockClear();
    expect(await put({ availability: 'active' })).toEqual({ status: 200, body: { availability: 'active', setBy: null } });
    expect(notify).not.toHaveBeenCalled();
  });

  it('ahead: active until its first day, with its days; called off, nothing is left of it', async () => {
    const since = row().availability_since;
    expect(await put({ ...TRIP, availabilityFrom: '2026-12-27' })).toMatchObject({ body: { availability: 'active', availabilityFrom: '2026-12-27' } });
    expect(await now()).toMatchObject({ availability: 'active', availability_since: since, break: { from: '2026-12-27' } });
    day('2026-12-27');
    expect((await now()).availability).toBe('paused');
    day('2026-12-26');
    notify.mockClear();
    await put({ availability: 'active' });
    expect(row()).toMatchObject({ availability: 'active', availability_since: since, academy_pause_reason: null });
    expect(notify).not.toHaveBeenCalled();
  });

  it('they are back before its last day', async () => {
    await put(TRIP);
    day('2026-12-26');
    expect(await put({ availability: 'active' })).toMatchObject({ status: 200, body: { availability: 'active' } });
    expect(row().academy_pause_reason).toBeNull();
    expect(backOn(await now())).toBe('2026-12-26');
  });

  it('staff mark an injury over it: the injury does not end with the break', async () => {
    await put(TRIP);
    caller = COACH;
    await put({ availability: 'injured' });
    day('2026-12-30');
    expect(await now()).toMatchObject({ availability: 'injured', break: null });
  });

  it('an older app: no days, and it lasts until they say so', async () => {
    expect(await put({ availability: 'paused' })).toEqual({ status: 200, body: { availability: 'paused', setBy: 'self' } });
    day('2027-02-01');
    expect((await now()).availability).toBe('paused');
  });

  it.each([
    [{ availabilityFrom: '2026-02-30' }], [{ availabilityUntil: 'soon' }], [{ breakType: 'injury' }], [{ availabilityFrom: '2026-12-27', availabilityUntil: '2026-12-26' }],
    [{ availabilityFrom: '2026-12-01', availabilityUntil: '2026-12-24' }], [{ availabilityFrom: '2024-12-01' }], [{ availabilityUntil: '2028-12-01' }],
  ])('%j is refused and nothing is written', async (bad) => {
    const before = JSON.stringify(db.tables);
    expect((await put({ availability: 'paused', ...bad })).status).toBe(400);
    expect(JSON.stringify(db.tables)).toBe(before);
  });

  it('a runner on it is not quiet, and is counted from the day they are back', async () => {
    await put(TRIP);
    const quiet = async () => (await computeQuiet(db.client as never, { days: 3 })).quiet.map((q) => q.id);
    expect(await quiet()).toEqual(['c']);
    day('2026-12-30');
    expect(await quiet()).toEqual(['c']);
    day('2027-01-02');
    expect((await quiet()).sort()).toEqual(['c', 'r']);
  });

  it('questions after a run and the "no runs come in" reminder start again when it is over', async () => {
    await put(TRIP);
    const over = async (d: string) => [...(await notPausedToday(db.client as never, ['r'], d))!];
    expect(await over('2026-12-28')).toEqual([]);
    expect(await over('2026-12-29')).toEqual(['r']);
  });

  it('a reason somebody wrote in words is no break, and stays', async () => {
    Object.assign(row(), { availability: 'paused', academy_pause_reason: 'army' });
    expect(breakOf('army')).toBeNull();
    expect(settled(row(), '2030-01-01').availability).toBe('paused');
    await put({ availability: 'active' });
    expect(row().academy_pause_reason).toBe('army');
  });
});

describe('what cannot be read', () => {
  it.each(['feature_enablements', 'athletes'])('%s: nothing is written over an injury that may be there', async (table) => {
    injured();
    const before = JSON.stringify(db.tables);
    fails = (t, c) => t === table && !c.some(([m]) => m === 'update');
    expect(await put({ availability: 'active' })).toMatchObject({ status: 503, body: { error: 'not_read' } });
    expect(await put({ availability: 'paused', availabilityUntil: '2026-12-28' })).toMatchObject({ status: 503 });
    expect(JSON.stringify(db.tables)).toBe(before);
  });
  it('who is out, for the coach: not read is not "nobody"', async () => {
    fails = (t) => t === 'athletes';
    expect(await readAway(failingReads(db.client, fails) as never, ['r'])).toBeNull();
  });
});

describe('who sees what kind of break it is', () => {
  const ILL = { availability: 'paused', availabilityUntil: '2026-12-28', breakType: 'mild_illness' };
  const days = { availability: 'paused', availabilityFrom: '2026-12-25', availabilityUntil: '2026-12-28' };
  it('the own coach and the managers; other staff see a break and its days, and no kind', async () => {
    await put(ILL);
    const rows = (await readAway(db.client as never, ['r', 'c']))!;
    expect((await awayById(db.client as never, rows, '2026-12-25', 'c', () => true)).get('r')).toEqual({ ...days, breakType: 'mild_illness' });
    expect((await awayById(db.client as never, rows, '2026-12-25', 'c', () => false)).get('r')).toEqual(days);
    expect(runnerWithoutPain({ breakType: 'mild_illness', ...days } as never)).not.toHaveProperty('breakType');
  });
  it('the runner sees their own; staff who may not know it do not', async () => {
    await put(ILL);
    const me = async () => (await (await ME({ nextUrl: new URL('http://x/api/athletes/me?id=r') } as never)).json());
    db.tables.athletes.forEach((a) => { a.is_academy = true; });
    const mine = await me();
    expect(mine.athlete ?? mine).toMatchObject({ ...days, breakType: 'mild_illness' });
    caller = { ...COACH, roles: ['coach'] };
    const theirs = await me();
    expect(theirs.athlete).toMatchObject(days);
    expect(theirs.athlete).not.toHaveProperty('breakType');
  });
  it('a coach who sends the plain break again is not told the kind either', async () => {
    await put(ILL);
    caller = COACH;
    expect((await put({ availability: 'paused' })).body).toEqual({ ...days, setBy: 'self' });
  });
});

describe('GET: what is marked now', () => {
  it('nothing, an injury and who marked it, a break and one ahead', async () => {
    expect(await get()).toEqual({ status: 200, body: { availability: 'active', setBy: null } });
    injured();
    expect((await get()).body).toEqual({ availability: 'injured', setBy: 'coach', injurySetByStaff: true, injurySince: '2026-12-10' });
    injured('self');
    expect((await get()).body).toEqual({ availability: 'injured', setBy: 'self', injurySetByStaff: false, injurySince: '2026-12-10' });
    Object.assign(row(), { availability: 'active', availability_set_by: null });
    await put({ availability: 'paused', availabilityFrom: '2026-12-27', availabilityUntil: '2026-12-28', breakType: 'mild_illness' });
    const b = { availabilityFrom: '2026-12-27', availabilityUntil: '2026-12-28', breakType: 'mild_illness' };
    expect((await get()).body).toEqual({ availability: 'active', setBy: null, ...b });
    day('2026-12-28');
    expect((await get()).body).toEqual({ availability: 'paused', setBy: 'self', ...b });
    day('2026-12-29');
    expect((await get()).body).toEqual({ availability: 'active', setBy: null });
  });
  it('another runner is refused; staff who may not see the pain get the days and no kind', async () => {
    db.tables.athletes.forEach((a) => { a.is_academy = true; });
    await put({ availability: 'paused', availabilityUntil: '2026-12-28', breakType: 'mild_illness' });
    caller = { ...RUNNER, athleteId: 'x' };
    expect((await get()).status).toBe(403);
    caller = COACH;
    expect((await get()).body).toEqual({ availability: 'paused', setBy: 'self', availabilityFrom: '2026-12-25', availabilityUntil: '2026-12-28' });
  });
  it('not read is not "active"; the switch off: no such answer', async () => {
    fails = (t) => t === 'athletes';
    expect((await get()).status).toBe(503);
    fails = () => false;
    off();
    expect((await get()).status).toBe(404);
  });
});

describe('the switch is off: as today', () => {
  beforeEach(off);
  it('also where whose runner it is was not read: nothing is refused for that', async () => {
    fails = (t, calls) => t === 'athletes' && calls.some(([m, a]) => m === 'select' && /is_academy/.test(String(a[0])));
    expect(await injuryStaffOnly(failingReads(db.client, fails) as never, 'r')).toBe(false);
    expect((await put({ availability: 'injured' })).status).toBe(200);
    expect((await put({ availability: 'active' })).status).toBe(200);
  });
  it('a runner marks an injury and clears it, and the break fields are ignored', async () => {
    expect(await put({ availability: 'injured' })).toEqual({ status: 200, body: { availability: 'injured', setBy: 'self' } });
    expect(await put({ availability: 'paused', availabilityUntil: '2026-12-26', breakType: 'nonsense' })).toEqual({ status: 200, body: { availability: 'paused', setBy: 'self' } });
    expect(row().academy_pause_reason ?? null).toBeNull();
    expect(await put({ availability: 'active' })).toEqual({ status: 200, body: { availability: 'active', setBy: null } });
    expect(notify).toHaveBeenCalledTimes(3);
  });
  it('the tick on a pain report marks', async () => {
    expect((await pain({ markInjured: true })).body).toMatchObject({ availability: 'injured' });
    expect(row()).toMatchObject({ availability: 'injured', availability_set_by: 'self' });
  });
  it('the answers that said nothing of an injury still do not', async () => {
    injured();
    expect((await awayById(db.client as never, (await readAway(db.client as never, ['r']))!, '2026-12-25', 'c', () => true)).size).toBe(0);
  });
  it('turned off in the middle of a break: it still ends, and a plain break after it has no days', async () => {
    Object.assign(row(), { availability: 'paused', academy_pause_reason: breakText({ type: 'trip', from: '2026-12-20', until: '2026-12-24' }) });
    expect((await readAthletes(db.client as never)).rows.find((a) => a.id === 'r')!.availability).toBe('active');
    await put({ availability: 'paused' });
    expect(row()).toMatchObject({ availability: 'paused', academy_pause_reason: null });
  });
});
