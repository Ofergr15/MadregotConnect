import { readFileSync } from 'fs';
import { join } from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { FEATURES } from '@/lib/features/flags';
import type { JourneyPerson } from '@/lib/onboarding/journey';
import {
  NOBODY_REMINDED, inProgressBoard, israelDayStartIso, reminderFor, stepOf,
} from '@/lib/onboarding/in-progress';

/**
 * Owner 13.12 F2 — מצטרפים: everyone counted at the top can be opened and reminded
 * (GET /api/admin/joiners/in-progress + POST /api/admin/joiners/remind, flag joiners_in_progress).
 *
 *  - the count is the sum of the lists (the native hero counted 8 and listed 4);
 *  - approvers / super user only; flag off → 404 on both routes and the funnel page as before;
 *  - the stage picks the reminder that stage already has, never the body;
 *  - one reminder per person per Israel day, whichever door sent the first one;
 *  - youth and adults never share a list (U21 closed world); a failed youth read fails closed.
 */

const NOW = new Date('2026-12-13T10:00:00Z');

const person = (key: string, at: string | null, o: Partial<JourneyPerson> = {}): JourneyPerson => ({
  key, lane: 'club', name: `שם ${key}`, athleteId: key.startsWith('req:') ? null : key, requestId: `r-${key}`,
  source: null, startedAt: '2026-12-01T00:00:00Z', at, owner: at ? 'member' : null,
  waitingSince: '2026-12-10T00:00:00Z', waitingHours: 10, stuck: false, reached: {}, sent: [], ...o,
});

// The native JoinersInProgressTests sample: 2 to approve, 2 stuck at the watch, 4 mid-step, 1 done, 1 unknown.
const SAMPLE: JourneyPerson[] = [
  person('a', 'approved', { waitingHours: 72 }), person('req:b', 'requested', { waitingHours: 30 }),
  person('c', 'watch', { waitingHours: 192, stuck: true }), person('d', 'watch', { waitingHours: 96, stuck: true }),
  person('e', 'logged_in', { waitingHours: 10 }), person('f', 'active', { waitingHours: 20 }),
  person('g', 'active', { waitingHours: 50 }), person('h', 'link', { waitingHours: 5 }),
  person('done1', null), person('weird', 'teleport'),
];

describe('the board (pure)', () => {
  it('stage → step is the native JoinStep mapping; done / unknown are on no step', () => {
    expect(['requested', 'approved', 'link', 'installed', 'logged_in', 'push', 'watch', 'active', null, 'teleport'].map(stepOf))
      .toEqual(['approve', 'approve', 'app', 'app', 'app', 'app', 'watch', 'firstRun', null, null]);
  });

  it('the count at the top is the sum of the lists under it, nobody twice', () => {
    const b = inProgressBoard(SAMPLE, new Set());
    expect(b.total).toBe(8);
    expect(b.lists).toHaveLength(1);
    const people = b.lists[0].steps.flatMap((s) => s.people);
    expect(people).toHaveLength(8);
    expect(new Set(people.map((p) => p.key)).size).toBe(8);
    expect(b.lists[0].steps.map((s) => [s.step, s.count, s.stuck])).toEqual([['approve', 2, 0], ['app', 2, 0], ['watch', 2, 2], ['firstRun', 2, 0]]);
    expect(b.lists[0].steps[3].people.map((p) => p.key)).toEqual(['g', 'f']); // longest at the step first
  });

  it('academy-lane people are not on the club board', () => {
    expect(inProgressBoard([person('x', 'watch', { lane: 'academy' })], new Set()).total).toBe(0);
  });

  it('each stage carries the reminder it already has; approval is the staff\'s step', () => {
    expect(reminderFor(person('a', 'approved'))).toBeNull();
    expect(reminderFor(person('h', 'link'))).toBe('join_link');
    expect(reminderFor(person('h', 'link', { strava: true }))).toBe('entry_nudge');
    expect(reminderFor(person('e', 'logged_in'))).toBe('entry_nudge');
    expect(reminderFor(person('req:z', 'watch', { requestId: null }))).toBeNull();
  });

  it('youth and adults are separate lists; the youth list only when there is somebody', () => {
    const b = inProgressBoard(SAMPLE, new Set(['c', 'e']));
    expect(b.lists.map((l) => [l.world, l.total])).toEqual([['adult', 6], ['youth', 2]]);
    const youthKeys = b.lists[1].steps.flatMap((s) => s.people.map((p) => p.key));
    expect(youthKeys.sort()).toEqual(['c', 'e']);
    expect(b.lists[0].steps.flatMap((s) => s.people.map((p) => p.key))).not.toContain('c');
    expect(b.total).toBe(8);
  });

  it('remindedToday reads the athlete or the request', () => {
    const b = inProgressBoard(SAMPLE, new Set(), { athletes: new Set(['e']), requests: new Set(['r-h']) });
    const all = b.lists[0].steps.flatMap((s) => s.people);
    expect(all.filter((p) => p.remindedToday).map((p) => p.key).sort()).toEqual(['e', 'h']);
    expect(inProgressBoard(SAMPLE, new Set(), NOBODY_REMINDED).lists[0].steps.flatMap((s) => s.people).some((p) => p.remindedToday)).toBe(false);
  });

  it('the day starts at 00:00 Israel, not UTC', () => {
    expect(israelDayStartIso(NOW)).toBe('2026-12-12T22:00:00.000Z');
    expect(israelDayStartIso(new Date('2026-12-12T23:30:00Z'))).toBe('2026-12-12T22:00:00.000Z');
  });
});

// ── routes ───────────────────────────────────────────────────────────────────────────────

type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; canApprove: boolean; role: string; viewingAsBy?: string };
const caller: { current: Caller | null } = { current: null };
const APPROVER: Caller = { athleteId: 'staff-1', isStaff: true, isSuperUser: false, canApprove: true, role: 'coach' };
const COACH: Caller = { ...APPROVER, canApprove: false };
const RUNNER: Caller = { athleteId: 'run-1', isStaff: false, isSuperUser: false, canApprove: false, role: 'runner' };

vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async () => {
    const c = caller.current;
    if (!c) return { denied: Response.json({ error: 'unauthorized' }, { status: 401 }), caller: {} };
    if (!c.isStaff && !c.isSuperUser) return { denied: Response.json({ code: 'staff_required' }, { status: 403 }), caller: c };
    return { denied: null, caller: { email: 'x', ...c } };
  },
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flagOn = { current: true };
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn.current, enablementRows: async () => [] }));
const club = { current: [] as JourneyPerson[] };
vi.mock('@/lib/onboarding/journey-load', () => ({
  loadOnboardingJourney: async () => ({ journey: { club: { stages: [], people: club.current }, academy: { stages: [], people: [] } } }),
}));
const youth = { current: { ids: new Set<string>(), failed: false } };
vi.mock('@/lib/youth/world', () => ({ youthAthleteIds: async () => youth.current }));
const nudged: string[] = [];
vi.mock('@/lib/admin/entry-nudge', () => ({
  nudgeOne: async (_db: unknown, _c: unknown, id: string) => {
    nudged.push(id);
    db.tables.scheduled_notifications.push({ audience_type: 'athlete', audience_id: id, kind: 'entry_nudge', created_at: new Date().toISOString() });
    return { found: true, reachable: true, emailed: false, gaps: [] };
  },
}));
const resent: string[] = [];
vi.mock('@/lib/admin/join-link-resend', () => ({
  resendJoinLink: async (_db: unknown, id: string) => {
    resent.push(id);
    db.tables.email_log.push({ template: 'registration_approved', signup_request_id: id, athlete_id: null, created_at: new Date().toISOString() });
    return { found: true, approved: true, emailed: true, joinUrl: 'https://x/join/t' };
  },
}));

const { GET } = await import('@/app/api/admin/joiners/in-progress/route');
const { POST } = await import('@/app/api/admin/joiners/remind/route');

const list = async () => { const r = await GET(new Request('http://x/api/admin/joiners/in-progress')); return { status: r.status, body: await r.json() }; };
const remind = async (key: unknown) => {
  const r = await POST(new Request('http://x/api/admin/joiners/remind', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) }));
  return { status: r.status, body: await r.json() };
};

beforeEach(() => {
  db = createMemoryDb({ schema: {
    scheduled_notifications: ['audience_type', 'audience_id', 'kind', 'sent_count', 'created_at'],
    email_log: ['template', 'signup_request_id', 'athlete_id', 'status', 'error_code', 'created_at'],
  } });
  caller.current = APPROVER; flagOn.current = true; club.current = SAMPLE;
  youth.current = { ids: new Set(), failed: false };
  nudged.length = 0; resent.length = 0;
});

describe('gates', () => {
  it('no session 401, a runner 403, a coach who may not approve 403 — on both routes', async () => {
    for (const [c, status] of [[null, 401], [RUNNER, 403], [COACH, 403]] as const) {
      caller.current = c;
      expect((await list()).status).toBe(status);
      expect((await remind('e')).status).toBe(status);
    }
    caller.current = COACH;
    expect((await list()).body.code).toBe('approver_required');
    expect(nudged).toEqual([]);
  });

  it('a super user who is not an approver may', async () => {
    caller.current = { ...RUNNER, isSuperUser: true };
    expect((await list()).status).toBe(200);
  });

  it('remind is refused while viewing-as', async () => {
    caller.current = { ...APPROVER, viewingAsBy: 'admin' };
    expect((await remind('e')).body.code).toBe('view_as');
    expect(nudged).toEqual([]);
  });
});

describe('flag off: unchanged', () => {
  it('both routes 404 feature_off, nothing is read or sent', async () => {
    flagOn.current = false;
    expect(await list()).toEqual({ status: 404, body: expect.objectContaining({ code: 'feature_off' }) });
    expect((await remind('e')).body.code).toBe('feature_off');
    expect(nudged).toEqual([]);
    expect(resent).toEqual([]);
  });

  it('the catalog row is default off', () => {
    expect(FEATURES.joiners_in_progress.defaultEnabled).toBe(false);
  });

  it('the page asks for the list only with the flag on, and the funnel route never reads it', () => {
    const src = (p: string) => readFileSync(join(process.cwd(), 'src', p), 'utf8');
    expect(src('components/admin/JoinersInProgress.tsx')).toMatch(/useApi<[^>]+>\(on \? IN_PROGRESS_URL : null\)/);
    expect(src('components/admin/OnboardingFunnel.tsx')).toMatch(/useInProgressBoard\(ipOn\)/);
    expect(src('components/admin/OnboardingFunnel.tsx')).toMatch(/\{ip\.data && \(/);
    expect(src('app/api/admin/onboarding-funnel/route.ts')).not.toMatch(/joiners_in_progress/);
  });
});

describe('GET /api/admin/joiners/in-progress', () => {
  it('the people behind every count, with their stage', async () => {
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body.total).toBe(8);
    const people = body.lists[0].steps.flatMap((s: { people: unknown[] }) => s.people);
    expect(people).toHaveLength(8);
    expect(people.find((p: { key: string }) => p.key === 'e')).toMatchObject({ stage: 'logged_in', step: 'app', reminder: 'entry_nudge', remindedToday: false });
  });

  it('youth on their own list; a failed youth read is 503, never a mixed list', async () => {
    youth.current = { ids: new Set(['g']), failed: false };
    const { body } = await list();
    expect(body.lists.map((l: { world: string }) => l.world)).toEqual(['adult', 'youth']);
    youth.current = { ids: new Set(), failed: true };
    expect(await list()).toEqual({ status: 503, body: expect.objectContaining({ code: 'youth_unknown' }) });
    expect((await remind('e')).status).toBe(503);
    expect(nudged).toEqual([]);
  });
});

describe('POST /api/admin/joiners/remind', () => {
  it('sends the stage\'s reminder: the entry nudge, or the join link again', async () => {
    expect(await remind('e')).toEqual({ status: 200, body: expect.objectContaining({ ok: true, reminder: 'entry_nudge', world: 'adult' }) });
    expect(nudged).toEqual(['e']);
    expect((await remind('h')).body.reminder).toBe('join_link');
    expect(resent).toEqual(['r-h']);
  });

  it('once per person per Israel day — the second is 429 and sends nothing', async () => {
    expect((await remind('e')).status).toBe(200);
    expect(await remind('e')).toEqual({ status: 429, body: expect.objectContaining({ code: 'rate_limited' }) });
    expect(nudged).toEqual(['e']);
    // Another person is not limited by it.
    expect((await remind('f')).status).toBe(200);
    // The list says so too.
    const people = (await list()).body.lists[0].steps.flatMap((s: { people: Array<{ key: string; remindedToday: boolean }> }) => s.people);
    expect(people.filter((p: { remindedToday: boolean }) => p.remindedToday).map((p: { key: string }) => p.key).sort()).toEqual(['e', 'f']);
  });

  it('a reminder the entry queue already sent today counts; yesterday\'s does not', async () => {
    db.tables.scheduled_notifications.push({ audience_type: 'athlete', audience_id: 'e', kind: 'entry_nudge', created_at: '2026-12-01T09:00:00Z' });
    expect((await remind('e')).status).toBe(200);
    db.tables.scheduled_notifications.push({ audience_type: 'athlete', audience_id: 'f', kind: 'entry_nudge', created_at: new Date().toISOString() });
    expect((await remind('f')).status).toBe(429);
  });

  it('the body names a person, never a stage: unknown 404, done 404, approval 409, no key 400', async () => {
    expect((await remind('nobody')).body.code).toBe('not_in_progress');
    expect((await remind('done1')).body.code).toBe('not_in_progress');
    expect(await remind('a')).toEqual({ status: 409, body: expect.objectContaining({ code: 'nothing_to_send' }) });
    expect((await remind('')).status).toBe(400);
    expect((await remind(42)).status).toBe(400);
    expect(nudged).toEqual([]);
  });

  it('a reminder is one person, and a youth person is reported as youth', async () => {
    youth.current = { ids: new Set(['g']), failed: false };
    expect((await remind('g')).body.world).toBe('youth');
    expect(nudged).toEqual(['g']);
  });

});
