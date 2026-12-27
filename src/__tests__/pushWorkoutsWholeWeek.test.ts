import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * THE WHOLE WEEK IN ONE REQUEST (feedback bb7fdd49), for the super user until rollout.
 *
 * The planner sent a request per pace group, an athlete at a time: about 3.5 minutes
 * for 18 athletes, and a phone that went to sleep never sent the groups after the
 * first. These drive the route with the delivery itself faked.
 */

const h = vi.hoisted(() => ({
  user: { isStaff: true, isSuperUser: true },
  live: 0,
  peak: 0,
  delivered: [] as Array<{ id: string; workouts: number; cleanDayOnce: boolean }>,
  planUpdates: [] as Array<Record<string, unknown>>,
  kept: [] as unknown[],
  busy: [] as string[],
  store: {} as unknown,
  unread: false,
  status: 'draft',
}));

vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: h.user }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn() }));
vi.mock('@/lib/week-setup/server', async (orig) => ({
  ...(await orig<object>()),
  readSetting: async (_db: unknown, _key: string, fallback: unknown) => { if (h.unread) throw new Error('timeout'); return h.store ?? fallback; },
  writeSetting: async (_db: unknown, _key: string, v: unknown) => { h.store = v; },
  logWeek: async () => {},
}));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (p: unknown) => { h.kept.push(p); } }));
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (a: { athlete: { id: string; name: string }; plannedWorkouts: unknown[]; cleanDayOnce?: boolean }) => {
    h.live++; h.peak = Math.max(h.peak, h.live);
    await new Promise(r => setTimeout(r, 5));
    h.live--;
    h.delivered.push({ id: a.athlete.id, workouts: a.plannedWorkouts.length, cleanDayOnce: !!a.cleanDayOnce });
    if (h.busy.includes(a.athlete.id)) return { athleteId: a.athlete.id, athleteName: a.athlete.name, status: 'failed', error: 'send-running: x', busy: true };
    return { athleteId: a.athlete.id, athleteName: a.athlete.name, status: 'success' };
  },
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      if (table === 'weekly_plans') {
        // Read before the send: the club's draft (no row at all: savedBeforeSent; a read that fails is another case, watchSendKeepsPublishedWeek).
        // Its status is what the last send wrote: a send again asks whether the week is still up.
        const row = () => ({ id: 'p1', athlete_id: null, status: h.status, parsed_workouts: null });
        const read = { select: () => read, eq: () => read, is: () => read, order: async () => ({ data: [row()], error: null }), maybeSingle: async () => ({ data: row(), error: null }) };
        const write = (u: Record<string, unknown>) => { h.planUpdates.push(u); if (typeof u.status === 'string') h.status = u.status; };
        return {
          ...read,
          // A week that is up is written only while it still is: `.in('status', …).select('id')`.
          update: (u: Record<string, unknown>) => ({
            eq: () => ({
              then: (ok: (v: unknown) => unknown) => { write(u); return Promise.resolve({ error: null }).then(ok); },
              select: async () => { write(u); return { data: [{ id: 'p1', parsed_workouts: null }], error: null }; },
              in: (_k: string, among: string[]) => ({ select: async () => { const up = among.includes(h.status); if (up) write(u); return { data: up ? [{ id: 'p1', parsed_workouts: null }] : [], error: null }; } }),
            }),
          }),
        };
      }
      if (table === 'feature_enablements') { // no switch is on
        const none: Record<string, unknown> = { select: () => none, in: () => none, eq: () => none, then: (ok: (v: unknown) => unknown) => ok({ data: [], error: null }) };
        return none;
      }
      const q = {
        select: () => q,
        in: (_k: string, ids: string[]) => { q.ids = ids; return q; },
        ids: [] as string[],
        eq: async () => ({ data: q.ids.map(id => ({ id, name: id })), error: null }),
      };
      return q;
    },
  }),
}));

import { POST } from '@/app/api/garmin/push-workouts/route';

const workout = (d: number) => ({ dayOfWeek: d, name: `d${d}`, steps: [] });
const call = (body: unknown) => POST(new Request('http://x/api/garmin/push-workouts', { method: 'POST', body: JSON.stringify(body) }) as never);
const ids = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`);

describe('the whole week in one request', () => {
  beforeEach(() => {
    h.user = { isStaff: true, isSuperUser: true };
    h.live = 0; h.peak = 0; h.delivered = []; h.planUpdates = []; h.kept = []; h.busy = []; h.store = {}; h.unread = false; h.status = 'draft';
  });

  it('a runner another send is writing to does not have this week: recorded so, alerted, and the week is not pushed', async () => {
    const { notifyStaff } = await import('@/lib/notifications/staff');
    vi.mocked(notifyStaff).mockClear();
    // All three had last hour's version of the week.
    h.store = { '2026-09-27': { at: '', by: '', runners: Object.fromEntries(ids(3, 'g1-').map((id) => [id, { name: id, ok: true, at: '' }])) } };
    h.busy = ['g1-0'];
    const send = (over = {}) => call({ planId: 'p1', weekStartDate: '2026-09-27', wholeWeek: true, batches: [{ workouts: [workout(0)], athleteIds: ids(3, 'g1-') }], ...over });
    const body = await (await send()).json();
    expect(body.results.find((r: { athleteId: string }) => r.athleteId === 'g1-0')).toMatchObject({ status: 'failed', busy: true });
    const runners = () => (h.store as Record<string, { runners: Record<string, { ok: boolean; error?: string }> }>)['2026-09-27'].runners;
    expect(runners()['g1-0']).toMatchObject({ ok: false, error: 'send-running: x' });
    expect(runners()['g1-1'].ok).toBe(true);
    expect(h.planUpdates).toEqual([{ status: 'partial' }]);
    expect(notifyStaff).toHaveBeenCalledTimes(1);
    // Sent again to them alone: now everybody has it.
    h.busy = []; h.planUpdates = [];
    await send({ resend: true, batches: [{ workouts: [workout(0)], athleteIds: ['g1-0'] }] });
    expect(runners()['g1-0'].ok).toBe(true);
    expect(h.planUpdates).toEqual([{ status: 'pushed' }]);
  });

  it('the record could not be read: the other weeks\' stay, and a resend to one does not call the week everybody\'s', async () => {
    const others = { '2026-09-20': { at: '', by: '', runners: { a: { name: 'a', ok: true, at: '' } } } };
    h.store = structuredClone(others); h.unread = true;
    const send = (over = {}) => call({ planId: 'p1', weekStartDate: '2026-09-27', wholeWeek: true, batches: [{ workouts: [workout(0)], athleteIds: ['a'] }], ...over });
    expect((await send()).status).toBe(200);
    expect(h.planUpdates).toEqual([{ status: 'pushed' }]); // a whole send knows its own results
    await send({ resend: true });
    expect(h.planUpdates).toHaveLength(1);
    expect(h.store).toEqual(others);
  });

  it('delivers every group\'s athletes their own group\'s week, a few at a time', async () => {
    const res = await call({
      planId: 'p1', weekStartDate: '2026-09-27', wholeWeek: true,
      batches: [
        { workouts: [workout(0), workout(1)], athleteIds: ids(5, 'g1-') },
        { workouts: [workout(0)], athleteIds: ids(4, 'g2-') },
      ],
    });
    const body = await res.json();
    expect(body.results).toHaveLength(9);
    expect(h.delivered.filter(d => d.id.startsWith('g1-')).every(d => d.workouts === 2)).toBe(true);
    expect(h.delivered.filter(d => d.id.startsWith('g2-')).every(d => d.workouts === 1)).toBe(true);
    expect(h.peak).toBe(3);
    expect(h.delivered.every(d => d.cleanDayOnce)).toBe(true);
  });

  it('writes the plan\'s status itself, and keeps the work alive past the phone', async () => {
    await call({ planId: 'p1', weekStartDate: '2026-09-27', wholeWeek: true, batches: [{ workouts: [workout(0)], athleteIds: ['a'] }] });
    expect(h.planUpdates).toEqual([{ status: 'pushed' }]);
    expect(h.kept).toHaveLength(1);
    // Some days of a week that is up, with the record of a week that was not whole. Of a draft nobody sees: draftIsNotSent.
    h.status = 'partial'; h.store = {};
    await call({ planId: 'p1', weekStartDate: '2026-09-27', wholeWeek: false, batches: [{ workouts: [workout(0)], athleteIds: ['a'] }] });
    expect(h.planUpdates[1]).toEqual({ status: 'partial' });
  });

  // #88 rolled out 2026-10-16: any staff sender gets the server-finished whole week.
  // A single batch (an older client, the history re-push) still goes as before.
  it('is every staff sender\'s, and a single batch still works as before', async () => {
    h.user = { isStaff: true, isSuperUser: false };
    const whole = await call({ planId: 'p1', weekStartDate: '2026-09-27', wholeWeek: true, batches: [{ workouts: [workout(0)], athleteIds: ['a'] }] });
    expect(whole.status).toBe(200);
    expect(h.delivered.map(d => d.id)).toEqual(['a']);
    h.delivered = []; h.planUpdates = []; h.kept = []; h.peak = 0;
    await call({ planId: 'p1', weekStartDate: '2026-09-27', workouts: [workout(0)], athleteIds: ids(4, 'x') });
    expect(h.delivered).toHaveLength(4);
    expect(h.peak).toBe(1);
    expect(h.planUpdates).toEqual([]);
    expect(h.kept).toEqual([]);
    // A two-a-day keeps both sessions whoever sends it.
    expect(h.delivered.every(d => d.cleanDayOnce)).toBe(true);
  });

  it('is asked for by the planner whoever sends', async () => {
    const { readFileSync } = await import('fs');
    const page = readFileSync('src/app/(app)/dashboard/plan/new/page.tsx', 'utf8');
    expect(page).toMatch(/try \{[^}]*?await post\(\{ batches: jobs, wholeWeek: days === null, /);
    expect(page).not.toMatch(/if \(superUser\) \{\s*try \{\s*await post\(\{ batches/);
  });

  it('"update the watches" sends each runner only the days they were named for, as a send again', async () => {
    const { readFileSync } = await import('fs');
    const page = readFileSync('src/app/(app)/dashboard/plan/new/page.tsx', 'utf8');
    const fn = page.split('const updateWatches = async')[1].split('\n  };\n')[0];
    expect(fn).toContain('watchChanges.days.filter((d) => d.stale.includes(a.id))');
    expect(fn).toContain("pushToAthletes(who, theirs.split(',').map(Number), undefined, true)");
    expect(fn).not.toMatch(/pushToAthletes\(people/);
    // A set that is refused is caught inside the loop, and its error comes after the last one.
    expect(fn).toMatch(/for \(const \[theirs, who\] of byDays\) \{[\s\S]*?try \{ results\.push\([\s\S]*?\} catch \(err\) \{ refused \?\?= \{ err \}; \}[\s\S]*?\n      \}\n      if \(refused\) throw refused\.err;/);
  });

  it('both of its "again" buttons say so, and no other send of what the picker holds; not while the week is a draft, which would be refused', async () => {
    const { readFileSync } = await import('fs');
    const page = readFileSync('src/app/(app)/dashboard/plan/new/page.tsx', 'utf8');
    const fn = (name: string) => page.split(`const ${name} = async`)[1].split('\n  };\n')[0];
    for (const name of ['retryFailed', 'retryIds']) expect(fn(name)).toMatch(/await pushToAthletes\([\s\S]*?, undefined, undefined, true\s*\);/);
    // Never sent beside picked days: a request of their own (plannerWatches), a send again as well.
    expect(fn('retryIds')).toContain('await pushToAthletes(who, days, undefined, true);');
    expect(page.match(/undefined, undefined, true\s*\)/g)).toHaveLength(2);
    expect(fn('pushToAthletes')).toContain("const isUp = weekPlans.some((p) => p.id === savedPlanId && (p.status === 'pushed' || p.status === 'partial'));");
    expect(fn('pushToAthletes')).toContain('...(again && isUp ? { resend: true } : {})');
  });
});
