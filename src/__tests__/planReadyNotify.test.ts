import { describe, it, expect, vi } from 'vitest';
const sent: any[] = [];
vi.mock('@/lib/push', () => { const notifyAthlete = vi.fn(async (o: any) => { sent.push(o); return {}; }); return { notifyAthlete, notifyAthletes: async (l: any[]) => Promise.allSettled(l.map((o) => (notifyAthlete as any)(o))) }; });
import { notifyPlanReady, PLAN_RUNNER_URL, PLAN_STAFF_URL } from '@/lib/plan-builder/server';
import { isValidPushUrl, matchPushTarget } from '@/lib/notifications/push-targets';

function db(rows: any[]) {
  return { from: () => ({ select: () => ({ in: async () => ({ data: rows, error: null }) }) }) } as any;
}

describe('notify me when the plan is published (plan_ready)', () => {
  it('pushes only members who opted in, on the opt-in category', async () => {
    sent.length = 0;
    const n = await notifyPlanReady(db([
      { id: 'a', notification_prefs: { plan_ready: true } },
      { id: 'b', notification_prefs: {} },
      { id: 'c', notification_prefs: { plan_ready: false } },
      { id: 'd', notification_prefs: null },
    ]), '2026-11-22', ['a', 'b', 'c', 'd']);
    expect(n).toBe(1);
    expect(sent.map((s) => s.athleteId)).toEqual(['a']);
    // category = plan_ready: notifyAthlete's own mute + quiet-hours path applies to it.
    expect(sent[0]).toMatchObject({ kind: 'plan_ready', category: 'plan_ready', url: '/dashboard' });
  });
  it('a first publish calls it; a change does not', async () => {
    const src = (await import('fs')).readFileSync('src/lib/plan-builder/server.ts', 'utf8');
    expect(src).toMatch(/if \(!changes\) await notifyPlanReady\(/);
  });
  // `/today` and `/coach/plan` were known to neither the web nor the app, so every
  // plan-builder push opened a 404 on the web and the home screen in the app.
  it('every plan push opens a real screen on both clients', async () => {
    for (const url of [PLAN_RUNNER_URL, '/dashboard/program?week=2026-11-22', PLAN_STAFF_URL, `${PLAN_STAFF_URL}?job=1`]) {
      expect(isValidPushUrl(url), url).toBe(true);
      expect(matchPushTarget(url)?.nativeOnly, url).toBeFalsy();
    }
    const src = (await import('fs')).readFileSync('src/lib/plan-builder/server.ts', 'utf8');
    expect(src).not.toMatch(/url: ['`]\/(today|coach\/plan)/);
  });
});
