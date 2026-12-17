import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Round 8, task 212: an anonymous poll (migration 164) never returns who voted — not to
 * members, not to staff, not to the super user. Counts stay. Covers both routes that
 * return per-option people: the staff results (admin/content/surveys/[id]) and the
 * member answer screen (surveys/[id]).
 */
const h = vi.hoisted(() => ({
  survey: {} as Record<string, unknown>,
  caller: { isSuperUser: false, isStaff: true, athleteId: 'me' } as Record<string, unknown>,
}));

const RESPONSES = [
  { athlete_id: 'a', option_index: 0, created_at: '2026-11-01T08:00:00Z' },
  { athlete_id: 'b', option_index: 1, created_at: '2026-11-01T08:01:00Z' },
  { athlete_id: 'a', option_index: 1, created_at: '2026-11-01T08:02:00Z' },
  { athlete_id: 'me', option_index: 1, created_at: '2026-11-01T08:03:00Z' },
];
const NAMES: Record<string, string> = { a: 'Eylon', b: 'Asaf', me: 'Sahar', c: 'Noa' };

vi.mock('@/lib/athletes/test-caller-scope', () => ({
  // Not what these tests are about: no test-account caller here (App Review gate, test-caller-scope).
  callerVisibility: async () => ({ scope: null, hidden: new Set<string>(), sees: () => true }),
  isTestCaller: async () => false,
}));
vi.mock('@/lib/access/require-content', () => ({ requireContentLevel: async () => ({ denied: null }) }));
vi.mock('@/lib/auth/require-approver', () => ({ requireApprover: async () => ({ denied: null, email: 'x' }) }));
vi.mock('@/lib/surveys', () => ({
  surveyAudienceIds: async () => ['a', 'b', 'me', 'c'],
  cancelSurveyReminders: async () => {},
  notifySurveyNonResponders: async () => 0,
}));
vi.mock('@/lib/athletes/test-accounts', () => ({
  testAccountIds: async () => new Set<string>(),
  hiddenTestAccountsFor: () => new Set<string>(),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      let ids: string[] | null = null;
      const result = () => {
        if (table === 'survey_responses') {
          // The member route joins athletes!inner; the staff route reads plain rows.
          return { data: RESPONSES.map((r) => ({ ...r, athletes: { id: r.athlete_id, name: NAMES[r.athlete_id], status: 'active' } })) };
        }
        if (table === 'athletes') return { data: (ids ?? Object.keys(NAMES)).map((id) => ({ id, name: NAMES[id], group_id: 'g1' })) };
        if (table === 'groups') return { data: [{ id: 'g1', name: '1' }] };
        return { data: [] };
      };
      const q: any = {
        select: () => q, eq: () => q, is: () => q, limit: () => q, order: () => q, range: () => q,
        in: (_k: string, v: string[]) => { ids = v; return q; },
        // The member route reads the viewer's own row for the audience check (task 175).
        maybeSingle: async () => ({
          data: table === 'surveys' ? h.survey : table === 'athletes' ? { id: 'me', group_id: 'g1', is_academy: false } : null,
          error: null,
        }),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej),
      };
      return q;
    },
  }),
}));

import { GET as staffGet } from '@/app/api/admin/content/surveys/[id]/route';
import { GET as memberGet } from '@/app/api/surveys/[id]/route';

const params = { params: Promise.resolve({ id: 's' }) };
const staff = () => staffGet(new Request('http://x/api/admin/content/surveys/s'), params).then((r) => r.json());
const member = () => memberGet({ nextUrl: new URL('http://x/api/surveys/s?athleteId=me') } as never, params).then((r) => r.json());

const allText = (body: unknown) => JSON.stringify(body);

describe('anonymous poll: no voter names for any caller (task 212)', () => {
  beforeEach(() => {
    h.survey = { id: 's', question_he: 'q', options_he: ['x', 'y'], audience_type: 'all', audience_id: null, anonymous: true, multi_answer: true, closes_at: null, created_at: '2026-11-01T07:00:00Z' };
    h.caller = { isSuperUser: false, isStaff: true, athleteId: 'me' };
  });

  it('staff results: people empty, counts kept', async () => {
    const body = await staff();
    expect(body.options.map((o: any) => o.people)).toEqual([[], []]);
    expect(body.options.map((o: any) => o.count)).toEqual([1, 3]);
    expect(body.answered).toBe(3);
    // No voter name anywhere in the options part.
    for (const n of ['Eylon', 'Asaf', 'Sahar']) expect(allText(body.options)).not.toContain(n);
  });

  it('staff results: a named poll still names', async () => {
    h.survey = { ...h.survey, anonymous: false };
    const body = await staff();
    expect(body.options.map((o: any) => o.people.map((p: any) => p.name))).toEqual([['Eylon'], ['Asaf', 'Eylon', 'Sahar']]);
    expect(body.options.map((o: any) => o.count)).toEqual([1, 3]);
  });

  for (const [who, caller] of [
    ['a member', { isSuperUser: false, isStaff: false, athleteId: 'me' }],
    ['staff', { isSuperUser: false, isStaff: true, athleteId: 'me' }],
    ['the super user', { isSuperUser: true, isStaff: false, athleteId: 'me' }],
  ] as const) {
    it(`member route, ${who}: no names, no real ids but the caller's own`, async () => {
      h.caller = caller;
      const body = await member();
      const people = body.results.flatMap((r: any) => r.people);
      expect(people.every((p: any) => p.name === '')).toBe(true);
      expect(people.map((p: any) => p.id).filter((id: string) => !id.startsWith('anon-'))).toEqual(['me']);
      for (const n of ['Eylon', 'Asaf', 'Sahar']) expect(allText(body.results)).not.toContain(n);
    });
  }

  it('member route: one stand-in per voter, so a multi-answer poll counts people right', async () => {
    const body = await member();
    const ids = new Set(body.results.flatMap((r: any) => r.people.map((p: any) => p.id)));
    expect(ids.size).toBe(3); // a, b, me — a picked two options but is one person
    expect(body.results.map((r: any) => r.people.length)).toEqual([1, 3]);
  });

  it('member route: a named poll still names, for a member too', async () => {
    h.survey = { ...h.survey, anonymous: false };
    h.caller = { isSuperUser: false, isStaff: false, athleteId: 'me' };
    const body = await member();
    expect(body.results[1].people.map((p: any) => p.name)).toEqual(['Asaf', 'Eylon', 'Sahar']);
  });
});
