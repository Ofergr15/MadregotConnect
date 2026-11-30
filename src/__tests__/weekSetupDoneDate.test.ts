import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Round 8 bug hunt (task 235): POST /api/week-setup/done took any YYYY-MM-DD shape, so a
 * "2026-02-30" week still pushed every admin ("… לשבוע מוכנים") about a week that does not
 * exist. A calendar date is required now; nothing is logged or sent otherwise.
 */
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'coach-1' } }) }));
const sent: string[] = [];
vi.mock('@/lib/week-setup/server', () => ({
  logWeek: async (_s: unknown, week: string) => { sent.push(`log:${week}`); },
  tellWeekAdmins: async (_s: unknown, week: string) => { sent.push(`push:${week}`); return 1; },
}));
const maybeSingle = async () => ({ data: { name: 'Coach' } });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }) }) }));
const { POST } = await import('@/app/api/week-setup/done/route');

const post = (week: string) => POST(new Request('http://x/api/week-setup/done', { method: 'POST', body: JSON.stringify({ week, sections: ['workouts'] }) }));

beforeEach(() => { sent.length = 0; });

describe('POST /api/week-setup/done — week date', () => {
  it('an impossible date is a 400 and nobody is pushed', async () => {
    for (const w of ['2026-02-30', '2026-13-01', '2026-11-31']) expect((await post(w)).status, w).toBe(400);
    expect(sent).toEqual([]);
  });
  it('a real week logs and tells the admins', async () => {
    expect((await post('2026-11-29')).status).toBe(200);
    expect(sent).toEqual(['log:2026-11-29', 'push:2026-11-29']);
  });
});
