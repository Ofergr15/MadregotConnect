// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import he from '../../messages/he.json';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { weekSaves } from '@/lib/plans/week-saves';

/**
 * S74: the plan is saved before anything goes to a watch, and a save that was lost sends nothing.
 * The academy board to several trainees, the club planner's edits, and a send that names no stored plan.
 */

const sends = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { athlete: { id: string } }) => { sends.push(o.athlete.id); return { athleteId: o.athlete.id, athleteName: '', status: 'success' }; } }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'me', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true, email: 'me' } }) }));
vi.mock('@/lib/auth/bearer-headers', async (orig) => ({ ...(await orig<object>()), bearerHeaders: async () => ({}) }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {} }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { POST: pushWorkouts } = await import('@/app/api/garmin/push-workouts/route');
const { AcademyPlanComposer } = await import('@/components/AcademyPlanComposer');

const WEEK = '2026-10-18';
const A = uid(), B = uid();
const workout = { dayOfWeek: 2, name: 'run', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] };

beforeEach(() => {
  sends.length = 0;
  db = createMemoryDb({
    schema: Object.fromEntries(Object.entries((expected as unknown as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)])),
    defaults: { weekly_plans: () => ({ id: uid(), created_at: new Date().toISOString() }), weekly_plan_versions: () => ({ id: uid(), created_at: new Date().toISOString() }) },
  });
  db.tables.athletes.push(...[A, B].map((id) => ({ id, coach_id: COACH_ID, name: 'Trainee', garmin_auth: { t: 1 }, is_academy: true, status: 'active', approved: true, group_id: null })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('a send that belongs to no stored plan', () => {
  const push = async (body: object) => {
    const r = await pushWorkouts(new Request('http://x/api/garmin/push-workouts', { method: 'POST', body: JSON.stringify({ weekStartDate: WEEK, athleteIds: [A], workouts: [workout], ...body }) }) as never);
    return { status: r.status, body: await r.json() };
  };

  it('no plan at all, or one that is not there: nothing goes, and the answer says why', async () => {
    for (const planId of [null, undefined, uid()]) {
      expect(await push({ planId })).toMatchObject({ status: 424, body: { code: 'plan_not_saved', error: expect.stringContaining('לא נשלח כלום') } });
    }
    expect(sends).toEqual([]);
  });

  it('a stored plan goes as before; a body that calls itself a pack\'s workout does not (watchDoor.test.ts)', async () => {
    const planId = uid();
    db.tables.weekly_plans.push({ id: planId, coach_id: COACH_ID, athlete_id: A, week_start_date: WEEK, parsed_workouts: { workouts: [workout] }, status: 'draft' });
    expect((await push({ planId })).status).toBe(200);
    expect((await push({ packWorkout: true })).status).toBe(424);
    expect(sends).toEqual([A]);
  });
});

describe('the academy board to several trainees', () => {
  /** The board open on A's week with A and B picked; `save` answers the one POST /api/plans for both. */
  const sendTo = async (save: (trainees: string[]) => Response | Promise<Response>) => {
    const watch: Array<{ planId: string | null; athleteIds: string[] }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (url === '/api/plans' && init?.method === 'POST') return save(body.trainees.map((x: { athlete_id: string }) => x.athlete_id));
      if (url === '/api/garmin/push-workouts') { watch.push(body); return Response.json({ results: [{ athleteId: body.athleteIds[0], status: 'success' }] }); }
      if (url.startsWith('/api/plans?') && url.includes(`athlete_id=${A}`)) {
        const week = new URL(url, 'http://x').searchParams.get('week_start_date');
        return Response.json({ plans: [{ id: 'pa', week_start_date: week, weekVersion: 'v', parsed_workouts: { workouts: [workout] } }] });
      }
      return Response.json({});
    }));
    const who = (id: string, name: string) => ({ id, name, hasGarmin: true, band: null, paceOffsetSec: null });
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademyPlanComposer athletes={[who(A, 'Noa Levi'), who(B, 'Dan Cohen')]} initialAthleteId={A} /></NextIntlClientProvider>);
    // Not by role: the board behind the open picker is hidden from it.
    const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;
    fireEvent.click(button('Noa Levi'));
    await waitFor(() => expect(button('Dan Cohen')).toBeTruthy());
    fireEvent.click(button('Dan Cohen'));
    const send = he.academyPlanComposer.sendToCount.replace('{count}', '2');
    await waitFor(() => expect(button(send).hasAttribute('disabled')).toBe(false));
    fireEvent.click(button(send));
    // Asked first, with the names; nothing is saved or sent before the yes.
    const ask = () => [...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')].find((d) => /Noa Levi, Dan Cohen|Dan Cohen, Noa Levi/.test(d.textContent!));
    await waitFor(() => expect(ask()).toBeTruthy());
    expect(watch).toEqual([]);
    fireEvent.click([...ask()!.querySelectorAll('button')].find((b) => b.textContent?.includes(send))!);
    await waitFor(() => expect(document.body.textContent).toContain(he.academyPlanComposer.saveFailed));
    return watch.map((w) => [w.athleteIds[0], w.planId]);
  };
  const answer = (...lost: string[]) => (ids: string[]) => Response.json({ plans: ids.map((id) => ({ athlete_id: id, plan: lost.includes(id) ? null : { id: `plan-${id}`, weekVersion: 'v2' } })) }, { status: 201 });

  it("one trainee's save fails: nothing goes to their watch, they are named, and the other gets theirs", async () => {
    expect(await sendTo(answer(A))).toEqual([[B, `plan-${B}`]]);
  });

  it.each([['one has no watch', true, 1], ['nobody has one', false, 0]])('the question counts only who has a watch: %s', async (_n, first, n) => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.startsWith('/api/plans?') && url.includes(`athlete_id=${A}`)
      ? Response.json({ plans: [{ id: 'pa', week_start_date: new URL(url, 'http://x').searchParams.get('week_start_date'), weekVersion: 'v', parsed_workouts: { workouts: [workout] } }] }) : Response.json({}))));
    const who = (id: string, name: string, hasGarmin: boolean) => ({ id, name, hasGarmin, band: null, paceOffsetSec: null });
    render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademyPlanComposer athletes={[who(A, 'Noa Levi', first), who(B, 'Dan Cohen', false)]} initialAthleteId={A} /></NextIntlClientProvider>);
    const button = (text: string, at: ParentNode = document) => [...at.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
    const c = he.academyPlanComposer;
    fireEvent.click(button('Noa Levi')!);
    await waitFor(() => expect(button('Dan Cohen')).toBeTruthy());
    fireEvent.click(button('Dan Cohen')!);
    const send = c.sendToCount.replace('{count}', '2');
    await waitFor(() => expect(button(send)?.hasAttribute('disabled')).toBe(false));
    fireEvent.click(button(send)!);
    const label = n ? c.sendTo.replace('{name}', 'Noa') : c.askSave;
    const ask = () => [...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')].find((d) => button(label, d));
    await waitFor(() => expect(ask()).toBeTruthy());
    expect(ask()!.textContent).toContain(n ? 'ויישלח אל: Noa Levi.' : 'Noa Levi, Dan Cohen');
    if (n) expect(ask()!.textContent).toContain(c.noGarminWarning.replace('{names}', 'Dan Cohen'));
    else expect(ask()!.textContent).not.toContain('ויישלח');
  });

  it('the whole save fails: nothing goes to anybody', async () => {
    expect(await sendTo(() => Response.json({ error: 'x' }, { status: 500 }))).toEqual([]);
  });
});

describe('the club planner\'s edits (lib/plans/week-saves)', () => {
  const later = () => { let end!: (ok: boolean) => void; const p = new Promise<boolean>((r) => { end = r; }); return { p, end }; };

  it('a send waits for the edit still being saved, and takes that edit', async () => {
    const s = weekSaves<string>(), a = later();
    s.run('p', 'edit', () => a.p);
    let answer: unknown = null;
    const asked = s.settled('p').then((r) => { answer = r; });
    await Promise.resolve();
    expect(answer).toBeNull();
    a.end(true);
    await asked;
    expect(answer).toEqual({ ok: true, week: 'edit' });
  });

  it('a lost edit holds the send until the week is saved, and a later good save carries it', async () => {
    const s = weekSaves<string>();
    s.run('p', 'one', async () => false);
    expect(await s.settled('p')).toEqual({ ok: false });
    s.run('p', 'one+two', async () => true);
    expect((await s.settled('p')).ok).toBe(true);
    s.run('p', 'three', async () => { throw new Error('network'); });
    expect((await s.settled('p')).ok).toBe(false);
    expect((await s.settled('another week')).ok).toBe(true);
    s.saving('p')();
    expect((await s.settled('p')).ok).toBe(true);
  });

  it('an earlier save that ends does not free an edit still on its way', async () => {
    const s = weekSaves<string>(), a = later(), b = later();
    s.run('p', 'one', () => a.p);
    s.run('p', 'two', () => b.p);
    a.end(true);
    await a.p; await Promise.resolve();
    s.loaded('p');
    b.end(false);
    expect((await s.settled('p')).ok).toBe(false);
    s.loaded('p');
    expect((await s.settled('p')).ok).toBe(true);
  });

  it('an edit made while the whole week was being saved is still held when that save ends', async () => {
    const s = weekSaves<string>();
    const stored = s.hold('p', 'screen');
    s.run('p', 'edit', async () => false);
    stored();
    expect((await s.settled('p')).ok).toBe(false);
  });

  it('every send of the planner goes through that question first', () => {
    const src = readFileSync('src/app/(app)/dashboard/plan/new/page.tsx', 'utf8');
    expect(src.match(/fetch\('\/api\/garmin\/push-workouts'/g)).toHaveLength(1);
    expect(src).toMatch(/const pushToAthletes = async[\s\S]*?await saves\.settled\(savedPlanId\);\n\s+if \(!stored\.ok\) throw[\s\S]*?fetch\('\/api\/garmin\/push-workouts'/);
  });
});
