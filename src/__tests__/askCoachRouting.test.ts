import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T119 — "שאל את המאמן": a trainee's message reaches their coach AND the leader of THEIR
 * pack, behind `ask_coach_leader_routing`. A leader of another pack hears nothing, a
 * leader never gets the text, and a null routing answer keeps today's coaches + managers.
 */

type Row = Record<string, unknown>;

const caller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: caller() }) }));
vi.mock('@/lib/academy/pairing-server', () => ({ isAcademyManager: () => false }));
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsOf: async () => ['coach-a'] }));
vi.mock('@/lib/academy/thread-server', () => ({ academyManagerAthleteIds: async () => ['manager'] }));

const flagOn = vi.fn(async () => true);
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: () => flagOn() }));

const routed = vi.fn(async (): Promise<string[] | null> => null);
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: () => routed() }));

const pushes: Array<{ athleteId: string; kind: string; title: string; body: string; url: string }> = [];
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: { athleteId: string; kind: string; url: string; copy: (l: 'he') => { title: string; body: string } }) => {
    const c = o.copy('he');
    pushes.push({ athleteId: o.athleteId, kind: o.kind, url: o.url, title: c.title, body: c.body });
    return { subscriptions: 1, delivered: 1 };
  },
}));

vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({ channel: () => ({ sendMessage: async () => ({ message: { id: 'm1' } }) }) }),
}));

// Two packs, a leader each. The trainee runs in pack-1.
const TABLES: Record<string, Row[]> = {
  athletes: [
    { id: 'trainee', name: 'Noa Levi', is_academy: true, academy_coach_id: 'coach-a', group_id: 'pack-1', role: 'runner' },
    { id: 'leader-1', name: 'L1', group_id: 'pack-1', role: 'runner' },
    { id: 'leader-2', name: 'L2', group_id: 'pack-2', role: 'runner' },
    { id: 'coach-a', name: 'Coach', role: 'academy_coach' },
    { id: 'admin', name: 'Admin', role: 'admin' },
  ],
  pack_leaders: [
    { pack_id: 'pack-1', athlete_id: 'leader-1' },
    { pack_id: 'pack-2', athlete_id: 'leader-2' },
  ],
};

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      let rows = [...(TABLES[table] ?? [])];
      const q: Record<string, unknown> = {};
      Object.assign(q, {
        select: () => q,
        eq: (c: string, v: unknown) => { rows = rows.filter(r => r[c] === v); return q; },
        in: (c: string, v: unknown[]) => { rows = rows.filter(r => v.includes(r[c])); return q; },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (res: (r: { data: Row[]; error: null }) => unknown) => res({ data: rows, error: null }),
      });
      return q;
    },
  }),
}));

const { POST } = await import('@/app/api/academy/threads/messages/route');
const { splitAskCoachRecipients } = await import('@/lib/academy/ask-coach');

const send = (text = 'מה עושים עם הברך?') =>
  POST(new Request('http://x/api/academy/threads/messages', { method: 'POST', body: JSON.stringify({ athleteId: 'trainee', text }) }));
const who = () => pushes.map(p => p.athleteId).sort();

beforeEach(() => {
  pushes.length = 0;
  caller.mockReturnValue({ athleteId: 'trainee', isStaff: false, isSuperUser: false, role: 'runner' });
  flagOn.mockResolvedValue(true);
  routed.mockResolvedValue(null);
});

describe('POST /api/academy/threads/messages — ask_coach routing', () => {
  it('reaches the coach, the manager, and the leader of THAT pack only', async () => {
    expect((await send()).status).toBe(200);
    expect(who()).toEqual(['coach-a', 'leader-1', 'manager']);
    expect(who()).not.toContain('leader-2');
  });

  it('every non-leader recipient is staff', async () => {
    await send();
    const staffIds = new Set(['coach-a', 'manager', 'admin']);
    for (const p of pushes) {
      if (p.athleteId === 'leader-1') continue;
      expect(staffIds.has(p.athleteId)).toBe(true);
    }
  });

  it('the leader gets a nudge that names the trainee and carries none of the text', async () => {
    await send('כואבת לי הברך');
    const leader = pushes.find(p => p.athleteId === 'leader-1')!;
    expect(leader.kind).toBe('ask_coach_leader');
    expect(leader.title).toContain('Noa Levi');
    expect(`${leader.title} ${leader.body}`).not.toContain('ברך');
    expect(leader.url).not.toContain('thread');
    // The one who asked, not a bare home screen.
    expect(leader.url).toMatch(/^\/dashboard\/teammate\/[^/]+$/);
  });

  it('routing configured: staff = the coaches plus the routed list, leader still added', async () => {
    routed.mockResolvedValue(['admin']);
    await send();
    expect(who()).toEqual(['admin', 'coach-a', 'leader-1']);
  });

  it('flag off: exactly today — coaches and managers, no leader', async () => {
    flagOn.mockResolvedValue(false);
    await send();
    expect(who()).toEqual(['coach-a', 'manager']);
  });

  it('a coach writing reaches the trainee only, never a leader', async () => {
    caller.mockReturnValue({ athleteId: 'coach-a', isStaff: true, isSuperUser: false, role: 'academy_coach' });
    await send('תשובה');
    expect(who()).toEqual(['trainee']);
  });
});

describe('splitAskCoachRecipients', () => {
  it('null routing falls back to the managers; the trainee is on no list; no one is on both', () => {
    expect(splitAskCoachRecipients({ traineeId: 't', coachIds: ['c'], managerIds: ['m'], routed: null, leaderIds: ['l', 'c', 't'] }))
      .toEqual({ staff: ['c', 'm'], leaders: ['l'] });
  });

  it('routing to nobody still keeps the trainee\'s own coaches', () => {
    expect(splitAskCoachRecipients({ traineeId: 't', coachIds: ['c'], managerIds: ['m'], routed: [], leaderIds: [] }))
      .toEqual({ staff: ['c'], leaders: [] });
  });
});
