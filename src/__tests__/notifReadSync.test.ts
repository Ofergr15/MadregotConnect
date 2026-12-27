import { readFileSync } from 'fs';
import { join } from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { FEATURES } from '@/lib/features/flags';
import {
  NEVER_MARKED, applyReadState, inboxOf, markTime, readStateFor, readStateIfOn, stateFromRows, unreadCounts,
} from '@/lib/notifications/read-sync';

/**
 * Owner 13.12 F3 — "mark all as read" syncs across devices (flag notif_read_sync, migration 417).
 *
 *  - two sessions of the same member: what one marks, the other reads (state, unread counts, inbox rows);
 *  - per inbox (`you` / `club`), forward only, `upTo` not now when given;
 *  - the per-item flags keep working: a mark only turns unread → read;
 *  - own state only (the session's athlete), view-as can't write, flag off = 404 and the inbox untouched;
 *  - before 417: GET reads "never marked", POST 503.
 */

const ME = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000b2';

type Item = { id: string; kind: string; toAll?: boolean; sentAt: string; unread: boolean };
const row = (id: string, kind: string, sentAt: string, unread = true, toAll = false): Item => ({ id, kind, sentAt, unread, toAll });

describe('read state (pure)', () => {
  it('inboxOf is the page\'s tab rule', () => {
    expect(inboxOf({ kind: 'coach_reply' })).toBe('you');
    expect(inboxOf({ kind: 'kudos_activity' })).toBe('club');
    expect(inboxOf({ kind: 'club_post' })).toBe('club');
    expect(inboxOf({ kind: 'custom', toAll: true })).toBe('club');
  });

  it('a mark turns covered unread rows read, per inbox, and never makes a read row unread', () => {
    const items = [row('1', 'coach_reply', '2026-12-13T08:00:00Z'), row('2', 'coach_reply', '2026-12-13T10:00:00Z'),
      row('3', 'kudos_activity', '2026-12-13T08:00:00Z'), row('4', 'coach_reply', '2026-12-13T07:00:00Z', false)];
    const out = applyReadState(items, { you: { lastSeenAt: '2026-12-13T09:00:00Z', lastSeenId: '1' }, club: { lastSeenAt: null, lastSeenId: null } });
    expect(out.map((x) => [x.id, x.unread])).toEqual([['1', false], ['2', true], ['3', true], ['4', false]]);
    expect(unreadCounts(out)).toEqual({ you: 1, club: 1, total: 2 });
    expect(applyReadState(items, NEVER_MARKED)).toEqual(items);
  });

  it('markTime: upTo when valid and not in the future, else now', () => {
    const now = new Date('2026-12-13T10:00:00Z');
    expect(markTime(now, '2026-12-13T09:59:00Z')).toBe('2026-12-13T09:59:00.000Z');
    expect(markTime(now, '2026-12-14T00:00:00Z')).toBe(now.toISOString());
    expect(markTime(now, 'nope')).toBe(now.toISOString());
    expect(markTime(now)).toBe(now.toISOString());
  });

  it('stateFromRows ignores unknown inboxes', () => {
    expect(stateFromRows([{ inbox: 'you', last_seen_at: 'T', last_seen_id: 'x' }, { inbox: 'spam', last_seen_at: 'U' }]))
      .toEqual({ you: { lastSeenAt: 'T', lastSeenId: 'x' }, club: { lastSeenAt: null, lastSeenId: null } });
  });
});

// ── routes ───────────────────────────────────────────────────────────────────────────────

type User = { athleteId: string | null; viewingAsBy?: string };
/** Session token → user: two "devices" are two tokens for the same athlete. */
const sessions: Record<string, User> = {};
vi.mock('@/lib/auth-session', () => ({
  requireSession: async (req: Request) => {
    const u = sessions[(req.headers.get('authorization') || '').replace('Bearer ', '')];
    return u ? { ok: true, user: { email: 'x', isSuperUser: false, canApprove: false, ...u } } : { ok: false, status: 401, error: 'unauthorized' };
  },
  authError: (a: { status: number; error: string }) => Response.json({ error: a.error }, { status: a.status }),
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flagOn = { current: true };
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn.current, enablementRows: async () => [] }));

/** The member's inbox before any mark (what the existing per-item flags say). */
let BASE: Item[] = [];
/** The inbox route, as the read-state route calls it: the base rows with the stored marks applied. */
vi.mock('@/app/api/notifications/inbox/route', () => ({
  GET: async (req: Request) => {
    const u = sessions[(req.headers.get('authorization') || '').replace('Bearer ', '')];
    const id = new URL(req.url).searchParams.get('athleteId');
    if (!u || u.athleteId !== id) return Response.json({ error: 'forbidden' }, { status: 403 });
    const state = await readStateIfOn(db.client as never, id!);
    const items = state ? applyReadState(BASE, state) : BASE;
    return Response.json({ items, unread: items.filter((x) => x.unread).length });
  },
}));

const { GET: READ_STATE } = await import('@/app/api/notifications/read-state/route');
const { POST: MARK } = await import('@/app/api/notifications/mark-all-read/route');

const auth = (token: string) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
const getState = async (token: string) => {
  const r = await READ_STATE(new Request('http://x/api/notifications/read-state', { headers: auth(token) }));
  return { status: r.status, body: await r.json() };
};
const mark = async (token: string, body: unknown = {}) => {
  const r = await MARK(new Request('http://x/api/notifications/mark-all-read', { method: 'POST', headers: auth(token), body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
};

function makeDb(migrated = true) {
  db = createMemoryDb({ schema: {
    athletes: ['id', 'notifications_seen_at'],
    ...(migrated ? { notification_read_state: ['athlete_id', 'inbox', 'last_seen_at', 'last_seen_id', 'updated_at'] } : {}),
  } });
  db.tables.athletes.push({ id: ME, notifications_seen_at: '2026-12-01T00:00:00Z' }, { id: OTHER, notifications_seen_at: null });
}

beforeEach(() => {
  makeDb();
  flagOn.current = true;
  for (const k of Object.keys(sessions)) delete sessions[k];
  sessions.phone = { athleteId: ME };
  sessions.laptop = { athleteId: ME };
  sessions.other = { athleteId: OTHER };
  const past = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  BASE = [row('y1', 'coach_reply', past(3)), row('y2', 'feedback_reply', past(2)), row('c1', 'kudos_activity', past(2)), row('c2', 'birthday', past(1))];
});

describe('two devices, one member', () => {
  it('mark all read on the phone → the laptop reads the same state and no unread in that inbox', async () => {
    expect((await getState('laptop')).body.unread).toEqual({ you: 2, club: 2, total: 4 });
    const upTo = BASE[1].sentAt;
    const m = await mark('phone', { inbox: 'you', upTo, lastSeenId: 'y2' });
    expect(m.status).toBe(200);
    expect(m.body.inboxes.you).toEqual({ lastSeenAt: new Date(upTo).toISOString(), lastSeenId: 'y2' });
    const l = await getState('laptop');
    expect(l.body.inboxes).toEqual(m.body.inboxes);
    expect(l.body.unread).toEqual({ you: 0, club: 2, total: 2 });
  });

  it('a row newer than the mark stays unread on the other device', async () => {
    await mark('phone', { inbox: 'all', upTo: BASE[2].sentAt });
    expect((await getState('laptop')).body.unread).toEqual({ you: 0, club: 1, total: 1 }); // c2 came after
  });

  it('forward only: a late, older mark from the second device changes nothing', async () => {
    await mark('phone', { inbox: 'you', upTo: BASE[1].sentAt });
    const late = await mark('laptop', { inbox: 'you', upTo: BASE[0].sentAt });
    expect(late.body.inboxes.you.lastSeenAt).toBe(new Date(BASE[1].sentAt).toISOString());
    expect((await getState('phone')).body.unread.you).toBe(0);
  });

  it('`all` (the default) marks both inboxes and moves notifications_seen_at forward; a tab leaves it', async () => {
    await mark('phone', { inbox: 'club' });
    expect(db.tables.athletes.find((a) => a.id === ME)!.notifications_seen_at).toBe('2026-12-01T00:00:00Z');
    const m = await mark('phone');
    expect(m.body.inboxes.you.lastSeenAt).toBeTruthy();
    expect(m.body.inboxes.club.lastSeenAt).toBe(m.body.inboxes.you.lastSeenAt);
    expect(db.tables.athletes.find((a) => a.id === ME)!.notifications_seen_at).toBe(m.body.inboxes.you.lastSeenAt);
    expect((await getState('laptop')).body.unread.total).toBe(0);
  });

  it('one member\'s mark is never another\'s state', async () => {
    await mark('phone');
    expect((await getState('other')).body.inboxes).toEqual(NEVER_MARKED);
    expect((await getState('other')).body.unread.total).toBe(4);
  });
});

describe('gates', () => {
  it('no session 401, no athlete row 403, view-as may read but not write, bad inbox 400', async () => {
    expect((await getState('nobody')).status).toBe(401);
    expect((await mark('nobody')).status).toBe(401);
    sessions.coachOnly = { athleteId: null };
    expect((await mark('coachOnly')).body.code).toBe('no_athlete');
    sessions.viewAs = { athleteId: ME, viewingAsBy: 'admin@x' };
    expect((await getState('viewAs')).status).toBe(200);
    expect((await mark('viewAs')).body.code).toBe('view_as');
    expect(db.tables.notification_read_state).toHaveLength(0);
    expect((await mark('phone', { inbox: 'spam' })).body.code).toBe('bad_inbox');
  });

  it('the body cannot name another athlete', async () => {
    await mark('phone', { athleteId: OTHER, inbox: 'all' });
    expect(db.tables.notification_read_state.every((r) => r.athlete_id === ME)).toBe(true);
  });
});

describe('flag off: unchanged', () => {
  it('both routes 404 feature_off and nothing is written', async () => {
    flagOn.current = false;
    expect((await getState('phone')).body.code).toBe('feature_off');
    expect((await mark('phone')).status).toBe(404);
    expect(db.tables.notification_read_state).toHaveLength(0);
  });

  it('the inbox does not read the table with the flag off', async () => {
    db.tables.notification_read_state.push({ athlete_id: ME, inbox: 'you', last_seen_at: new Date().toISOString(), last_seen_id: null });
    const before = db.log.filter((q) => q.table === 'notification_read_state').length;
    flagOn.current = false;
    expect(await readStateIfOn(db.client as never, ME)).toBeNull();
    expect(db.log.filter((q) => q.table === 'notification_read_state').length).toBe(before);
    flagOn.current = true;
    expect((await readStateIfOn(db.client as never, ME))!.you.lastSeenAt).toBeTruthy();
  });

  it('the catalog row is default off; the inbox route and the page only act with it on', () => {
    expect(FEATURES.notif_read_sync.defaultEnabled).toBe(false);
    const src = (p: string) => readFileSync(join(process.cwd(), 'src', p), 'utf8');
    const inbox = src('app/api/notifications/inbox/route.ts');
    expect(inbox).toMatch(/const readStateRead = readStateIfOn\(supabase, athleteId\);[\s\S]*const readState = await readStateRead;\n\s+if \(readState\) items = applyReadState\(items, readState\);/);
    expect(inbox).toMatch(/\.\.\.\(readState \? \{ unreadByInbox: unreadCounts\(items\) \} : \{\}\)/);
    const page = src('app/(app)/dashboard/notifications/page.tsx');
    expect(page).toMatch(/if \(readSync && athleteId\) \{[\s\S]{0,400}\/api\/notifications\/mark-all-read/);
    // The existing local mark (the per-item flags) is still there.
    expect(page).toMatch(/localStorage\.setItem\(readStoreKey\(athleteId\)/);
  });
});

describe('before migration 417', () => {
  it('GET reads never marked; POST is 503 unavailable', async () => {
    makeDb(false);
    expect((await readStateFor(db.client as never, ME)).missing).toBe(true);
    const g = await getState('phone');
    expect(g.status).toBe(200);
    expect(g.body.inboxes).toEqual(NEVER_MARKED);
    expect((await mark('phone')).body.code).toBe('unavailable');
  });
});
