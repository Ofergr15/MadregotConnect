// R22 G7 — feedback 198 (RSVP card said 05:00, the update said 05:30) and 132 (a member in two
// rows, one made by a Strava sign-in). 182 (academy vs senior segment) is R20's, in ACADEMY-PACK.
// FIXTURE only: in-memory DB, stubbed token exchange and session; no real member or token.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const db = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'email', 'role', 'status', 'approved', 'created_at', 'strava_athlete_id', 'strava_auth',
      'garmin_auth', 'strava_enabled', 'data_source', 'avatar_url', 'coach_id'],
    signup_requests: ['athlete_id', 'full_name'],
    coaches: ['id', 'email', 'name'],
    login_handoffs: ['id', 'challenge', 'auth_email', 'expires_at'],
    onboarding_events: ['id', 'event', 'props', 'created_at', 'device', 'athlete_id', 'email'],
    app_settings: ['key', 'value', 'updated_at'],
    day_sessions: ['id', 'session_date', 'start_time', 'place', 'title', 'quick_text', 'steps', 'pack_paces', 'nutrition',
      'published_at', 'notify', 'notified_at', 'created_by', 'updated_by', 'updated_at', 'late_minutes', 'late_note', 'late_at'],
  },
  unique: { athletes: [['strava_athlete_id']] },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
// The sign-up as it was: a stranger from Strava gets a waiting row (with the one form on, they are sent to /register and nothing is written).
vi.mock('@/lib/join/signup-flow-server', () => ({ signupFlowSwitches: async () => ({ on: false, u21: false }) }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db.client }));
const sessions: string[] = [];
vi.mock('@/lib/auth/synthetic-session', () => ({
  createSyntheticSession: vi.fn(async (_a: unknown, email: string) => {
    sessions.push(email);
    return { session: { access_token: 'a', refresh_token: 'r', expires_in: 3600, token_type: 'bearer' }, user: { id: 'u' }, error: null };
  }),
}));
vi.mock('@/lib/auth/merge-athletes', () => ({ mergeAthleteRows: vi.fn(async () => ({ merged: true })) }));
vi.mock('@/lib/signup-queue', () => ({ queuePendingStravaSignup: vi.fn(async () => undefined) }));
vi.mock('@/lib/onboarding/events', () => ({ deviceFromUa: () => 'test', recordOnbEvent: vi.fn(async () => undefined) }));

describe('198: a "coach is late" notice moves the start every card shows', () => {
  const step = { type: 'interval', durationType: 'distance', durationValue: 5000, targetType: 'pace', targetPaceMinPerKm: 4.5, targetPaceMaxPerKm: 4.5 };
  beforeEach(() => { db.tables.day_sessions.length = 0; });

  it('the week answer (plans/week, via daySessionWorkouts) carries startsAt = start + late minutes', async () => {
    db.tables.day_sessions.push(
      { id: 'd1', session_date: '2026-12-22', start_time: '05:00:00', title: 'אימון קבוצתי', steps: [step], published_at: '2026-12-20T10:00:00Z', late_minutes: 30, late_at: '2026-12-21T18:00:00Z' },
      { id: 'd2', session_date: '2026-12-24', start_time: '18:30:00', title: 'אימון ערב', steps: [step], published_at: '2026-12-20T10:00:00Z', late_minutes: null },
    );
    const { daySessionWorkouts } = await import('@/lib/day-session/week-merge');
    const [late, onTime] = await daySessionWorkouts('2026-12-20');
    expect(late.daySession).toMatchObject({ startTime: '05:00', startsAt: '05:30' });
    expect(onTime.daySession).toMatchObject({ startTime: '18:30', startsAt: '18:30' });

    // What the late push itself says, so the card and the push can never disagree again.
    const { latePushCopy, shownStartTime } = await import('@/lib/day-session/model');
    expect(shownStartTime(late.daySession)).toBe('05:30');
    expect(latePushCopy({ minutes: 30, note: null }, { startTime: '05:00' }, 'he').body + latePushCopy({ minutes: 30, note: null }, { startTime: '05:00' }, 'he').title).toContain('05:00');
  });

  it('shownStartTime: an older answer without startsAt still adds the minutes; no notice = startTime; no mark = null', async () => {
    const { shownStartTime } = await import('@/lib/day-session/model');
    expect(shownStartTime({ date: '2026-12-22', startTime: '05:00', late: { minutes: 30, note: null, at: '' } })).toBe('05:30');
    expect(shownStartTime({ startTime: '23:50', late: { minutes: 20, note: null, at: '' } })).toBe('00:10');
    expect(shownStartTime({ startTime: '05:00', late: null })).toBe('05:00');
    expect(shownStartTime(undefined)).toBeNull();
  });

  it('no RSVP card reads the raw daySession.startTime any more', () => {
    for (const f of ['src/components/feed/NextSessionCard.tsx', 'src/components/home/TomorrowCard.tsx', 'src/components/home/TodayHome.tsx']) {
      const src = readFileSync(join(process.cwd(), f), 'utf8');
      expect(src, f).not.toMatch(/daySession\?\.startTime/);
      expect(src, f).toContain('shownStartTime(');
    }
  });
});

describe('132: a Strava sign-in by a member already on the roster writes no second row (obsolete since 2026-11-21)', () => {
  const env: Record<string, string | undefined> = {};
  let athlete = { id: 900, firstname: 'Dana', lastname: 'Levi' };
  const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', expires_at: 9999999999, athlete }), { status: 200 }));
  const base = { status: 'active', approved: true, created_at: '2026-01-01T00:00:00Z', strava_auth: null, garmin_auth: 'g', strava_enabled: false,
    data_source: 'garmin', avatar_url: null, coach_id: 'c', strava_athlete_id: null, role: 'runner' };
  beforeEach(() => {
    for (const k of ['ENCRYPTION_KEY', 'STRAVA_CLIENT_ID', 'STRAVA_CLIENT_SECRET', 'NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) env[k] = process.env[k];
    process.env.ENCRYPTION_KEY = 'ab'.repeat(32); // dummy test key
    process.env.STRAVA_CLIENT_ID = 'test-client'; process.env.STRAVA_CLIENT_SECRET = 'test-secret';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
    vi.stubGlobal('fetch', fetchSpy);
    sessions.length = 0;
    db.tables.athletes.length = 0; db.tables.signup_requests.length = 0;
    db.tables.athletes.push(
      { ...base, id: 'm1', name: 'Dana Levi', email: 'dana.levi@example.test' },
      { ...base, id: 'm2', name: 'אסף אלקסלסי', email: 'asaf@example.test' },
    );
  });
  afterEach(() => { for (const [k, v] of Object.entries(env)) process.env[k] = v; vi.unstubAllGlobals(); });

  async function login(as: { id: number; firstname: string; lastname: string }) {
    athlete = as;
    const { GET } = await import('@/app/api/strava/callback/route');
    const u = new URL('https://www.madregot.app/api/strava/callback');
    u.searchParams.set('code', 'c'); u.searchParams.set('state', 'login');
    const r = await GET(new Request(u));
    const l = new URL(r.headers.get('location')!);
    return l.pathname + l.search;
  }

  it.each([
    ['same name, other case and spacing', { id: 910, firstname: 'dana ', lastname: ' LEVI' }],
    ['Hebrew roster name, Latin Strava name', { id: 911, firstname: 'Asaf', lastname: 'Elkeslassy' }],
  ])('%s: sent to the email check, no new row, no session', async (_label, who) => {
    expect(await login(who)).toBe('/?strava=error&reason=verify_email');
    expect(db.tables.athletes).toHaveLength(2);
    expect(sessions).toHaveLength(0);
  });

  it('somebody the roster does not know still gets ONE pending row, and a second login reuses it', async () => {
    await login({ id: 920, firstname: 'Brand', lastname: 'New' });
    await login({ id: 920, firstname: 'Brand', lastname: 'New' });
    expect(db.tables.athletes.filter((a) => a.strava_athlete_id === 920)).toHaveLength(1);
    expect(db.tables.athletes).toHaveLength(3);
  });
});
