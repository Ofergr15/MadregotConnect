import { beforeEach, describe, expect, it, vi } from 'vitest';

// Follow-up to #481/#482: a pending (not-yet-approved) runner sends no notifications.
// Their like / comment / kudos / mention / RSVP / race split must not produce a push
// or an inbox row for anybody else. Pinned at the one actor gate in lib/push.ts —
// notifyAthlete (suppressedForActor), sendPushDetailed (payload.actorAthleteId) and
// persistNotifications (row.actorAthleteId) — through the real senders that use it.
// Staff alerts ABOUT a pending runner (notifyStaff) are deliberately untouched.
// No real sends: the database is a fake and web-push is mocked.

process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'test-public-key';
process.env.VAPID_PRIVATE_KEY = 'test-private-key';

const h = vi.hoisted(() => ({
  pushedTo: [] as string[],
  inbox: [] as Array<{ audience_id: string; kind: string; actor_athlete_id?: string | null }>,
  athletes: [] as Array<Record<string, unknown>>,
}));

vi.mock('web-push', () => ({
  setVapidDetails: vi.fn(),
  sendNotification: async (sub: { endpoint: string }) => {
    h.pushedTo.push(sub.endpoint.split('/').pop() as string);
    return { statusCode: 201 };
  },
}));

const PENDING = '00000000-0000-4000-8000-000000000001';
const APPROVED = '00000000-0000-4000-8000-000000000002';
const PENDING_COACH = '00000000-0000-4000-8000-000000000003';
const AUTHOR = '00000000-0000-4000-8000-000000000004';
const OTHER = '00000000-0000-4000-8000-000000000005';
const COACH = '00000000-0000-4000-8000-000000000006';

type Row = Record<string, unknown>;
function fakeDb(): unknown {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let op: 'select' | 'insert' | 'other' = 'select';
      const rows = (): Row[] => {
        if (table === 'athletes') return h.athletes;
        if (table === 'feed_items') return [{ id: 'f1', author_athlete_id: AUTHOR, payload: null, visibility: 'club', deleted_at: null }];
        if (table === 'push_subscriptions') {
          return [AUTHOR, OTHER, COACH, PENDING, APPROVED].map((id) => ({ id: `sub-${id}`, endpoint: `https://push.example/${id}`, p256dh: 'p', auth: 'a', athlete_id: id }));
        }
        if (table === 'athlete_follows') return [{ follower_id: AUTHOR, followee_id: APPROVED }];
        return [];
      };
      const result = () => ({ data: op === 'select' ? rows().filter((r) => filters.every((f) => f(r))) : null, error: null, count: 0 });
      // eslint-disable-next-line prefer-const
      let px: unknown;
      const chain: Record<string, unknown> = {
        select: () => px,
        eq: (col: string, v: unknown) => { filters.push((r) => !(col in r) || r[col] === v); return px; },
        in: (col: string, vs: unknown[]) => { filters.push((r) => !(col in r) || vs.includes(r[col])); return px; },
        insert: (rs: unknown) => {
          op = 'insert';
          if (table === 'scheduled_notifications') for (const r of (Array.isArray(rs) ? rs : [rs]) as typeof h.inbox) h.inbox.push(r);
          return px;
        },
        update: () => { op = 'other'; return px; },
        upsert: () => { op = 'other'; return px; },
        delete: () => { op = 'other'; return px; },
        maybeSingle: () => Promise.resolve({ data: result().data?.[0] ?? null, error: null }),
        single: () => Promise.resolve({ data: result().data?.[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej),
      };
      px = new Proxy(chain, { get: (t, p: string) => (p in t ? t[p] : () => px) });
      return px;
    },
  };
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb() }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [COACH] }));

const { notifyAthlete, notifyTeammatesOfActivity, sendPushDetailed, persistNotifications, resetPendingActorMemo } = await import('@/lib/push');
const { SUPER_USER_EMAIL } = await import('@/lib/constants');
const { notifyFeedInteraction, notifyMentions } = await import('@/lib/feed/notify');
const { notifyStaff } = await import('@/lib/notifications/staff');
const { sendMilestonePush } = await import('@/lib/race-live/server');
const { createServerClient } = await import('@/lib/supabase/server');

const inboxTo = () => h.inbox.map((r) => r.audience_id).sort();

beforeEach(() => {
  h.pushedTo = [];
  h.inbox = [];
  h.athletes = [
    // status 'active' + approved=false: the #482 case — still pending.
    { id: PENDING, name: 'Pending', approved: false, status: 'active', role: 'runner', extra_roles: null, is_super_user: false, email: 'p@x' },
    { id: APPROVED, name: 'Approved', approved: true, status: 'active', role: 'runner', extra_roles: null, is_super_user: false, email: 'a@x' },
    // Staff are never pending (#482 owner rule), whatever `approved` says.
    { id: PENDING_COACH, name: 'Coach', approved: false, status: 'active', role: 'coach', extra_roles: null, is_super_user: false, email: 'c@x' },
    { id: AUTHOR, name: 'Author', approved: true, status: 'active', role: 'runner', email: 'au@x' },
    { id: OTHER, name: 'Other', approved: true, status: 'active', role: 'runner', email: 'o@x' },
    { id: COACH, name: 'Coach One', approved: true, status: 'active', role: 'coach', email: 'co@x' },
  // Quiet hours off: the default (ON, 22:00–07:00 Israel) would drop every push when
  // the suite happens to run at night, and this file is about the actor gate, not the clock.
  ].map((a) => ({ ...a, notification_prefs: { quietHours: { enabled: false } } }));
  resetPendingActorMemo();
});

describe('like / comment / kudos (notifyFeedInteraction → notifyAthlete)', () => {
  for (const kind of ['like', 'comment'] as const) {
    it(`a pending actor's ${kind} sends no push and writes no inbox row`, async () => {
      await notifyFeedInteraction({ feedItemId: 'f1', authorAthleteId: AUTHOR, actorAthleteId: PENDING, actorName: 'P', kind, itemType: 'activity', commentBody: 'hi' });
      expect(h.pushedTo).toEqual([]);
      expect(h.inbox).toEqual([]);
    });

    it(`an approved actor's ${kind} is unchanged`, async () => {
      await notifyFeedInteraction({ feedItemId: 'f1', authorAthleteId: AUTHOR, actorAthleteId: APPROVED, actorName: 'A', kind, itemType: 'activity', commentBody: 'hi' });
      expect(h.pushedTo).toEqual([AUTHOR]);
      expect(inboxTo()).toEqual([AUTHOR]);
    });
  }
});

describe('somebody staff removed notifies nobody', () => {
  it.each([
    ['never approved', { approved: false }], ['was approved', { approved: true }], ['was a coach', { approved: true, role: 'coach' }],
  ])('%s: no push, no inbox row', async (_who, over) => {
    Object.assign(h.athletes.find((a) => a.id === APPROVED)!, { status: 'removed', ...over });
    await notifyFeedInteraction({ feedItemId: 'f1', authorAthleteId: AUTHOR, actorAthleteId: APPROVED, actorName: 'A', kind: 'like', itemType: 'activity', commentBody: '' });
    expect(h.pushedTo).toEqual([]);
    expect(h.inbox).toEqual([]);
  });

  const run = { activityId: 'r1', activityKey: 'k1', athleteId: APPROVED, distanceMeters: 5000 } as never;
  // The follower asked for every teammate's runs, so only the runner decides here.
  const followerWantsRuns = () => Object.assign(h.athletes.find((a) => a.id === AUTHOR)!, { notification_prefs: { quietHours: { enabled: false }, teammates: true } });
  it('a run of theirs that arrives late reaches no follower', async () => {
    followerWantsRuns();
    Object.assign(h.athletes.find((a) => a.id === APPROVED)!, { status: 'removed' });
    expect(await notifyTeammatesOfActivity(run)).toBe(0);
    expect(h.pushedTo).toEqual([]);
    expect(h.inbox).toEqual([]);
  });
  it("a member's run reaches them as before", async () => {
    followerWantsRuns();
    await notifyTeammatesOfActivity(run);
    expect(h.pushedTo).toEqual([AUTHOR]);
    expect(inboxTo()).toEqual([AUTHOR]);
  });

  it("the owner's own row is the one exception (lib/auth/closed-row)", async () => {
    Object.assign(h.athletes.find((a) => a.id === APPROVED)!, { status: 'removed', email: SUPER_USER_EMAIL });
    await notifyFeedInteraction({ feedItemId: 'f1', authorAthleteId: AUTHOR, actorAthleteId: APPROVED, actorName: 'A', kind: 'like', itemType: 'activity', commentBody: '' });
    expect(h.pushedTo).toEqual([AUTHOR]);
  });
});

describe('mention (notifyMentions → notifyAthlete)', () => {
  const body = `hey @[Author](${AUTHOR}) and @[Other](${OTHER})`;

  it('a pending actor tags nobody', async () => {
    await notifyMentions({ feedItemId: 'f1', body, actorAthleteId: PENDING, actorName: 'P', kind: 'comment' });
    expect(h.pushedTo).toEqual([]);
    expect(h.inbox).toEqual([]);
  });

  it('an approved actor reaches everyone tagged', async () => {
    await notifyMentions({ feedItemId: 'f1', body, actorAthleteId: APPROVED, actorName: 'A', kind: 'comment' });
    expect(h.pushedTo.sort()).toEqual([AUTHOR, OTHER].sort());
    expect(inboxTo()).toEqual([AUTHOR, OTHER].sort());
  });
});

describe('RSVP / follow / meetups — every notifyAthlete with an actor', () => {
  const send = (actorAthleteId: string | null, athleteId = AUTHOR) =>
    notifyAthlete({ athleteId, actorAthleteId, kind: 'meetup_rsvp', url: '/runs', title: 't', body: 'b' });

  it('pending actor → nothing', async () => {
    const r = await send(PENDING);
    // Said apart from `lost`: nothing failed, and there is no inbox row to wait in.
    expect(r).toEqual({ subscriptions: 0, delivered: 0, suppressed: true });
    expect(h.pushedTo).toEqual([]);
    expect(h.inbox).toEqual([]);
  });

  it('approved actor → push + inbox', async () => {
    await send(APPROVED);
    expect(h.pushedTo).toEqual([AUTHOR]);
    expect(inboxTo()).toEqual([AUTHOR]);
  });

  it('staff with approved=false are never pending', async () => {
    await send(PENDING_COACH);
    expect(h.pushedTo).toEqual([AUTHOR]);
    expect(inboxTo()).toEqual([AUTHOR]);
  });

  it('a pending runner still hears about themselves, and system pushes (no actor) are untouched', async () => {
    await send(PENDING, PENDING);
    await send(null, PENDING);
    expect(h.pushedTo).toEqual([PENDING, PENDING]);
    expect(inboxTo()).toEqual([PENDING, PENDING]);
  });

  it('fails open when the athlete row cannot be read', async () => {
    h.athletes = [];
    await send(PENDING);
    expect(h.pushedTo).toEqual([AUTHOR]);
  });
});

describe('the lower halves of the gate — group pushes that bypass notifyAthlete', () => {
  const subs = [AUTHOR, OTHER, PENDING].map((id) => ({ id: `sub-${id}`, endpoint: `https://push.example/${id}`, p256dh: 'p', auth: 'a', athlete_id: id }));

  it('sendPushDetailed with a pending actor reaches only the actor (feed post to the group)', async () => {
    await sendPushDetailed(subs, { title: 't', body: 'b', actorAthleteId: PENDING });
    expect(h.pushedTo).toEqual([PENDING]);
  });

  it('sendPushDetailed with an approved actor is unchanged', async () => {
    await sendPushDetailed(subs, { title: 't', body: 'b', actorAthleteId: APPROVED });
    expect(h.pushedTo.sort()).toEqual([AUTHOR, OTHER, PENDING].sort());
  });

  it('persistNotifications drops a pending actor\'s rows into other inboxes', async () => {
    await persistNotifications([
      { athleteId: AUTHOR, kind: 'race_live', actorAthleteId: PENDING, title: 't', body: 'b', url: '/' },
      { athleteId: OTHER, kind: 'race_live', actorAthleteId: APPROVED, title: 't', body: 'b', url: '/' },
      { athleteId: OTHER, kind: 'day_session', title: 't', body: 'b', url: '/' },
    ]);
    expect(h.inbox.map((r) => `${r.audience_id}:${r.kind}`).sort()).toEqual([`${OTHER}:day_session`, `${OTHER}:race_live`]);
  });

  it('race-live milestones of a pending runner tell no follower; an approved runner\'s do', async () => {
    const db = createServerClient() as never;
    await sendMilestonePush(db, { eventId: 'e1', athleteId: PENDING, milestone: 'half' as never, elapsedSec: 3600, predictedSec: null, to: [AUTHOR, OTHER] });
    expect(h.pushedTo).toEqual([]);
    expect(h.inbox).toEqual([]);
    await sendMilestonePush(db, { eventId: 'e1', athleteId: APPROVED, milestone: 'half' as never, elapsedSec: 3600, predictedSec: null, to: [AUTHOR, OTHER] });
    expect(h.pushedTo.sort()).toEqual([AUTHOR, OTHER].sort());
    expect(inboxTo()).toEqual([AUTHOR, OTHER].sort());
  });
});

describe('notifyStaff — staff still hear ABOUT a pending runner (signup, delete request)', () => {
  it('a pending actor\'s staff alert reaches staff (push + inbox)', async () => {
    await notifyStaff({ kind: 'signup_request', url: '/x', tag: 't', category: 'management', actorAthleteId: PENDING, copy: () => ({ title: 't', body: 'b' }) });
    expect(h.pushedTo).toEqual([COACH]);
    expect(inboxTo()).toEqual([COACH]);
  });
});
