import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { CATEGORIES, DEFAULTS, KIND_CATEGORY, OPT_IN_CATEGORIES, type Category } from '@/lib/notifications/prefs';
import {
  GROUP_CATEGORIES,
  PREF_GROUPS,
  UNGROUPED_CATEGORIES,
  applyGroup,
  groupOf,
  groupStates,
} from '@/lib/notifications/categories';

/**
 * The five preference groups (d0112) — club, coach, social, sharing, management — over the per-category
 * prefs every member already has saved. The contract: every category (and so every kind) lands in exactly
 * one group; reading groups never changes anything; switching a group writes only its categories, so no
 * existing setting is lost. The native mirror (NotificationCategoryGroups.swift) pins the same table.
 */

/** The table the native app mirrors, literally. Changing it = change the Swift side in the same round. */
const NATIVE_MIRROR: Record<string, string[]> = {
  club: ['news', 'events', 'program', 'plan_ready', 'workouts'],
  coach: ['coach'],
  social: ['teammates', 'achievements'],
  sharing: ['sharing'],
  management: ['management'],
};

describe('category groups: the table', () => {
  it('is the five groups, in order, matching the native mirror', () => {
    expect([...PREF_GROUPS]).toEqual(['club', 'coach', 'social', 'sharing', 'management']);
    expect(Object.fromEntries(PREF_GROUPS.map((g) => [g, [...GROUP_CATEGORIES[g]]]))).toEqual(NATIVE_MIRROR);
  });

  it('puts every category in exactly one group', () => {
    expect(UNGROUPED_CATEGORIES).toEqual([]);
    for (const c of CATEGORIES) {
      expect(PREF_GROUPS.filter((g) => GROUP_CATEGORIES[g].includes(c)), c).toHaveLength(1);
    }
    expect(PREF_GROUPS.flatMap((g) => GROUP_CATEGORIES[g]).sort()).toEqual([...CATEGORIES].sort());
  });

  it('so every kind with a category has a group', () => {
    for (const [kind, category] of Object.entries(KIND_CATEGORY)) {
      expect(PREF_GROUPS, kind).toContain(groupOf(category));
    }
    expect(groupOf(KIND_CATEGORY.workout_share)).toBe('sharing');
    expect(groupOf(KIND_CATEGORY.coach_message)).toBe('coach');
    expect(groupOf(KIND_CATEGORY.kudos_activity)).toBe('social');
    expect(groupOf(KIND_CATEGORY.signup_request)).toBe('management');
  });
});

describe('category groups: no setting is lost', () => {
  // Every on/off combination of the ten categories: 1024 saved maps.
  const combos: Array<Partial<Record<Category, boolean>>> = [];
  for (let mask = 0; mask < 1 << CATEGORIES.length; mask++) {
    combos.push(Object.fromEntries(CATEGORIES.map((c, i) => [c, !!(mask & (1 << i))])) as Partial<Record<Category, boolean>>);
  }

  it('a group reads on only when all its categories are on, off when all are off, else mixed', () => {
    for (const saved of combos) {
      const s = groupStates(saved, false);
      for (const g of PREF_GROUPS) {
        const vals = GROUP_CATEGORIES[g].map((c) => saved[c]);
        expect(s[g]).toBe(vals.every(Boolean) ? 'on' : vals.some(Boolean) ? 'mixed' : 'off');
      }
    }
  });

  it('switching one group changes only that group\'s categories — every other key as it was', () => {
    for (const saved of combos.filter((_, i) => i % 7 === 0)) {
      const withExtras = { ...saved, language: 'en', quietHours: { enabled: true, from: '23:00', to: '06:00' } };
      for (const g of PREF_GROUPS) {
        for (const on of [true, false]) {
          const next = applyGroup(withExtras, g, on);
          // An opt-in category (plan_ready) is never switched ON by its group; OFF takes it along.
          const changes = (c: Category) => GROUP_CATEGORIES[g].includes(c) && !(on && OPT_IN_CATEGORIES.includes(c));
          for (const c of CATEGORIES) expect(next[c], `${g}=${on} ${c}`).toBe(changes(c) ? on : saved[c]);
          expect(next.language).toBe('en');
          expect(next.quietHours).toEqual(withExtras.quietHours);
          const optInLeftOff = on && GROUP_CATEGORIES[g].some((c) => OPT_IN_CATEGORIES.includes(c) && !saved[c]);
          expect(groupStates(next, false)[g]).toBe(on ? (optInLeftOff ? 'mixed' : 'on') : 'off');
        }
      }
    }
  });

  it('untouched prefs read as the baseline: all on for a member, social mixed/quiet for staff', () => {
    expect(groupStates(null, false)).toEqual({ club: 'mixed', coach: 'on', social: 'on', sharing: 'on', management: 'on' });
    // club is mixed for everyone untouched: plan_ready is opt-in (prefs.ts DEFAULTS).
    expect(groupStates({}, true).social).toBe('mixed');
  });
});

describe("category groups: opt-in categories (S7)", () => {
  it('OPT_IN_CATEGORIES is exactly the categories that default off for everyone', () => {
    expect([...OPT_IN_CATEGORIES].sort()).toEqual(CATEGORIES.filter((c) => !DEFAULTS[c]).sort());
    expect(OPT_IN_CATEGORIES).toContain('plan_ready');
  });

  it("applyGroup('club', true) does not turn plan_ready on", () => {
    expect(applyGroup({}, 'club', true)).toEqual({ news: true, events: true, program: true, workouts: true });
    expect(applyGroup({ plan_ready: false, news: false }, 'club', true)).toMatchObject({ plan_ready: false, news: true });
    expect(applyGroup(null, 'club', true)).not.toHaveProperty('plan_ready');
  });

  it("…keeps it on for a member who asked for it, and 'club' off still turns it off", () => {
    expect(applyGroup({ plan_ready: true }, 'club', true).plan_ready).toBe(true);
    expect(applyGroup({ plan_ready: true }, 'club', false)).toEqual({ news: false, events: false, program: false, plan_ready: false, workouts: false });
  });
});

// ── the route: GET answers groups, PUT { group } writes only that group ──────────────────────────────────

const ME = uid();
const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r),
  mayActFor: (c: { athleteId: string }, id: string) => c.athleteId === id,
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET, PUT } = await import('@/app/api/athletes/notification-prefs/route');
const put = (body: unknown) => PUT(new Request('http://x/api/athletes/notification-prefs', { method: 'PUT', body: JSON.stringify(body) }));
const saved = () => db.tables.athletes.find((a) => a.id === ME)!.notification_prefs;

describe('GET/PUT /api/athletes/notification-prefs — groups (additive)', () => {
  beforeEach(() => {
    db = createMemoryDb({ schema: { athletes: ['id', 'role', 'notification_prefs'] } });
    db.tables.athletes.push({ id: ME, role: 'runner', notification_prefs: { teammates: false, language: 'en', news: false } });
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: ME } });
  });

  it('GET keeps every existing field and adds groups', async () => {
    const body = await (await GET(new Request(`http://x/api/athletes/notification-prefs?athleteId=${ME}`))).json();
    expect(body.prefs).toMatchObject({ teammates: false, news: false, coach: true, sharing: true, language: 'en' });
    expect(body.isStaff).toBe(false);
    expect(body.groups).toEqual({ club: 'mixed', coach: 'on', social: 'mixed', sharing: 'on', management: 'on' });
  });

  it('PUT { group, enabled } writes that group only', async () => {
    const res = await put({ athleteId: ME, group: 'social', enabled: true });
    expect(res.status).toBe(200);
    expect(saved()).toEqual({ teammates: true, achievements: true, language: 'en', news: false });
    expect((await res.json()).groups.social).toBe('on');
  });

  it("PUT { group: 'club', enabled: true } leaves the opt-in plan_ready off", async () => {
    await put({ athleteId: ME, group: 'club', enabled: true });
    expect(saved()).toEqual({ teammates: false, language: 'en', news: true, events: true, program: true, workouts: true });
  });

  it('PUT with an unknown group is a 400 and writes nothing', async () => {
    expect((await put({ athleteId: ME, group: 'everything', enabled: false })).status).toBe(400);
    expect(saved()).toEqual({ teammates: false, language: 'en', news: false });
  });

  it('the old single-category PUT is unchanged', async () => {
    await put({ athleteId: ME, category: 'sharing', enabled: false });
    expect(saved()).toEqual({ teammates: false, language: 'en', news: false, sharing: false });
  });
});
