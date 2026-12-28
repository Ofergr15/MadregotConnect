import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ACADEMY_SETTINGS } from '@/lib/academy/settings';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * `academy_missed_streak` at its three doors: the coach's day, the trainee's page and the academy's settings. Off, none
 * of them reads or says anything of it. (Who is counted: missedStreakServer.test.ts.)
 */

const COACH = uid();
const MINE = uid();
const PERSON = { athleteId: MINE, name: 'Aviv', count: 4, first: '2026-12-13', last: '2026-12-22', lastRun: null, lastSyncAt: '2026-12-25T06:12:00Z' };
const ANSWER = { threshold: 3, people: [PERSON], noData: [], counts: new Map([[MINE, 4]]) };

let on = false;
let access: Response | null = null;
let isAcademy = true;
const missedForScreen = vi.fn();
vi.mock('@/lib/academy/missed-streak-server', () => ({ MISSED_STREAK_FEATURE: 'academy_missed_streak', missedForScreen: (...a: unknown[]) => missedForScreen(...a) }));
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<typeof import('@/lib/features/server')>()),
  isFeatureEnabled: async (key: string) => key === 'academy_missed_streak' && on,
}));
const caller = { athleteId: COACH, isStaff: true, isSuperUser: false, role: 'academy_coach', roles: ['academy_coach'] };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/academy/pairing-server', () => ({
  visibleTraineeIds: async () => new Set([MINE]),
  isAcademyManager: () => true,
  requireAcademyManager: async () => ({ denied: null, caller }),
  requireTraineeAccess: async () => ({ denied: access, caller, pair: { isAcademy } }),
}));
vi.mock('@/lib/academy/book-server', () => ({ allAcademyTraineeIds: async () => [MINE] }));
vi.mock('@/lib/academy/report', () => ({
  computeAcademyWeekAdherence: async () => ({ athletes: [{ athleteId: MINE, name: 'Aviv', week: { workouts: [] } }] }),
}));
let stored = DEFAULT_ACADEMY_SETTINGS;
vi.mock('@/lib/academy/settings-server', () => ({ readAcademySettings: async () => stored, loadAcademySettings: async () => stored }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const today = await import('@/app/api/academy/coach-today/route');
const page = await import('@/app/api/academy/missed-streak/route');
const settings = await import('@/app/api/academy/settings/route');

const board = async () => (await today.GET(new Request('http://x/api/academy/coach-today'))).json();
const one = (q = `?athleteId=${MINE}`) => page.GET(new Request(`http://x/api/academy/missed-streak${q}`));
const save = (body: unknown) => settings.PUT(new Request('http://x/api/academy/settings', { method: 'PUT', body: JSON.stringify(body) }));

beforeEach(() => {
  on = false; access = null; isAcademy = true; stored = DEFAULT_ACADEMY_SETTINGS;
  missedForScreen.mockReset().mockResolvedValue(ANSWER);
  db = createMemoryDb({ schema: {
    athletes: ['id', 'avatar_url', 'phone', 'is_academy', 'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason'],
    academy_settings: ['id', 'coach_id', 'settings', 'updated_at'],
    workout_feedback: ['athlete_id', 'garmin_activity_id', 'created_at', 'feel', 'difficulty', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'coach_reply'],
  } });
  db.tables.athletes.push({ id: MINE, avatar_url: null, phone: null, is_academy: true });
});

describe("the coach's day", () => {
  it('off: not read, not named', async () => {
    const body = await board();
    expect(body.missedStreak).toBeUndefined();
    expect(missedForScreen).not.toHaveBeenCalled();
  });

  it('on: the list beside the day, for the trainees this coach may see', async () => {
    on = true;
    const body = await board();
    expect(missedForScreen.mock.calls[0][1]).toEqual([MINE]);
    expect(body.missedStreak).toEqual({ threshold: 3, people: [PERSON], noData: [] });
  });

  it('a read that failed is said, and the day stands', async () => {
    on = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    missedForScreen.mockRejectedValue(new Error('timeout'));
    const body = await board();
    expect(body.missing).toContain('missed');
    expect(body.missedStreak).toBeUndefined();
    expect(body.trainees).toHaveLength(1);
  });
});

describe("the trainee's page", () => {
  it('off: 404, nothing read', async () => {
    expect((await one()).status).toBe(404);
    expect(missedForScreen).not.toHaveBeenCalled();
  });

  it('whoever may not see the trainee is refused before anything', async () => {
    on = true;
    access = new Response('{}', { status: 403 });
    expect((await one()).status).toBe(403);
    expect(missedForScreen).not.toHaveBeenCalled();
  });

  it('on: the one person', async () => {
    on = true;
    expect(await (await one()).json()).toMatchObject({ threshold: 3, person: PERSON, noData: null });
  });

  it('somebody outside the academy: nothing to say, and not read', async () => {
    on = true; isAcademy = false;
    expect(await (await one()).json()).toMatchObject({ person: null, noData: null });
    expect(missedForScreen).not.toHaveBeenCalled();
  });

  it('no id: 400; a failed read: 500, not "nobody"', async () => {
    on = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await one('')).status).toBe(400);
    missedForScreen.mockRejectedValue(new Error('timeout'));
    expect((await one()).status).toBe(500);
  });
});

describe('the setting', () => {
  it('off: a save cannot turn the message on', async () => {
    const body = await (await save({ settings: { coachCapacity: 9, missedStreak: { on: true, count: 2 } } })).json();
    expect(body.settings.coachCapacity).toBe(9);
    expect(body.settings.missedStreak).toEqual({ on: false, count: 3 });
  });

  it('on: saved, inside its range', async () => {
    on = true;
    const saved = async (count: number) => (await (await save({ settings: { missedStreak: { on: true, count } } })).json()).settings.missedStreak;
    expect(await saved(5)).toEqual({ on: true, count: 5 });
    expect(await saved(40)).toEqual({ on: true, count: 3 });
  });

  it('an app that does not know the field leaves it as it was', async () => {
    on = true;
    stored = { ...DEFAULT_ACADEMY_SETTINGS, missedStreak: { on: true, count: 4 } };
    expect((await (await save({ settings: { coachCapacity: 9 } })).json()).settings.missedStreak).toEqual({ on: true, count: 4 });
  });
});
