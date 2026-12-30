import { beforeEach, describe, expect, it, vi } from 'vitest';

// A member's own sleep, resting HR, pain answers and chats are for nobody but them: while an admin views the app as
// them, the routes that answer "it is yours" answer as when there is nothing. Each case also runs as the member.

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

const s = vi.hoisted(() => ({ viewing: true, admin: false, member: true, tables: {} as Record<string, unknown[]>, stream: 0 }));

vi.mock('@/lib/maintenance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/maintenance')>()),
  readMaintenance: async () => ({ on: false, allow: [] }),
}));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({
    ok: true,
    user: {
      email: 'a@example.com', athleteEmail: null, athleteId: ME, name: 'A', role: s.admin ? 'admin' : 'runner', roles: [s.admin ? 'admin' : 'runner'],
      groupId: 'g1', athleteStatus: 'active', membership: 'active', isStaff: s.admin, isSuperUser: false, canApprove: false, isCoreRunner: false,
      ...(s.viewing ? { viewingAsBy: 'admin@example.com', viewingAsById: OTHER } : {}),
    },
  }),
  authError: (r: { status: number; error: string }) => new Response(JSON.stringify({ error: r.error }), { status: r.status }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const rows = () => s.tables[table] ?? [];
      const chain: unknown = new Proxy({}, {
        get: (_t, key) => {
          if (key === 'then') return (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok);
          if (key === 'maybeSingle' || key === 'single') return async () => ({ data: rows()[0] ?? null, error: null });
          return () => chain;
        },
      });
      return chain;
    },
  }),
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async () => false }));
vi.mock('@/lib/academy/pairing-server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/academy/pairing-server')>()), mayCoach: async () => true,
}));
vi.mock('@/lib/academy/data-feed-server', () => ({ loadAthleteFeeds: async () => ({ run: { kind: 'ok' }, night: { kind: 'ok' } }) }));
vi.mock('@/lib/academy/today-server', () => ({
  readTraineeRow: async () => null,
  loadTraineeToday: async () => ({ payload: !s.member ? { isMember: false } : { date: TODAY, body: { sleep: { value: 27000 }, rhr: { value: 47 }, missing: { sleep: null, rhr: null } } } }),
}));
vi.mock('@/lib/week-story/server', () => ({
  loadWeekSummary: vi.fn(), weekPictureLine: vi.fn(),
  loadWeekStory: async () => ({ window: { weekStart: TODAY, weekEnd: TODAY }, more: { now: { km: 30, sleep: 27000, rhr: 47 }, last: { km: 20, sleep: 26000, rhr: 48 } } }),
}));
vi.mock('@/lib/share/mask-server', () => ({ readShareHidden: async () => [] }));
vi.mock('@/lib/group-chat/access', () => ({
  chatAccess: async () => ({ denied: null, roster: { ids: [ME] }, left: new Set(), muted: new Set() }), denialBody: () => ({}),
}));
vi.mock('@/lib/group-chat/switch', () => ({ hasPackChat: async () => true }));
vi.mock('@/lib/group-chat/server', () => ({
  groupChannelId: (id: string) => `group-${id}`, groupChatMembers: async () => ({ ids: [ME] }), ownGroups: async () => ({ ids: [], complete: true }), ensureGroupChannel: vi.fn(),
}));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: null, hidden: new Set() }) }));
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({
    queryChannels: async () => [{
      id: 'group-g1', countUnread: () => 2,
      state: { read: {}, messages: [{ type: 'regular', text: 'secret words', created_at: '2026-12-20T10:00:00Z', user: { id: OTHER, name: 'B' } }] },
    }],
    search: async () => { s.stream += 1; return { results: [], next: null }; },
    getMessage: async () => { s.stream += 1; return { message: null }; },
  }),
}));

const req = (path: string) => new Request(`https://example.com${path}`, { headers: { authorization: 'Bearer x' } });
const json = async (r: Response | Promise<Response>) => (await r).json();

beforeEach(() => {
  s.viewing = true; s.admin = false; s.member = true; s.stream = 0;
  s.tables = {
    groups: [{ id: 'g1', name: 'Pack' }],
    athlete_wellness: [{ date: TODAY, sleep_seconds: 27000, resting_hr: 47 }],
    pain_reports: [{ id: 'p1', athlete_id: ME, area: 'knee', side: 'left', severity: 5, status: 'open', created_at: '2026-12-20T10:00:00Z' }],
    academy_trainee_reports: [{ workout_date: TODAY, activity_id: null, rpe: 6, effort: null, pain: true, pain_area: 'knee', pain_level: 4, note: 'my knee' }],
    workout_feedback: [{ id: 'f1', athlete_id: ME, pain: false, created_at: '2026-12-20T10:00:00Z', coach_reply: 'rest a little', coach_reply_at: null, coach_reply_by: null }],
    workout_feedback_messages: [{ id: 'm1', sender_athlete_id: OTHER, body: 'secret words', created_at: '2026-12-20T11:00:00Z' }],
  };
});

/** Runs the read as "view as", then as the member. */
async function both<T>(read: () => Promise<T>): Promise<{ viewed: T; own: T }> {
  const viewed = await read();
  s.viewing = false;
  return { viewed, own: await read() };
}

describe('sleep and resting HR', () => {
  it('/api/wellness has no nights', async () => {
    const { GET } = await import('@/app/api/wellness/route');
    const { viewed, own } = await both(() => json(GET(req('/api/wellness'))));
    expect(viewed).toEqual({ nights: [], maxHr: null });
    expect(own.nights).toHaveLength(1);
  });

  it('/api/week-story keeps the runs and leaves the nights out', async () => {
    const { GET } = await import('@/app/api/week-story/route');
    const { viewed, own } = await both(() => json(GET(req('/api/week-story'))));
    expect(viewed.story.more).toEqual({ now: { km: 30, sleep: null, rhr: null }, last: { km: 20, sleep: null, rhr: null } });
    expect(own.story.more.now).toEqual({ km: 30, sleep: 27000, rhr: 47 });
  });

  it('/api/academy/today has no body chips, for the trainee themself only', async () => {
    const { GET } = await import('@/app/api/academy/today/route');
    const { viewed, own } = await both(() => json(GET(req(`/api/academy/today?athleteId=${ME}`))));
    expect(viewed.body).toEqual({ sleep: null, rhr: null, missing: { sleep: null, rhr: null } });
    expect(own.body.rhr.value).toBe(47);
    // Viewing a coach who opens a trainee: the coach's own screen, as before.
    s.viewing = true; s.admin = true;
    expect((await json(GET(req(`/api/academy/today?athleteId=${OTHER}`)))).body.rhr.value).toBe(47);
  });

  it('/api/academy/today of somebody not in the academy stays as it is', async () => {
    const { GET } = await import('@/app/api/academy/today/route');
    s.member = false;
    expect(await json(GET(req(`/api/academy/today?athleteId=${ME}`)))).toEqual({ isMember: false });
  });

  it('/api/academy/body has no nights and no reason why', async () => {
    const { GET } = await import('@/app/api/academy/body/route');
    const { viewed, own } = await both(() => json(GET(req(`/api/academy/body?athleteId=${ME}`))));
    for (const k of ['rhr', 'sleep']) expect(viewed[k]).toMatchObject({ latest: null, series: [], verdict: null, missing: null });
    expect(own.rhr.latest).toEqual({ date: TODAY, value: 47 });
  });
});

describe('pain answers', () => {
  it('the own list is the one of somebody with no pain screen', async () => {
    const { GET } = await import('@/app/api/pain-reports/route');
    const { viewed, own } = await both(() => json(GET(req('/api/pain-reports'))));
    expect(viewed).toEqual({ enabled: false, items: [] });
    expect(own.items).toHaveLength(1);
  });

  it('one report is refused with a code', async () => {
    const { GET } = await import('@/app/api/pain-reports/[id]/route');
    const { viewed, own } = await both(() => GET(req('/api/pain-reports/p1'), { params: Promise.resolve({ id: 'p1' }) }));
    expect(viewed.status).toBe(403);
    expect(await viewed.json()).toEqual({ error: 'forbidden', code: 'forbidden' });
    expect(own.status).toBe(200);
  });

  it('nobody reads the viewed person\'s own pain, a viewed admin\'s neither; other people\'s stay as they are', async () => {
    const { callerMaySeePain, painEyes } = await import('@/lib/feedback/pain-server');
    const { createServerClient } = await import('@/lib/supabase/server');
    const db = createServerClient();
    const admin = { email: '', isSuperUser: false, canApprove: false, isStaff: true, athleteId: ME, role: 'admin', roles: ['admin'], isCoreRunner: false };
    const asAdmin = { ...admin, viewingAsBy: 'admin@example.com' };
    expect(await callerMaySeePain(db, asAdmin, ME)).toBeNull();
    expect(await callerMaySeePain(db, admin, ME)).toBe('owner');
    expect(await callerMaySeePain(db, asAdmin, OTHER)).toBe('staff');
    const eyes = await painEyes(db, asAdmin, [ME, OTHER]);
    expect([eyes(ME), eyes(OTHER)]).toEqual([false, true]);
    expect((await painEyes(db, admin, [ME]))(ME)).toBe(true);
  });

  it('/api/academy/self-report says nothing about pain, never "no pain"', async () => {
    const { GET } = await import('@/app/api/academy/self-report/route');
    const { viewed, own } = await both(() => json(GET(req(`/api/academy/self-report?from=${TODAY}&to=${TODAY}`))));
    expect(viewed.reports[0]).toMatchObject({ rpe: 6, pain: null, painArea: null, painLevel: null, note: '', painHidden: true });
    expect(own.reports[0]).toMatchObject({ pain: true, painArea: 'knee', painLevel: 4, note: 'my knee' });
  });
});

describe('chats', () => {
  it('the thread on a report is empty', async () => {
    const { GET } = await import('@/app/api/workout-feedback/[id]/messages/route');
    const { viewed, own } = await both(() => json(GET(req('/api/workout-feedback/f1/messages'), { params: Promise.resolve({ id: 'f1' }) })));
    expect(viewed).toEqual({ messages: [], coachReply: null, viewerSide: 'athlete' });
    expect(own.messages).toHaveLength(1);
    expect(own.coachReply.body).toBe('rest a little');
  });

  it('the answer to a report is theirs, on the form too', async () => {
    const { GET } = await import('@/app/api/workout-feedback/route');
    s.tables.workout_feedback = [{ id: 'f1', feel: 3, pain: true, pain_detail: 'knee', comment: 'my knee', coach_reply: 'rest', coach_reply_at: '2026-12-21T10:00:00Z', reply_seen_at: '2026-12-22T10:00:00Z', coach_reply_by: null, created_at: '2026-12-20T10:00:00Z' }];
    s.tables.athlete_activities = [{ id: 'a1', garmin_activity_id: 5 }];
    const { viewed, own } = await both(() => json(GET(req(`/api/workout-feedback?athleteId=${ME}&activityId=5`))));
    expect(viewed.existing).toMatchObject({ feel: 3, pain: null, pain_detail: null, comment: null, coach_reply: null, coach_reply_name: null, coach_reply_at: null, reply_seen_at: null, painHidden: true });
    expect(own.existing).toMatchObject({ pain: true, pain_detail: 'knee', comment: 'my knee', coach_reply: 'rest', coach_reply_at: '2026-12-21T10:00:00Z', reply_seen_at: '2026-12-22T10:00:00Z' });
  });

  it('the chat list keeps the chat and its count, without the words', async () => {
    const { GET } = await import('@/app/api/group-chat/route');
    const { viewed, own } = await both(() => json(GET(req('/api/group-chat'))));
    expect(viewed.chats[0]).toMatchObject({ groupId: 'g1', unread: 2, lastText: null, lastAuthorId: null, lastAuthorName: null });
    expect(own.chats[0]).toMatchObject({ lastText: 'secret words', lastAuthorName: 'B' });
  });

  it('search and photos never ask the chat', async () => {
    const { GET: search } = await import('@/app/api/group-chat/search/route');
    const { GET: photos } = await import('@/app/api/group-chat/photos/route');
    expect(await json(search(req('/api/group-chat/search?groupId=g1&q=secret')))).toEqual({ hits: [], next: null });
    expect((await json(photos(req('/api/group-chat/photos?groupId=g1&messageIds=m1')))).photos).toEqual({ m1: [] });
    expect(s.stream).toBe(0);
    s.viewing = false;
    await search(req('/api/group-chat/search?groupId=g1&q=secret'));
    expect(s.stream).toBe(1);
  });
});
