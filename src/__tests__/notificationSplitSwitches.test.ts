import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import {
  CATEGORIES, isKindMuted, isPushCategoryMuted, SPLIT_CATEGORIES, SPLIT_FROM, splitChoices, type SplitCategory,
} from '@/lib/notifications/prefs';
import { applyGroup, groupOf, groupStates } from '@/lib/notifications/categories';

/**
 * S21: new photos and the week summary each have a switch of their own. While a member never set one it follows the
 * category it came out of (news / achievements), so nobody who muted that one starts to get a push.
 */

const ME = uid(); const MATE = uid();
const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r),
  mayActFor: (c: { athleteId: string }, id: string) => c.athleteId === id,
}));
let db: ReturnType<typeof createMemoryDb>;
let readFails = false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET, PUT, PATCH } = await import('@/app/api/athletes/notification-prefs/route');
const { filterByCategory } = await import('@/lib/push');
const URL_ = 'http://x/api/athletes/notification-prefs';
const get = async () => (await GET(new Request(`${URL_}?athleteId=${ME}`))).json();
const put = (body: unknown) => PUT(new Request(URL_, { method: 'PUT', body: JSON.stringify(body) }));
const patch = (body: unknown) => PATCH(new Request(URL_, { method: 'PATCH', body: JSON.stringify(body) }));
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const save = (prefs: unknown, role = 'runner') => Object.assign(row(ME), { role, notification_prefs: prefs });

beforeEach(() => {
  readFails = false;
  db = createMemoryDb({
    schema: { athletes: ['id', 'role', 'notification_prefs'], feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'] },
    fail: (q) => (readFails && q.table === 'athletes' ? { code: 'XX000', message: 'down' } : null),
  });
  db.tables.athletes.push({ id: ME, role: 'runner', notification_prefs: null }, { id: MATE, role: 'runner', notification_prefs: null });
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: ME } });
});

const PAIRS = Object.entries(SPLIT_FROM) as Array<[SplitCategory, 'news' | 'achievements']>;

describe('the rule', () => {
  it.each(PAIRS)('%s follows %s while unset, and an own choice wins both ways', (split, from) => {
    expect(isPushCategoryMuted(split, null)).toBe(false);
    expect(isPushCategoryMuted(split, {})).toBe(false);
    expect(isPushCategoryMuted(split, { [from]: false })).toBe(true);
    expect(isPushCategoryMuted(split, { [from]: true })).toBe(false);
    expect(isPushCategoryMuted(split, { [from]: false, [split]: true })).toBe(false);
    expect(isPushCategoryMuted(split, { [from]: true, [split]: false })).toBe(true);
  });

  it.each(PAIRS)('%s never changes %s itself', (split, from) => {
    expect(isPushCategoryMuted(from, { [split]: false })).toBe(false);
    expect(isPushCategoryMuted(from, { [split]: true, [from]: false })).toBe(true);
  });

  it('a value that is not true or false is no choice', () => {
    expect(isPushCategoryMuted('photos', { photos: null, news: false })).toBe(true);
    expect(isPushCategoryMuted('week_summary', { week_summary: { range: 'monSun' }, achievements: false })).toBe(true);
  });

  it('the summary\'s own settings (`weekSummary`) are not the switch', () => {
    expect(isPushCategoryMuted('week_summary', { weekSummary: { notify: false } })).toBe(false);
  });

  it('staff follow their own baseline; the club account gets neither', () => {
    for (const [split, from] of PAIRS) {
      expect(isPushCategoryMuted(split, null, true)).toBe(isPushCategoryMuted(from, null, true));
      expect(isPushCategoryMuted(split, { [split]: true }, true, 'admin')).toBe(true);
    }
  });

  it('the badge and the inbox read the same switch, per kind', () => {
    for (const kind of ['photos_import', 'photos_tagged', 'session_photos']) {
      expect(isKindMuted(kind, { news: false }), kind).toBe(true);
      expect(isKindMuted(kind, { photos: false }), kind).toBe(true);
      expect(isKindMuted(kind, { news: false, photos: true }), kind).toBe(false);
    }
    expect(isKindMuted('week_summary', { achievements: false })).toBe(true);
    expect(isKindMuted('week_summary', { week_summary: false })).toBe(true);
    // What stayed behind does not move with them.
    expect(isKindMuted('custom', { photos: false })).toBe(false);
    expect(isKindMuted('badge', { week_summary: false })).toBe(false);
  });

  it('they are not in CATEGORIES: an untouched member has no saved value for them', () => {
    for (const c of SPLIT_CATEGORIES) expect(CATEGORIES as readonly string[]).not.toContain(c);
    expect(splitChoices({ news: false })).toEqual({ photos: false, week_summary: true });
  });
});

describe('the send path', () => {
  const subs = [{ athlete_id: ME }, { athlete_id: MATE }];

  it('drops whoever muted news, until they ask for photos', async () => {
    save({ news: false });
    expect(await filterByCategory(subs, 'photos')).toEqual([{ athlete_id: MATE }]);
    save({ news: false, photos: true });
    expect(await filterByCategory(subs, 'photos')).toEqual(subs);
    expect(await filterByCategory(subs, 'news')).toEqual([{ athlete_id: MATE }]);
  });

  it('drops whoever muted the week summary alone; achievements still arrive', async () => {
    save({ week_summary: false });
    expect(await filterByCategory(subs, 'week_summary')).toEqual([{ athlete_id: MATE }]);
    expect(await filterByCategory(subs, 'achievements')).toEqual(subs);
  });

  it('the choice could not be read: sent, as news and achievements are', async () => {
    save({ news: false, achievements: false });
    readFails = true;
    for (const c of ['news', 'photos', 'achievements', 'week_summary'] as const) expect(await filterByCategory(subs, c), c).toEqual(subs);
  });
});

describe('groups', () => {
  it('each goes with the group of the category it came out of', () => {
    expect(groupOf('photos')).toBe('club');
    expect(groupOf('week_summary')).toBe('social');
  });

  it('a split switch that is off makes the group mixed; an unset one changes nothing', () => {
    expect(groupStates({ week_summary: false }).social).toBe('mixed');
    expect(groupStates({ teammates: false, achievements: false }).social).toBe('off');
    expect(groupStates({ teammates: false, achievements: false, week_summary: true }).social).toBe('mixed');
  });

  it('switching the group takes an own choice along and leaves an unset one unset', () => {
    expect(applyGroup({ week_summary: true }, 'social', false)).toEqual({ teammates: false, achievements: false, week_summary: false });
    expect(applyGroup({ week_summary: false }, 'social', true)).toMatchObject({ week_summary: true });
    expect(applyGroup({}, 'social', false)).not.toHaveProperty('week_summary');
    expect(applyGroup({ photos: true }, 'social', false)).toMatchObject({ photos: true });
  });
});

describe('/api/athletes/notification-prefs', () => {
  it('GET answers both as they act: followed, then chosen', async () => {
    save({ news: false });
    expect((await get()).prefs).toMatchObject({ news: false, photos: false, achievements: true, week_summary: true });
    save({ news: false, photos: true, week_summary: false });
    expect((await get()).prefs).toMatchObject({ news: false, photos: true, achievements: true, week_summary: false });
  });

  it('PUT saves only the one switch', async () => {
    save({ news: false, language: 'en' });
    const res = await put({ athleteId: ME, category: 'photos', enabled: true });
    expect(res.status).toBe(200);
    expect((await res.json()).prefs).toMatchObject({ news: false, photos: true });
    expect(row(ME).notification_prefs).toEqual({ news: false, language: 'en', photos: true });
  });

  it('PUT of news moves an unset photos in the answer, and saves nothing for it', async () => {
    expect((await (await put({ athleteId: ME, category: 'news', enabled: false })).json()).prefs).toMatchObject({ news: false, photos: false });
    expect(row(ME).notification_prefs).toEqual({ news: false });
    save({ photos: true });
    expect((await (await put({ athleteId: ME, category: 'news', enabled: false })).json()).prefs).toMatchObject({ news: false, photos: true });
  });

  it('PATCH answers them too, so another save on the screen never loses the rows', async () => {
    save({ achievements: false });
    for (const body of [
      { quietHours: { enabled: true, from: '22:00', to: '06:00' } },
      { morningReminder: { enabled: true, time: '07:00' } },
      { teammateRuns: { scope: 'off', picked: [] } },
    ]) {
      const res = await patch({ athleteId: ME, ...body });
      expect(res.status).toBe(200);
      expect((await res.json()).prefs).toMatchObject({ photos: true, week_summary: false });
    }
    expect(row(ME).notification_prefs).not.toHaveProperty('week_summary');
  });

  it('an unknown category is still refused', async () => {
    expect((await put({ athleteId: ME, category: 'photo', enabled: false })).status).toBe(400);
    expect(row(ME).notification_prefs).toBeNull();
  });
});
