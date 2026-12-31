// Around the private run itself: the member's choice is recorded, and the cards made from a run (record, club record, badge, group run) skip it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

type Row = Record<string, any>;
const h = vi.hoisted(() => ({ db: null as any, user: {} as any }));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: h.user }), requireAthlete: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireMember: async () => null, resolveVerifiedCaller: async () => ({ denied: null, caller: h.user }) }));
vi.mock('@/lib/photos/drive-browse', () => ({ THUMB: 1, signedImageUrl: () => '', listPhotoFolders: async () => [] }));
vi.mock('@/lib/photos/mirror', () => ({ mirroredUrls: async () => null }));
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({ ...(await orig<object>()), pendingAthleteIds: async () => new Set() }));
vi.mock('@/lib/search/runs', () => ({ EMPTY_RUNS: { today: [], runs: [] }, searchRuns: async () => ({ today: [], runs: [] }) }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), hiddenFromCaller: async () => false, testAccountIds: async () => new Set() }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: null, hidden: new Set() }), isTestCaller: async () => false }));
vi.mock('@/lib/feed/context', () => ({ loadFeedContext: async () => ({}) }));
vi.mock('@/lib/feed/project', async (orig) => ({ ...(await orig<object>()), FEED_SELECT: '*', projectFeedItem: (r: Row) => ({ id: r.id, body: r.body }) }));
vi.mock('@/lib/activities/strength-feed', () => ({ strengthForFeed: async (_d: unknown, items: unknown[]) => items }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true }));
vi.mock('@/lib/records/server', () => ({ readRoster: async () => [{ id: 'me' }, { id: 'mate' }] }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => undefined }));
vi.mock('@/lib/runs/meetups-server', () => ({
  rosterFull: async () => ({ groupOf: new Map(), people: new Map([['me', { name: 'א' }], ['mate', { name: 'ב' }], ['third', { name: 'ג' }]]) }),
  factsFor: () => ({}), visibleTo: () => true, areaOf: () => ({ label: 'x' }),
}));

const FEED = ['id', 'created_at', 'type', 'author_athlete_id', 'activity_id', 'body', 'media', 'payload', 'occurred_at', 'visibility', 'deleted_at'];
function makeDb(migrated = true) {
  return createMemoryDb({ schema: {
    feed_items: [...FEED, ...(migrated ? ['visibility_source'] : [])],
    athletes: ['id', 'created_at', 'approved', 'is_test_account', 'leaderboard_opt_out', 'default_hidden_fields'],
    athlete_badges: ['id', 'created_at', 'athlete_id', 'badge_id', 'context'],
    athlete_activities: ['id', 'athlete_id', 'distance', 'duration'],
    run_meetups: ['id', 'date', 'start_time', 'host_athlete_id', 'plan_id'],
    run_meetup_activities: ['meetup_id', 'activity_id', 'athlete_id', 'created_at'],
    run_meetup_requests: ['meetup_id', 'athlete_id', 'status'],
    run_meetup_invites: ['meetup_id', 'athlete_id'],
  } });
}
const card = (id: string, author: string, visibility = 'club', extra: Row = {}) => h.db.tables.feed_items.push({
  id: `c-${id}`, type: 'activity', author_athlete_id: author, activity_id: id, visibility, visibility_source: visibility === 'private' ? 'strava' : null, deleted_at: null, payload: null, ...extra,
});

beforeEach(() => {
  h.db = makeDb();
  h.user = { athleteId: 'me', isStaff: false, isSuperUser: false };
});

describe('PATCH / GET /api/feed/items/[id]', () => {
  const route = () => import('@/app/api/feed/items/[id]/route');
  const patch = async (body: Row) => (await route()).PATCH(
    new Request('http://x', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: 'c-r' }) });

  it('a choice made here is the member\'s; a caption is not a choice', async () => {
    card('r', 'me', 'private');
    expect((await patch({ body: 'hi' })).status).toBe(200);
    expect(h.db.tables.feed_items[0]).toMatchObject({ visibility: 'private', visibility_source: 'strava' });
    expect((await patch({ visibility: 'club', visibilityChosen: true })).status).toBe(200);
    expect(h.db.tables.feed_items[0]).toMatchObject({ visibility: 'club', visibility_source: 'member' });
  });

  // What a website tab from before the deploy sends on every save.
  const oldTab = { body: 'כיתוב', visibility: 'club', media: [], hiddenFields: ['pace', 'calories'], tag: null };
  it.each(['strava', 'member'])('an old tab does not open a private run (made private by: %s), and the rest is saved', async (source) => {
    card('r', 'me', 'private', { visibility_source: source });
    const res = await patch(oldTab);
    expect(res.status).toBe(200);
    expect((await res.json()).item.visibility).toBe('private');
    expect(h.db.tables.feed_items[0]).toMatchObject({ visibility: 'private', visibility_source: source, body: 'כיתוב', payload: { hiddenFields: ['calories'] } }); // the old tab's 'pace' is dropped on write (31.12.2026)
    expect((await patch({ visibility: 'club' })).status).toBe(200);
    expect(h.db.tables.feed_items[0].visibility).toBe('private');
  });

  it('Strava hides the run while an old tab is saving: it stays hidden, and the rest is saved', async () => {
    card('r', 'me', 'group');
    const from = h.db.client.from;
    let reads = 0;
    h.db.client.from = (t: string) => {
      const b = from(t);
      const read = b.maybeSingle.bind(b);
      // Right after the route has read the card as open.
      b.maybeSingle = () => ({ then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => read().then((r: unknown) => {
        if (reads++ === 0) h.db.tables.feed_items[0].visibility = 'private';
        return r;
      }).then(ok, no) });
      return b;
    };
    expect((await patch(oldTab)).status).toBe(200);
    expect(reads).toBe(1);
    expect(h.db.tables.feed_items[0]).toMatchObject({ visibility: 'private', body: 'כיתוב' });
  });

  it('an unchosen change between two open audiences still works', async () => {
    card('r', 'me', 'group');
    await patch(oldTab);
    expect(h.db.tables.feed_items[0]).toMatchObject({ visibility: 'club', visibility_source: null });
  });

  it('an old tab on an open run is not remembered as a choice', async () => {
    card('r', 'me');
    await patch(oldTab);
    expect(h.db.tables.feed_items[0]).toMatchObject({ visibility: 'club', visibility_source: null, body: 'כיתוב' });
  });

  it('works before migration 463', async () => {
    h.db = makeDb(false);
    card('r', 'me');
    delete h.db.tables.feed_items[0].visibility_source;
    expect((await patch({ visibility: 'private' })).status).toBe(200);
    expect(h.db.tables.feed_items[0].visibility).toBe('private');
  });

  it('tells the author who sees the post, and nobody else', async () => {
    card('r', 'me');
    const get = async () => (await (await (await route()).GET(new Request('http://x'), { params: Promise.resolve({ id: 'c-r' }) })).json()).item;
    expect((await get()).visibility).toBe('club');
    h.user = { athleteId: 'mate', isStaff: true };
    expect(await get()).not.toHaveProperty('visibility');
  });
});

describe('cards made from a private run', () => {
  it('no "new personal record" card, whichever twin is private', async () => {
    const { personalRecordCardAllowed } = await import('@/lib/prs/record-card-gate');
    h.db.tables.athletes.push({ id: 'me', approved: true });
    card('a', 'me'); card('b', 'me', 'private');
    expect(await personalRecordCardAllowed(h.db.client, 'me', ['a'])).toBe(true);
    expect(await personalRecordCardAllowed(h.db.client, 'me', ['a', 'b'])).toBe(false);
  });

  it('no club record card', async () => {
    const { postClubRecordCards } = await import('@/lib/records/club-record-card-server');
    const snap = (seconds: number, activityId: string) => [{ key: '5k', entries: [{ athleteId: 'me', name: 'א', seconds, activityId, date: '2026-12-20' }] }];
    card('open', 'me'); card('hid', 'me', 'private');
    expect(await postClubRecordCards(h.db.client, snap(1200, 'old'), snap(1100, 'hid'))).toBe(0);
    expect(await postClubRecordCards(h.db.client, snap(1200, 'old'), snap(1100, 'open'))).toBe(1);
  });

  it('a badge behind a private run: the card is the runner\'s alone', async () => {
    const { awardBadge } = await import('@/lib/badges/award-engine');
    const badge = { id: 'b1', code: 'k', name_he: 'x', name_en: 'x', icon: 'i', icon_url: null, rule_type: 'cumulative_distance', rule_params: {} } as never;
    await awardBadge(h.db.client, 'me', badge, {}, { privateCard: true });
    expect(h.db.tables.feed_items[0].visibility).toBe('private');
  });

  it('a group run leaves the private runner out, for everyone but them and staff', async () => {
    const { GET } = await import('@/app/api/runs/meetups/group-runs/route');
    const today = new Date().toISOString().slice(0, 10);
    h.db.tables.run_meetups.push({ id: 'm', date: today, start_time: '06:00', host_athlete_id: 'mate', plan_id: null });
    for (const [a, who] of [['r1', 'me'], ['r2', 'mate'], ['r3', 'third']]) {
      h.db.tables.run_meetup_activities.push({ meetup_id: 'm', activity_id: a, athlete_id: who, created_at: `${today}T08:00:00` });
      h.db.tables.athlete_activities.push({ id: a, athlete_id: who, distance: 10000, duration: 3000 });
      card(a, who, a === 'r1' ? 'private' : 'club');
    }
    const runners = async () => (await (await GET(new Request('http://x/api?days=7'))).json()).groupRuns[0].runners.map((r: Row) => r.activityId).sort();
    expect(await runners()).toEqual(['r1', 'r2', 'r3']);
    h.user = { athleteId: 'mate', isStaff: false };
    expect(await runners()).toEqual(['r2', 'r3']);
    h.user = { athleteId: 'coach', isStaff: true };
    expect(await runners()).toEqual(['r1', 'r2', 'r3']);
  });
});

describe('names and links that point at a run', () => {
  const now = new Date();
  const day = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(now.getTime() - n * 86_400_000));
  const failing = () => {
    const from = h.db.client.from;
    h.db.client.from = (t: string) => {
      const b = from(t);
      if (t === 'feed_items') b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok);
      return b;
    };
  };
  beforeEach(() => {
    h.db = createMemoryDb({ schema: {
      feed_items: [...FEED, 'visibility_source'],
      athletes: ['id', 'name', 'avatar_url', 'group_id', 'coach_id', 'status', 'approved'],
      groups: ['id', 'name'],
      athlete_activities: ['id', 'athlete_id', 'distance', 'duration', 'activity_type', 'start_time'],
      events: ['id', 'name', 'kind', 'date', 'location'], club_perks: ['id', 'sponsor_name', 'title_he', 'title_en', 'image_url', 'active', 'tier'],
    } });
    for (const id of ['me', 'mate']) h.db.tables.athletes.push({ id, name: id === 'me' ? 'Dana Self' : 'Noam Mate', group_id: 'g', coach_id: COACH_ID, status: 'active', approved: true });
    // memory-db has no ilike inside or(): events and perks are empty here anyway.
    const from = h.db.client.from;
    h.db.client.from = (t: string) => { const b = from(t); if (t === 'events' || t === 'club_perks') b.or = () => b; return b; };
    const run = (id: string, who: string, km: number, ago: number, vis: string) => {
      h.db.tables.athlete_activities.push({ id, athlete_id: who, distance: km * 1000, duration: km * 300, activity_type: 'running', start_time: `${day(ago)}T06:00:00` });
      card(id, who, vis);
    };
    run('mate-hidden', 'mate', 12, 0, 'private');
    run('mate-open', 'mate', 5, 0, 'club');
    run('mine-hidden', 'me', 8, 0, 'private');
  });

  it('club/today: other members get the open run only; the runner and staff get all', async () => {
    const { GET } = await import('@/app/api/club/today/route');
    const get = async () => (await GET(new Request('http://x'))).json();
    const seen = await get();
    expect(seen.top.map((t: Row) => [t.id, t.km, t.activityId])).toEqual([['me', 8, 'mine-hidden'], ['mate', 5, 'mate-open']]);
    expect(seen.km).toBe(13);
    // The pack's week total is as before (owner decision).
    expect(seen.pack.totalKm + seen.pack.lastWeekKm).toBe(25);
    h.user = { athleteId: 'coach', isStaff: true, isSuperUser: false };
    expect((await get()).top.map((t: Row) => [t.id, t.km])).toEqual([['mate', 17], ['me', 8]]);
    h.user = { athleteId: 'me', isStaff: false, isSuperUser: false };
    failing();
    expect((await get()).top.map((t: Row) => t.id)).toEqual(['me']);
  });

  it('search: the last run is the last one this caller may open', async () => {
    const { GET } = await import('@/app/api/search/route');
    const last = async () => (await (await GET(new Request('http://x/api/search?q=Noam'))).json()).members[0].lastRunId;
    h.db.tables.athlete_activities.find((a: Row) => a.id === 'mate-open').start_time = `${day(1)}T06:00:00`;
    expect(await last()).toBe('mate-open');
    h.user = { athleteId: 'mate', isStaff: false, isSuperUser: false };
    expect(await last()).toBe('mate-hidden');
    h.user = { athleteId: 'me', isStaff: false, isSuperUser: false };
    failing();
    expect(await last()).toBeNull();
  });
});
