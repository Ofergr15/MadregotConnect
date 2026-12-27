// @vitest-environment happy-dom
// The mark "their plan is written outside the system" (api/academy/monitor-only): who may set it, what it writes, and that it does
// nothing else; its toggle on the trainee's page, and the words on the coach's screens. Synthetic people only.
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

const h = vi.hoisted(() => ({
  db: null as unknown as { client: any; tables: Record<string, any[]> }, // eslint-disable-line @typescript-eslint/no-explicit-any
  caller: {} as Record<string, unknown>, coaches: [] as string[], pushed: 0, api: null as unknown, mutate: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async () => { h.pushed++; } }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), useApi: () => ({ data: h.api, mutate: h.mutate }), apiHeaders: async () => ({}) }));

const { GET, PUT } = await import('@/app/api/academy/monitor-only/route');
const { MonitorOnlyToggle } = await import('@/components/academy/MonitorOnlyToggle');
const { DispatchList } = await import('@/components/academy/WatchDispatch');
const { PlansWeekStatusView } = await import('@/components/academy/PlansWeekStatus');
const { buildPlanWeekStatus } = await import('@/lib/academy/week-status');

const SWITCH = { feature: 'plan_kept_outside', scope_type: 'club', scope_id: '*', enabled: true };
const rows = () => h.db.tables.feature_enablements.filter((r) => r.feature === 'plan_kept_outside_person').map((r) => [r.scope_type, r.scope_id, r.enabled, r.set_by]);
const get = async () => { const r = await GET(new Request('http://x/api?athleteId=t')); return [r.status, await r.json()]; };
const put = async (body: object = { athleteId: 't', on: true }) => { const r = await PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify(body) })); return [r.status, await r.json()]; };
const as = (o: object) => { h.caller = { isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'], athleteId: 'c1', email: 'c1@example.com', ...o }; };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  h.pushed = 0; h.api = null; h.mutate.mockReset();
  h.db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'is_academy', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'group_id', 'role', 'extra_roles', 'coach_id', 'status', 'garmin_auth', 'approved', 'email'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      feature_enablement_audit: ['feature', 'scope_type', 'scope_id', 'enabled', 'previous', 'set_by', 'set_by_name', 'set_at'],
      workout_deliveries: ['id', 'athlete_id'],
    },
    unique: { feature_enablements: [['feature', 'scope_type', 'scope_id']] },
  }) as never;
  h.db.tables.athletes.push({ id: 't', name: 'ט', coach_id: COACH_ID, is_academy: true, academy_coach_id: 'c1' }, { id: 'c1', name: 'מ' }, { id: 'c2', name: 'ל' });
  h.db.tables.feature_enablements.push({ ...SWITCH });
  as({});
});

describe('the route', () => {
  it('their coach turns it on and off: one row and who did it each time, and nothing is sent or deleted', async () => {
    h.db.tables.workout_deliveries.push({ id: 'd', athlete_id: 't' });
    expect(await get()).toEqual([200, { available: true, on: false }]);
    expect(await put()).toEqual([200, { available: true, on: true }]);
    expect(await get()).toEqual([200, { available: true, on: true }]);
    expect(rows()).toEqual([['athlete', 't', true, 'c1']]);
    expect(await put({ athleteId: 't', on: false })).toEqual([200, { available: true, on: false }]);
    expect(rows()).toEqual([['athlete', 't', false, 'c1']]);
    expect(h.db.tables.feature_enablement_audit.map((r) => [r.enabled, r.previous, r.set_by_name])).toEqual([[true, null, 'מ'], [false, true, 'מ']]);
    expect([h.pushed, h.db.tables.workout_deliveries.length]).toEqual([0, 1]);
  });
  it.each([
    ['a manager of the academy', { athleteId: 'm', role: 'academy_manager', roles: ['academy_manager'] }, 200],
    ['an admin', { athleteId: 'ad', role: 'admin', roles: ['admin'] }, 200],
    ['a super user', { athleteId: null, isSuperUser: true }, 200],
    ['a coach of others', { athleteId: 'c2' }, 403],
    ['the trainee', { athleteId: 't', isStaff: false, role: 'athlete', roles: [] }, 403],
    ['somebody viewing as another person', { viewingAsBy: 'ad' }, 403],
  ])('%s: %#', async (_n, who, status) => {
    as(who);
    expect((await put())[0]).toBe(status);
    expect(rows()).toHaveLength(status === 200 ? 1 : 0);
  });
  it('the switch is off: the page has nothing to show and nothing is written', async () => {
    h.db.tables.feature_enablements.length = 0;
    expect(await get()).toEqual([200, { available: false, on: false }]);
    expect((await put())[0]).toBe(404);
    expect(rows()).toEqual([]);
  });
  it('somebody who is not in the academy: not marked, and a mark that stayed can be taken off', async () => {
    h.db.tables.athletes[0].is_academy = false;
    as({ athleteId: 'm', role: 'academy_manager', roles: ['academy_manager'] });
    expect(await put()).toEqual([409, { error: 'Not in the academy', code: 'not_academy' }]);
    expect(rows()).toEqual([]);
    h.db.tables.feature_enablements.push({ feature: 'plan_kept_outside_person', scope_type: 'athlete', scope_id: 't', enabled: true, set_by: 'c1' });
    expect((await put({ athleteId: 't', on: false }))[0]).toBe(200);
    expect(rows().map((r) => r[2])).toEqual([false]);
  });
  it('a request that does not say on or off is refused', async () => {
    for (const b of [{ athleteId: 't' }, { on: true }, { athleteId: 't', on: 'true' }]) expect((await put(b))[0]).toBe(400);
    expect(rows()).toEqual([]);
  });
  it('not saved, or no line about who: an error, and the mark is as it was', async () => {
    const from = h.db.client.from.bind(h.db.client);
    const fail = (table: string, op: string) => { h.db.client.from = (t: string) => { const q = from(t); if (t === table) q[op] = async () => ({ data: null, error: { message: 'down' } }); return q; }; };
    fail('feature_enablement_audit', 'insert');
    expect((await put())[0]).toBe(500);
    expect(rows().map((r) => r[2])).toEqual([false]);
    fail('feature_enablements', 'upsert');
    expect((await put())[0]).toBe(500);
    fail('feature_enablements', 'select');
    // `select` answers a promise here, so the chain breaks: the read failed.
    expect((await get())[0]).toBe(503);
  });
});

const show = (ui: React.ReactElement, locale: 'he' | 'en' = 'he') => { cleanup(); return render(<NextIntlClientProvider locale={locale} messages={(locale === 'he' ? he : en) as never}>{ui}</NextIntlClientProvider>); };

describe('the toggle on the trainee\'s page', () => {
  it('is not there while the switch is off or was not read', () => {
    for (const api of [null, { available: false, on: false }]) { h.api = api; expect(show(<MonitorOnlyToggle athleteId="t" />).container.textContent).toBe(''); }
  });
  it('says what it does, saves, and moves only by what the server answered', async () => {
    h.api = { available: true, on: false };
    const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ available: true, on: true })));
    show(<MonitorOnlyToggle athleteId="t" />);
    const sw = screen.getByRole('switch', { name: 'התוכנית נכתבת מחוץ למערכת' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await act(async () => { fireEvent.click(sw); });
    expect(JSON.parse(String(fetched.mock.calls[0][1]?.body))).toEqual({ athleteId: 't', on: true });
    expect(h.mutate).toHaveBeenCalledWith({ available: true, on: true }, { revalidate: false });
    h.api = { available: true, on: true };
    show(<MonitorOnlyToggle athleteId="t" />);
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(document.body.textContent).toContain('מה שכבר בשעון נשאר שם');
    show(<MonitorOnlyToggle athleteId="t" />, 'en');
    expect(document.body.textContent).toContain('Monitoring only');
  });
  it('not saved: it says so', async () => {
    h.api = { available: true, on: false };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 500 }));
    show(<MonitorOnlyToggle athleteId="t" />);
    await act(async () => { fireEvent.click(screen.getByRole('switch')); });
    expect(screen.getByRole('alert').textContent).toBe('הסימון לא נשמר. אפשר לנסות שוב.');
  });
});

describe('the academy\'s screens', () => {
  const roster = [{ athleteId: 't', name: 'ט', hasGarmin: true, connection: 'live', planWorkouts: 3, sendableWorkouts: 0, unsentDays: [], uncheckedDays: [], monitorOnly: true }] as never;
  const empty = { rows: [], summary: { onAccount: 0, ranFromIt: 0, unconfirmed: 0, blind: 0 }, needsAttention: [] };
  it('the week\'s tiles: in none of them, named under them, and not "everything arrived"', () => {
    expect(buildPlanWeekStatus(roster, empty as never, { weekStart: '2026-10-04' })).toEqual({ total: 1, delivered: 0, undelivered: 0, noPlan: 0, needs: [], monitorOnly: ['ט'] });
    show(<PlansWeekStatusView roster={roster} report={empty as never} weekStart="2026-10-04" onBuild={() => {}} />);
    expect(document.body.textContent).toContain('מעקב בלבד, בלי שליחה לשעון: ט');
    expect(document.body.textContent).not.toContain((he as never as Record<string, Record<string, string>>).plansWeekStatus.allDelivered);
  });
  it('the watches screen: a box of their own, not "saved and not sent"', () => {
    show(<DispatchList report={{ ...empty, roster } as never} />);
    expect(document.body.textContent).toContain('מעקב בלבד, בלי שליחה לשעון');
    expect(document.body.textContent).not.toContain((he as never as Record<string, Record<string, string>>).watchDispatch.savedNotSent);
    show(<DispatchList report={{ ...empty, roster: [], monitorUnread: true } as never} />);
    expect(document.body.textContent).toContain('לא הצלחנו לבדוק מי במעקב בלבד');
  });
});
