import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { serializeWatchWorkout } from '@/lib/watch/serialize';
import { isFeatureKey } from '@/lib/features/flags';
import type { ParsedWorkout } from '@/lib/ai/types';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Item 175 (Ofer, 25.12): a trainee's watch beeps on pace only when they chose it themselves. One answer for every sender
 * (lib/academy/pace-alerts.ts), and the runner's own route (/api/academy/me/pace-alerts).
 */

const SWITCH = 'native_pace_alerts_pref';
const CHOICE = 'own_choice:watch_pace_alerts';
type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; role: string; roles: string[]; viewingAsBy?: string };

let caller: Caller;
let failing: ((q: { table: string; filters: string[] }) => boolean) | null;
let db: ReturnType<typeof createMemoryDb>;
const push = vi.fn();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: (a: unknown) => push(a) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));

const { paceAlertsFor } = await import('@/lib/academy/pace-alerts');
const { academyAlarms } = await import('@/lib/watch/own-week');
const { GET, POST } = await import('@/app/api/academy/me/pace-alerts/route');

const as = (athleteId: string | null, o: Partial<Caller> = {}): Caller => ({ athleteId, isStaff: false, isSuperUser: false, role: 'athlete', roles: [], ...o });
const row = (feature: string, scope_type: string, scope_id: string, enabled: boolean) =>
  db.tables.feature_enablements.push({ feature, scope_type, scope_id, enabled, set_by: 'x', set_at: 'then' });
const academySays = (paceAlerts: boolean) => { db.tables.academy_settings = [{ coach_id: COACH_ID, settings: { paceAlerts } }]; };
const chose = (id: string, on: boolean) => row(CHOICE, 'athlete', id, on);
const get = (id?: string) => GET(new Request(`http://x/api/academy/me/pace-alerts${id ? `?athleteId=${id}` : ''}`));
const post = (body: unknown) => POST(new Request('http://x/api/academy/me/pace-alerts', { method: 'POST', body: JSON.stringify(body) }));
const beeps = (id = 't1') => paceAlertsFor({ id, is_academy: true });

beforeEach(() => {
  failing = null;
  push.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'coach_id', 'group_id', 'role', 'extra_roles', 'is_academy', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'garmin_auth', 'strava_auth'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      academy_settings: ['coach_id', 'settings'],
      feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      feature_enablement_audit: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'previous', 'set_by', 'set_by_name', 'set_at'],
    },
    unique: { feature_enablements: [['feature', 'scope_type', 'scope_id']] },
    fail: (q) => (failing?.(q) ? { code: '57014', message: 'timeout' } : null),
  });
  const person = (id: string, o: object = {}) => ({ id, name: id, coach_id: COACH_ID, group_id: null, role: 'athlete', extra_roles: [], is_academy: true, academy_coach_id: 'coach1', academy_band_id: 'b1', academy_pace_offset_sec: null, garmin_auth: null, strava_auth: null, ...o });
  db.tables.athletes.push(person('t1'), person('t2', { academy_coach_id: 'coach2' }), person('club', { is_academy: false }), person('coach1', { is_academy: false }));
  caller = as('t1');
});

describe('does the watch beep', () => {
  it.each([[null], [false], [true]])('switch off: no beep, whatever the academy setting is and whatever they chose (%s)', async (pref) => {
    if (pref !== null) chose('t1', pref);
    for (const academy of [true, false]) {
      academySays(academy);
      expect(await beeps()).toBe(false);
    }
  });

  it('a coach turns the switch off for one trainee who chose no: still no beep', async () => {
    row(SWITCH, 'club', '*', true);
    academySays(true);
    chose('t1', false);
    chose('t2', true);
    row(SWITCH, 'athlete', 't1', false);
    expect([await beeps('t1'), await beeps('t2')]).toEqual([false, true]);
  });

  it('the switch is read once, and a failed read of it is no beep, also for who chose yes', async () => {
    row(SWITCH, 'club', '*', true);
    academySays(true);
    chose('t1', false);
    for (const [id, yes] of [['t1', false], ['t2', false], ['t2', true]] as const) {
      if (yes) chose(id, true);
      for (const broken of [true, false]) {
        let reads = 0;
        failing = (q) => q.table === 'feature_enablements' && q.filters.some((f) => f.includes(SWITCH)) && ++reads === (broken ? 1 : 2);
        expect(await beeps(id)).toBe(yes && !broken);
        expect(reads).toBe(1);
      }
    }
  });

  it.each([
    ['never asked', null, true, false],
    ['chose off', false, true, false],
    ['chose on', true, true, true],
    ['chose on, and the academy stopped it for everybody', true, false, false],
  ])('switch on, %s', async (_what, pref, academy, want) => {
    row(SWITCH, 'club', '*', true);
    academySays(academy);
    if (pref !== null) chose('t1', pref);
    expect(await beeps()).toBe(want);
    expect(await academyAlarms('t1')).toBe(want);
  });

  it("somebody else's choice is not theirs, and a runner who is not in the academy never beeps", async () => {
    row(SWITCH, 'club', '*', true);
    academySays(true);
    chose('t2', true);
    chose('club', true);
    expect(await beeps('t1')).toBe(false);
    expect(await paceAlertsFor({ id: 'club', is_academy: false })).toBe(false);
  });

  it.each([
    ['the switch', (q: { table: string; filters: string[] }) => q.table === 'feature_enablements' && q.filters.some((f) => f.includes(SWITCH))],
    ['their choice', (q: { table: string; filters: string[] }) => q.table === 'feature_enablements' && q.filters.some((f) => f.includes(CHOICE))],
    ['the academy setting', (q: { table: string }) => q.table === 'academy_settings'],
  ])('%s was not read: no beep', async (_what, fails) => {
    row(SWITCH, 'club', '*', true);
    academySays(true);
    chose('t1', true);
    expect(await beeps()).toBe(true);
    failing = fails;
    expect(await beeps()).toBe(false);
  });
});

describe('the runner answers for themself', () => {
  beforeEach(() => { row(SWITCH, 'club', '*', true); academySays(true); });

  it('never asked, then on, then off: saved as theirs, with a history line each, and nothing is sent', async () => {
    expect(await (await get()).json()).toEqual({ pref: null, allowed: true, on: false });
    expect(await (await post({ pref: true })).json()).toEqual({ pref: true, allowed: true, on: true, repushed: 0 });
    expect(await (await post({ pref: false })).json()).toEqual({ pref: false, allowed: true, on: false, repushed: 0 });
    expect(await beeps()).toBe(false);
    expect(db.tables.feature_enablements.filter((r) => r.feature === CHOICE)).toEqual([expect.objectContaining({ scope_id: 't1', enabled: false, set_by: 't1' })]);
    expect(db.tables.feature_enablement_audit.map((r) => [r.previous, r.enabled])).toEqual([[null, true], [true, false]]);
    expect(push).not.toHaveBeenCalled();
  });

  it('nobody answers for another: a named athlete is ignored, viewing as is refused, and the switches route does not know the name', async () => {
    chose('t1', false);
    caller = as('coach1', { isStaff: true, isSuperUser: true, role: 'admin' });
    await post({ pref: true, athleteId: 't1' });
    expect(await beeps('t1')).toBe(false);
    caller = as('t1', { viewingAsBy: 'admin@x.test' });
    expect((await post({ pref: true })).status).toBe(403);
    expect(await beeps('t1')).toBe(false);
    expect(isFeatureKey(CHOICE)).toBe(false);
  });

  it('a coach reads their own trainee only; another runner reads nobody', async () => {
    chose('t1', true);
    caller = as('coach1', { isStaff: true, role: 'academy_coach' });
    expect(await (await get('t1')).json()).toEqual({ pref: true, allowed: true, on: true });
    expect((await get('t2')).status).toBe(403);
    caller = as('club');
    expect((await get('t1')).status).toBe(403);
  });

  it('the academy setting was not read: `allowed` is null, never "stopped", for the runner and for their coach; a choice is still saved; no beep', async () => {
    chose('t1', true);
    failing = (q) => q.table === 'academy_settings';
    expect(await (await get()).json()).toEqual({ pref: true, allowed: null, on: false });
    expect(await (await post({ pref: true })).json()).toEqual({ pref: true, allowed: null, on: false, repushed: 0 });
    expect(await beeps()).toBe(false);
    caller = as('coach1', { isStaff: true, role: 'academy_coach' });
    expect(await (await get('t1')).json()).toEqual({ pref: true, allowed: null, on: false });
    failing = null;
    academySays(false);
    expect(await (await get('t1')).json()).toEqual({ pref: true, allowed: false, on: false });
  });

  it('not a yes or no 400, switch off 404, not read 503 and nothing saved', async () => {
    expect((await post({ pref: 'yes' })).status).toBe(400);
    failing = (q) => q.table === 'feature_enablements';
    expect([(await get()).status, (await post({ pref: true })).status]).toEqual([503, 503]);
    failing = null;
    expect(db.tables.feature_enablements).toHaveLength(1);
    db.tables.feature_enablements = [];
    expect([(await get()).status, (await post({ pref: true })).status]).toEqual([404, 404]);
    expect(db.tables.feature_enablements).toEqual([]);
  });
});

describe('without the beep the pace is still in the text of the step', () => {
  const step = (o: object) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 245, targetPaceMaxPerKm: 249, ...o });
  const workout = (o: object) => ({ dayOfWeek: 2, name: 'x', steps: [step(o)] }) as unknown as ParsedWorkout;

  it.each([['no note', {}], ['a note without a pace', { notes: 'חזק' }], ['inside a repeat', { repeatCount: 5, repeatSteps: [step({})] }]])('%s, on Garmin and on Apple', (_what, o) => {
    const garmin = JSON.stringify(convertToGarminWorkout(workout(o), {}, { paceTarget: false }));
    expect(garmin).toContain('4:05-4:09');
    expect(garmin).not.toContain('pace.zone');
    const apple = JSON.stringify(serializeWatchWorkout(workout(o), { alerts: false }));
    expect(apple).toContain('4:05-4:09');
    expect(apple).not.toContain('speedRange');
  });
});

it('no sender decides it for itself: the academy setting is read for a beep in one file', () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name === '__tests__' ? [] : e.isDirectory() ? files(join(dir, e.name)) : /\.ts$/.test(e.name) ? [join(dir, e.name)] : []);
  const src = join(__dirname, '..');
  const own = [...files(join(src, 'lib')), ...files(join(src, 'app/api'))]
    .filter((f) => /\bpaceAlerts\b/.test(readFileSync(f, 'utf8')) && /loadAcademySettings|readAcademySettings/.test(readFileSync(f, 'utf8')))
    .map((f) => f.slice(src.length + 1));
  expect(own.filter((f) => !['lib/academy/pace-alerts.ts', 'app/api/academy/me/route.ts'].includes(f))).toEqual([]);
});
