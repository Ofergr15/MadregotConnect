import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createMemoryDb } from './helpers/memory-db';
import { eraseIdentityCopies } from '@/lib/account/leftovers';
import { eraseStoredIds, isTheirSetting, withoutTheirId } from '@/lib/account/stored-ids';
import { purgeAthlete } from '@/lib/admin/purge-athlete';
import { joinToldKey, welcomeKey } from '@/lib/packs/welcome-server';
import { connectFailureKey } from '@/lib/data-sources/connect-failure';
import { nudgeKey } from '@/lib/data-sources/no-source-nudge';
import { closedKey } from '@/lib/academy/ask-coach-unhandled';
import { COACH_ID } from '@/lib/constants';

/** Rows kept under a person's id in tables with no athlete_id: theirs go, and nobody else's does. */

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const ME = '11111111-1111-4111-8111-111111111111';
/** Differ from ME in the last and in the first character only. */
const NEAR = '11111111-1111-4111-8111-111111111112';
const NEAR2 = '21111111-1111-4111-8111-111111111111';
const PACK = 'aaaaaaaa-1111-4111-8111-111111111111';
const PACK2 = 'bbbbbbbb-1111-4111-8111-111111111111';
const PACK_LIKE = 'abcdefab-1111-4111-8111-111111111111';
const AT = '2026-12-25T08:00:00.000Z';
const SCHEMA: Record<string, string[]> = {
  app_settings: ['key', 'value', 'updated_at'],
  scheduled_notifications: ['id', 'kind', 'audience_type', 'audience_id', 'url', 'status'],
  feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'set_by'],
  athletes: ['id', 'coach_id', 'name', 'email', 'status', 'strava_athlete_id', 'academy_intake'],
};
let db: ReturnType<typeof createMemoryDb>;
let down: (q: { table: string; op: string; filters: string[] }) => boolean;
let calls: Record<string, number>;
const c = () => db.client as unknown as SupabaseClient;
const setting = (key: string, value: string = AT) => db.tables.app_settings.push({ key, value, updated_at: AT });
const welcome = (by: string, state = 'sent') => JSON.stringify({ state, by, at: AT, id: 'w' });
const keys = () => db.tables.app_settings.map((r) => r.key).sort();
const valueOf = (key: string) => JSON.parse(String(db.tables.app_settings.find((r) => r.key === key)?.value));
const snapshot = () => JSON.stringify(db.tables);

function seed(schema = SCHEMA) {
  down = () => false; calls = {};
  db = createMemoryDb({ schema, fail: (q) => { const hit = down(q as never); if (hit) calls[q.table] = (calls[q.table] ?? 0) + 1; return hit ? { code: '57014', message: 'timeout' } : null; } });
}
/** What is theirs, and beside it what only looks like it. Answers the keys that must stay. */
function fill() {
  setting(welcomeKey(PACK, ME), welcome(NEAR)); setting(welcomeKey(PACK2, ME), welcome(NEAR2, 'sending'));
  setting(joinToldKey(NEAR, PACK, ME)); setting(joinToldKey(ME, PACK, NEAR));
  setting(`birthday_year:${ME}:2026-05-01`, '{}'); setting(nudgeKey(ME)); setting(connectFailureKey('garmin', ME)); setting(connectFailureKey('strava', ME)); setting(closedKey(ME)); setting(`norunhandled:${ME}`, JSON.stringify({ v: 1, run: null, by: NEAR, at: AT }));
  setting(`watch_try:${ME}`, JSON.stringify({ v: 1, ids: ['g1'] }));
  const stay = [
    [welcomeKey(PACK, NEAR), welcome(NEAR2)], [welcomeKey(PACK, NEAR2), welcome(NEAR)], [welcomeKey(ME, NEAR), welcome(NEAR)],
    [welcomeKey(PACK, `${ME}0`), welcome(NEAR)], [`${welcomeKey(PACK, ME)}:x`, AT],
    [joinToldKey(NEAR, PACK, NEAR2), AT], [joinToldKey(`${ME}0`, PACK, NEAR), AT], [joinToldKey(NEAR, ME, NEAR2), AT], [`xpackjoin:${ME}:${PACK}:${NEAR}`, AT],
    [`birthday_year:${NEAR}:2026-05-01`, '{}'], [`birthday_year:${ME}0:2026-05-01`, '{}'], ['birthday_year_send', 'on'], [nudgeKey(NEAR2), AT], [connectFailureKey('garmin', NEAR), AT], [closedKey(NEAR), AT], [`norunhandled:${NEAR}`, JSON.stringify({ v: 1, run: null, by: NEAR2, at: AT })], [closedKey(`${ME}0`), AT],
    ['maintenance_mode', 'off'], [`watch_try:${NEAR}`, '{}'], [`watch_try:${ME}0`, '{}'], ['event_cancelled:e2', JSON.stringify({ at: AT, by: NEAR, people: 1, notTold: 0 })], ['route_hd_testers', JSON.stringify([ME, NEAR])],
    ['quality_summary_answers:2026-12-22', JSON.stringify({ g1: { answered: 6, effort: 7, pain: 1 } })],
    ['feedback_question', JSON.stringify({ v: 1, all: { q: 'x' }, by: NEAR, at: AT })],
  ] as const;
  for (const [k, v] of stay) setting(k, v);
  const told = (id: string, audience_id: string, more = {}) => db.tables.scheduled_notifications.push({ id, kind: 'plan_told', audience_type: 'athlete', audience_id, url: '#ledger:plan-told:2026-12-27', status: 'cancelled', ...more });
  told('t1', ME); told('t2', ME); told('t3', NEAR); told('t4', ME, { kind: 'plan_published' }); told('t5', ME, { audience_type: 'group' });
  const open = (id: string, scope_id: string, scope_type = 'athlete', set_by = 'boss') => db.tables.feature_enablements.push({ id, feature: 'inquiries_access', scope_type, scope_id, enabled: true, set_by });
  open('e1', ME); open('e2', NEAR, 'athlete', ME); open('e3', ME, 'squad'); open('e4', '*', 'club');
  return stay.map(([k]) => k as string).sort();
}
const ids = (table: string) => db.tables[table].map((r) => r.id);

beforeEach(() => { vi.restoreAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}); seed(); });

describe('eraseStoredIds', () => {
  it('takes every row of theirs and no row that only looks like it', async () => {
    const stay = fill();
    const others = db.tables.app_settings.filter((r) => stay.includes(String(r.key))).map((r) => ({ ...r }));
    const r = await eraseStoredIds(c(), ME);
    expect(r).toEqual({ found: 14, removed: { app_settings: 11, 'scheduled_notifications (plan_told)': 2, feature_enablements: 1 }, failed: [] });
    expect(keys()).toEqual(stay);
    expect(db.tables.app_settings).toEqual(others);
    expect(ids('scheduled_notifications')).toEqual(['t3', 't4', 't5']);
    expect(ids('feature_enablements')).toEqual(['e2', 'e3', 'e4']);
    expect(await eraseStoredIds(c(), ME)).toEqual({ found: 0, removed: {}, failed: [] }); // again: nothing left
  });

  it('a welcome they sent to somebody else stays, without their id', async () => {
    setting(welcomeKey(PACK, NEAR), welcome(ME)); setting(welcomeKey(PACK, NEAR2), welcome(ME, 'sending')); setting(welcomeKey(PACK2, NEAR), welcome(`${ME}0`));
    expect((await eraseStoredIds(c(), ME)).removed).toEqual({ 'app_settings (by)': 2 });
    expect(valueOf(welcomeKey(PACK, NEAR))).toEqual({ state: 'sent', by: null, at: AT, id: 'w' });
    // Nobody can be asked any more whether it arrived: not sent a second time.
    expect(valueOf(welcomeKey(PACK, NEAR2))).toMatchObject({ state: 'sent', by: null });
    expect(valueOf(welcomeKey(PACK2, NEAR)).by).toBe(`${ME}0`);
    expect(db.tables.app_settings.every((r) => r.updated_at === AT)).toBe(true);
  });

  it('the run question they worded stays as worded, without their id', async () => {
    setting('feedback_question', JSON.stringify({ v: 1, all: { q: 'how was it' }, by: ME, at: AT }));
    await eraseStoredIds(c(), ME);
    expect(valueOf('feedback_question')).toEqual({ v: 1, all: { q: 'how was it' }, by: null, at: AT });
  });

  it('an event they cancelled stays cancelled, without their id', async () => {
    setting('event_cancelled:e1', JSON.stringify({ at: AT, by: ME, people: 4, notTold: 1 }));
    await eraseStoredIds(c(), ME);
    expect(valueOf('event_cancelled:e1')).toEqual({ at: AT, by: null, people: 4, notTold: 1 });
  });

  it('days without a run they were handling stay handled, without their id', async () => {
    setting(`norunhandled:${NEAR}`, JSON.stringify({ v: 1, run: '2026-12-20', by: ME, at: AT }));
    await eraseStoredIds(c(), ME);
    expect(valueOf(`norunhandled:${NEAR}`)).toEqual({ v: 1, run: '2026-12-20', by: null, at: AT });
  });

  it('whoever they put on the list for an easy week still waits, without their id', async () => {
    const row = (by: string) => JSON.stringify({ v: 1, at: AT, by });
    setting(`injured_pack:${NEAR}`, row(ME)); setting(`injured_pack:${NEAR2}`, row(NEAR)); setting(`injured_pack:${ME}`, row(NEAR));
    const r = await eraseStoredIds(c(), ME);
    expect(r).toEqual({ found: 2, removed: { app_settings: 1, 'app_settings (by)': 1 }, failed: [] });
    expect(valueOf(`injured_pack:${NEAR}`)).toEqual({ v: 1, at: AT, by: null });
    expect(valueOf(`injured_pack:${NEAR2}`)).toEqual({ v: 1, at: AT, by: NEAR });
    expect(keys()).toEqual([`injured_pack:${NEAR}`, `injured_pack:${NEAR2}`].sort());
  });

  it('a result they hid from their pack goes, and a range they set stays without their id', async () => {
    const entry = (by: string | null) => ({ from: '2026-12-30', steady: 15, repeats: 3, by, at: AT });
    setting(`pack_hidden:${ME}:${PACK}`); setting(`pack_hidden:${NEAR}:${PACK}`);
    setting(`pack_pace_range:${PACK}`, JSON.stringify([entry(NEAR), entry(ME)])); setting(`pack_pace_range:${PACK2}`, JSON.stringify([entry(NEAR)]));
    const r = await eraseStoredIds(c(), ME);
    expect(r).toEqual({ found: 2, removed: { app_settings: 1, 'app_settings (by)': 1 }, failed: [] });
    expect(keys()).toEqual([`pack_hidden:${NEAR}:${PACK}`, `pack_pace_range:${PACK}`, `pack_pace_range:${PACK2}`].sort());
    expect(valueOf(`pack_pace_range:${PACK}`)).toEqual([entry(NEAR), entry(null)]);
    expect(valueOf(`pack_pace_range:${PACK2}`)).toEqual([entry(NEAR)]);
  });

  it('the draft of the easy week they wrote stays, without their id', async () => {
    const draft = { v: 1, id: 'd1', week: '2026-12-27', days: { 1: 30, 3: 30, 5: 40 }, own: {}, by: ME, at: AT, put: [NEAR], told: [NEAR] };
    setting('injured_pack_draft', JSON.stringify(draft));
    await eraseStoredIds(c(), ME);
    expect(valueOf('injured_pack_draft')).toEqual({ ...draft, by: null });
  });

  it('a save made between the read and the write is not overwritten', async () => {
    const key = welcomeKey(PACK, NEAR);
    setting(key, welcome(ME));
    const from = db.client.from.bind(db.client);
    db.client.from = (t: string) => {
      const q = from(t);
      const update = q.update.bind(q);
      q.update = (p: unknown) => { db.tables.app_settings[0].value = welcome(NEAR2); return update(p); };
      return q;
    };
    await eraseStoredIds(c(), ME);
    expect(valueOf(key).by).toBe(NEAR2);
  });

  it.each([
    ['app_settings', 'packwelcome:%:'], ['app_settings', 'packjoin:%'], ['app_settings', 'birthday_year'], ['app_settings', 'connectnudge'], ['app_settings', 'connectfail'], ['app_settings', 'value='], ['app_settings', 'feedback_question'], ['app_settings', 'watch_try'], ['app_settings', 'askclosed'], ['app_settings', 'norunhandled'], ['app_settings', 'injured_pack:%'], ['app_settings', 'pack_hidden'], ['app_settings', 'pack_pace_range'], ['app_settings', 'event_cancelled'],
    ['scheduled_notifications', ''], ['feature_enablements', ''],
  ])('one read that fails (%s %s) = nothing at all is deleted, and it says so', async (table, filter) => {
    fill();
    const before = snapshot();
    down = (q) => q.table === table && q.op === 'select' && q.filters.join('&').includes(filter);
    const r = await eraseStoredIds(c(), ME);
    expect(r.failed.join()).toContain(table);
    expect(r.removed).toEqual({});
    expect(snapshot()).toBe(before);
  });

  it('a read and a delete that fail once are asked again', async () => {
    const stay = fill();
    down = (q) => q.table === 'app_settings' && q.op === 'select' && !calls.app_settings;
    expect((await eraseStoredIds(c(), ME)).failed).toEqual([]);
    expect(keys()).toEqual(stay);
    seed(); fill();
    down = (q) => q.table === 'app_settings' && q.op === 'delete' && !calls.app_settings;
    expect((await eraseStoredIds(c(), ME)).failed).toEqual([]);
    expect(keys()).toEqual(stay);
  });

  it('a delete that keeps failing is reported; the rest still goes', async () => {
    fill();
    down = (q) => q.table === 'app_settings' && q.op === 'delete';
    const r = await eraseStoredIds(c(), ME);
    expect(r.failed).toEqual(['app_settings: timeout']);
    expect(ids('feature_enablements')).toEqual(['e2', 'e3', 'e4']);
  });

  it('counting changes nothing; more than one request of keys all go', async () => {
    fill();
    const before = snapshot();
    expect(await eraseStoredIds(c(), ME, { write: false })).toMatchObject({ found: 14, removed: {} });
    expect(snapshot()).toBe(before);
    for (let i = 0; i < 95; i++) setting(joinToldKey(ME, PACK, `${NEAR}${i}`));
    expect((await eraseStoredIds(c(), ME)).removed.app_settings).toBe(106);
  });

  it.each(['', '%', '11111111', `${ME}%`])('"%s" is no person\'s id: nothing is read or deleted', async (id) => {
    fill();
    const before = snapshot();
    expect((await eraseStoredIds(c(), id)).failed).toHaveLength(1);
    expect(snapshot()).toBe(before);
    expect(db.log).toEqual([]);
  });

  it('a database without these tables has nothing to delete', async () => {
    seed({ athletes: SCHEMA.athletes });
    expect(await eraseStoredIds(c(), ME)).toEqual({ found: 0, removed: {}, failed: [] });
  });

  it('the photos of their birthday story go first; when they cannot, the row that names them stays', async () => {
    const url = (name: string) => `https://x.test/storage/v1/object/public/feed-media/${name}`;
    const mine = `birthday/${PACK}.jpg`, theirs = `birthday/${PACK2}.png`;
    const stories = [`birthday_year:${ME}:2026-05-01`, `birthday_year:${NEAR}:2026-05-01`];
    setting(stories[0], JSON.stringify({ photos: { a: url(mine), b: url(`${NEAR}/feed.jpg`), c: 'https://elsewhere.test/a.jpg' } }));
    setting(stories[1], JSON.stringify({ photos: { a: url(theirs) } }));
    setting(nudgeKey(ME));
    const removed: string[] = [];
    let refuse = true;
    (db.client as unknown as { storage: unknown }).storage = { from: (bucket: string) => ({ remove: async (paths: string[]) => {
      if (refuse) return { error: { message: 'storage down' } };
      removed.push(...paths.map((p) => `${bucket}/${p}`)); return { error: null };
    } }) };
    expect((await eraseStoredIds(c(), ME)).failed).toEqual(['birthday photos: storage down']);
    expect(keys()).toEqual(stories);
    refuse = false;
    expect((await eraseStoredIds(c(), ME)).failed).toEqual([]);
    expect(removed).toEqual([`feed-media/${mine}`]);
    expect(keys()).toEqual([stories[1]]);
  });

  describe('a photo that somebody else\'s birthday story also names', () => {
    const url = (name: string) => `https://x.test/storage/v1/object/public/feed-media/${name}`;
    const shared = `birthday/${PACK}.jpg`, mine = `birthday/${PACK2}.png`;
    const stories = [`birthday_year:${ME}:2026-05-01`, `birthday_year:${NEAR}:2026-05-01`];
    let removed: string[];
    beforeEach(() => {
      setting(stories[0], JSON.stringify({ photos: { a: url(shared), b: url(mine) } }));
      setting(stories[1], JSON.stringify({ photos: { a: url(shared) } }));
      setting(nudgeKey(ME));
      removed = [];
      (db.client as unknown as { storage: unknown }).storage = { from: () => ({ remove: async (paths: string[]) => { removed.push(...paths); return { error: null }; } }) };
    });

    it('stays; their own photo and their row go', async () => {
      expect(await eraseStoredIds(c(), ME)).toMatchObject({ removed: { 'birthday photos': 1, app_settings: 2 }, failed: [] });
      expect(removed).toEqual([mine]);
      expect(keys()).toEqual([stories[1]]);
    });

    it('the other stories cannot be read: no photo goes and the row stays; the rest goes', async () => {
      down = (q) => q.table === 'app_settings' && q.op === 'select' && q.filters.join('&').includes('birthday_year:%');
      expect((await eraseStoredIds(c(), ME)).failed).toEqual(['birthday photos of others: timeout']);
      expect(removed).toEqual([]);
      expect(keys()).toEqual(stories);
      down = () => false;
      expect((await eraseStoredIds(c(), ME)).failed).toEqual([]);
      expect(removed).toEqual([mine]);
      expect(keys()).toEqual([stories[1]]);
    });
  });

  it('an id in capitals is the same person', async () => {
    const stay = fill();
    expect((await eraseStoredIds(c(), PACK_LIKE.toUpperCase())).found).toBe(0);
    setting(nudgeKey(PACK_LIKE));
    expect((await eraseStoredIds(c(), PACK_LIKE.toUpperCase())).removed).toEqual({ app_settings: 1 });
    expect(keys()).toEqual(expect.arrayContaining(stay));
  });

  it('a broken value is left as it is', () => {
    expect(withoutTheirId({ key: welcomeKey(PACK, NEAR), value: `{"by":"${ME}"` }, ME)).toBeNull();
    expect(withoutTheirId({ key: 'club_updates', value: JSON.stringify({ by: ME }) }, ME)).toBeNull();
    expect(isTheirSetting(`packwelcome:${PACK}`, PACK)).toBe(false);
  });
});

describe('every door that deletes a person', () => {
  const person = () => db.tables.athletes.push({ id: ME, coach_id: COACH_ID, name: 'Person', email: null, status: 'active', strava_athlete_id: null });

  it('the member\'s own deletion and the nightly job (eraseIdentityCopies); counting only when not writing', async () => {
    const stay = fill();
    expect((await eraseIdentityCopies(c(), ME, { write: false })).found).toBe(14);
    expect(keys()).not.toEqual(stay);
    expect(await eraseIdentityCopies(c(), ME)).toEqual({ found: 14, failed: [] });
    expect(keys()).toEqual(stay);
  });

  it('the full purge, and its report names them', async () => {
    const stay = fill(); person();
    (db.client as unknown as { auth: unknown }).auth = { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } };
    const r = await purgeAthlete(c(), { id: ME, email: null, strava_athlete_id: null });
    expect(r.ok).toBe(true);
    expect(r.removed).toMatchObject({ app_settings: 11, feature_enablements: 1 });
    expect(keys()).toEqual(stay);
    expect(db.tables.athletes).toEqual([]);
  });

  it('a purge whose last delete is refused leaves the person with their switches and rows', async () => {
    fill(); person();
    const before = snapshot();
    down = (q) => q.table === 'athletes' && q.op === 'delete';
    expect((await purgeAthlete(c(), { id: ME, email: null, strava_athlete_id: null })).ok).toBe(false);
    expect(snapshot()).toBe(before);
  });
});
