import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { StorySettingsRow } from '@/lib/stories/gate';
import type { StoryInstance } from '@/lib/stories/instances';

/**
 * lib/feed/birthday-publish (the 06:00 club birthday post). The stories gate reads, instance
 * reads and the hidden-ids lookup are mocked; the pure rules (birthdayPostAllowed,
 * effectiveFor, nextBirthday, untilAfter) run for real over a chainable Supabase stub.
 */

const settingsOf = vi.fn();
const gateMany = vi.fn();
const instances = vi.fn();
const hidden = vi.fn();
vi.mock('@/lib/stories/gate', async (orig) => ({
  ...(await orig<typeof import('@/lib/stories/gate')>()),
  readStorySettings: (...a: unknown[]) => settingsOf(...a),
  storyGateMany: (...a: unknown[]) => gateMany(...a),
}));
vi.mock('@/lib/stories/instances', async (orig) => ({
  ...(await orig<typeof import('@/lib/stories/instances')>()),
  readInstances: (...a: unknown[]) => instances(...a),
}));
vi.mock('@/lib/youth/world', () => ({ clubHiddenIds: (...a: unknown[]) => hidden(...a) }));
vi.mock('@/lib/athletes/test-accounts', () => ({ testAccountIds: async () => new Set<string>() }));

const { publishBirthdayPosts } = await import('@/lib/feed/birthday-publish');

type Row = { id: string; name: string | null; birth_date: string };
interface World {
  days?: string | null;
  athletes?: Row[];
  prefs?: { id: string; story_prefs: unknown }[];
  prefsError?: boolean;
  existing?: Set<string>;
  insertError?: (payload: Record<string, unknown>) => string | null;
  throwOn?: string;
}

/** Routes each `from(table)` chain by table + the calls made on it; records inserts. */
const db = (w: World) => {
  const inserts: Record<string, unknown>[] = [];
  const chains: { table: string; calls: { m: string; a: unknown[] }[] }[] = [];
  const from = vi.fn((table: string) => {
    if (w.throwOn === table) throw new Error(`no ${table}`);
    const calls: { m: string; a: unknown[] }[] = [];
    chains.push({ table, calls });
    const resolve = (): unknown => {
      const sel = calls.find((c) => c.m === 'select')?.a[0];
      if (table === 'app_settings') return { data: w.days === undefined ? null : { value: w.days }, error: null };
      if (table === 'athletes' && sel === 'id, story_prefs') return w.prefsError ? { data: null, error: { message: 'x' } } : { data: w.prefs ?? [], error: null };
      if (table === 'athletes') return { data: w.athletes ?? [], error: null };
      if (table === 'feed_items') {
        const who = calls.find((c) => c.m === 'eq' && c.a[0] === 'payload->>birthdayOf')?.a[1] as string;
        return { data: w.existing?.has(who) ? { id: 'f1' } : null, error: null };
      }
      return { data: null, error: null };
    };
    const c: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'not', 'in']) c[m] = (...a: unknown[]) => { calls.push({ m, a }); return c; };
    c.maybeSingle = async () => resolve();
    c.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(resolve()).then(ok, bad);
    c.insert = async (payload: Record<string, unknown>) => {
      calls.push({ m: 'insert', a: [payload] });
      const msg = w.insertError?.(payload) ?? null;
      if (!msg) inserts.push(payload);
      return { error: msg ? { message: msg } : null };
    };
    return c;
  });
  return { client: { from } as unknown as SupabaseClient, from, inserts, chains };
};

const SETTINGS: StorySettingsRow = {
  feature: 'birthday', state: 'all', send_push: true, feed_post: true, generate_at: '06:00',
  weekday: null, annual_date: null, display_days: 7, min_runs: 0,
};
const TODAY = '2026-12-18';
// 10:00 Israel; the default publish moment is 06:00 Israel (04:00Z in December).
const NOW = new Date('2026-12-18T08:00:00Z');
const inst = (athlete_id: string, over: Partial<StoryInstance> = {}): StoryInstance => ({
  athlete_id, feature: 'birthday', period: TODAY, publish_at: null, display_days: null, feed_post: null,
  custom_text: null, slide_order: null, enabled: null, skipped: false, ...over,
});
const dana: Row = { id: 'a1', name: 'Dana', birth_date: '1990-12-18' };
const yoni: Row = { id: 'a2', name: 'Yoni', birth_date: '1985-12-18' };
const notToday: Row = { id: 'a3', name: 'Roi', birth_date: '1990-12-19' };

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  settingsOf.mockReset().mockResolvedValue(SETTINGS);
  gateMany.mockReset().mockImplementation(async (_f: string, ids: string[]) => new Set(ids));
  instances.mockReset().mockResolvedValue({ map: new Map(), ready: true });
  hidden.mockReset().mockResolvedValue(new Set());
});
afterEach(() => warn.mockRestore());

describe('publishBirthdayPosts — the gate', () => {
  it('posts nothing (and reads nothing) when the settings row is missing', async () => {
    settingsOf.mockResolvedValue(null);
    const s = db({ athletes: [dana] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(0);
    expect(s.from).not.toHaveBeenCalled();
    expect(settingsOf).toHaveBeenCalledWith('birthday', { db: s.client });
  });

  it.each([
    ['feed_post off', { feed_post: false }],
    ['state off', { state: 'off' as const }],
    ['state self', { state: 'self' as const }],
  ])('posts nothing when %s', async (_l, over) => {
    settingsOf.mockResolvedValue({ ...SETTINGS, ...over });
    const s = db({ athletes: [dana] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(0);
    expect(s.from).not.toHaveBeenCalled();
  });

  it('a person the stories gate does not pass gets no post', async () => {
    gateMany.mockResolvedValue(new Set(['a2']));
    const s = db({ athletes: [dana, yoni] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(1);
    expect(s.inserts.map((p) => (p.payload as { birthdayOf: string }).birthdayOf)).toEqual(['a2']);
    expect(gateMany).toHaveBeenCalledWith('birthday', ['a1', 'a2'], { db: s.client, forPush: false });
  });

  it('an opt-out of the public post (story_prefs) skips that person', async () => {
    const s = db({ athletes: [dana, yoni], prefs: [{ id: 'a1', story_prefs: { birthday_feed_post: false } }] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(1);
    expect((s.inserts[0].payload as { birthdayOf: string }).birthdayOf).toBe('a2');
  });

  it('a prefs read error is ignored (no opt-outs known), the posts still go out', async () => {
    const s = db({ athletes: [dana], prefsError: true });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(1);
  });

  it.each([
    ['skipped', { skipped: true }],
    ['disabled', { enabled: false }],
    ['feed_post=false override', { feed_post: false }],
  ])('an instance override (%s) skips that person', async (_l, over) => {
    instances.mockResolvedValue({ map: new Map([[`a1:${TODAY}`, inst('a1', over)]]), ready: true });
    const s = db({ athletes: [dana, yoni] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(1);
    expect((s.inserts[0].payload as { birthdayOf: string }).birthdayOf).toBe('a2');
  });

  it('a failed instance read falls back to no overrides', async () => {
    instances.mockRejectedValue(new Error('no table'));
    const s = db({ athletes: [dana] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(1);
    expect(instances).toHaveBeenCalledWith(s.client, 'birthday', [TODAY]);
  });
});

describe('publishBirthdayPosts — who is born today', () => {
  it('only active club members with a birth date whose birthday is today', async () => {
    const s = db({ athletes: [dana, notToday] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(1);
    const roster = s.chains.find((c) => c.table === 'athletes')!.calls;
    expect(roster).toContainEqual({ m: 'select', a: ['id, name, birth_date'] });
    expect(roster).toContainEqual({ m: 'eq', a: ['status', 'active'] });
    expect(roster).toContainEqual({ m: 'not', a: ['birth_date', 'is', null] });
    expect(roster.some((c) => c.m === 'eq' && c.a[0] === 'coach_id')).toBe(true);
  });

  it('nobody born today → 0, and the gate is never asked', async () => {
    const s = db({ athletes: [notToday] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(0);
    expect(gateMany).not.toHaveBeenCalled();
    expect(s.from).not.toHaveBeenCalledWith('feed_items');
  });

  it('null athlete data → 0', async () => {
    const s = db({ athletes: null as unknown as Row[] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(0);
  });

  it('a person with no name is skipped', async () => {
    const s = db({ athletes: [{ ...dana, name: null }, { ...yoni, name: '' }] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(0);
  });

  it('test accounts and hidden (U21) athletes get no club post', async () => {
    hidden.mockResolvedValue(new Set(['a1']));
    const s = db({ athletes: [dana, yoni] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(1);
    expect((s.inserts[0].payload as { birthdayOf: string }).birthdayOf).toBe('a2');
  });

  it('opts.athleteId narrows to one person', async () => {
    const s = db({ athletes: [dana, yoni] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW, { athleteId: 'a2' })).toBe(1);
    expect(gateMany).toHaveBeenCalledWith('birthday', ['a2'], expect.anything());
  });

  it('opts.athleteId for someone not born today → 0', async () => {
    const s = db({ athletes: [dana, notToday] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW, { athleteId: 'a3' })).toBe(0);
  });
});

describe('publishBirthdayPosts — the post', () => {
  it('inserts one club announcement tagging the person, dated now', async () => {
    const s = db({ athletes: [dana] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(1);
    expect(s.inserts).toEqual([{
      type: 'announcement',
      author_athlete_id: null,
      body: '🎂 היום יום ההולדת של @[Dana](a1)! מזל טוב 🎉',
      payload: { birthdayOf: 'a1', honoreeId: 'a1', date: TODAY, until: TODAY },
      occurred_at: NOW.toISOString(),
    }]);
  });

  it('until follows the club birthday-days setting (inclusive last day)', async () => {
    const s = db({ athletes: [dana], days: '3' });
    await publishBirthdayPosts(s.client, TODAY, NOW);
    expect((s.inserts[0].payload as { until: string }).until).toBe('2026-12-20');
    expect(s.chains.find((c) => c.table === 'app_settings')!.calls)
      .toContainEqual({ m: 'eq', a: ['key', 'celebration-birthday-days'] });
  });

  it('an invalid birthday-days setting falls back to 1 day', async () => {
    const s = db({ athletes: [dana], days: '5' });
    await publishBirthdayPosts(s.client, TODAY, NOW);
    expect((s.inserts[0].payload as { until: string }).until).toBe(TODAY);
  });

  it('a manual until_at is used as the until day', async () => {
    instances.mockResolvedValue({ map: new Map([[`a1:${TODAY}`, inst('a1', { until_at: '2026-12-22T10:00:00Z' })]]), ready: true });
    const s = db({ athletes: [dana] });
    await publishBirthdayPosts(s.client, TODAY, NOW);
    expect((s.inserts[0].payload as { until: string }).until).toBe('2026-12-22');
  });

  // `until` is the inclusive last day (celebration-days.ts); effectiveFor().until is the first moment it is over.
  it.each([[1, TODAY], [2, '2026-12-19'], [3, '2026-12-20'], [14, '2026-12-31']])(
    'a display_days override of %i ends on %s, as the same number in the club setting would', async (display_days, last) => {
      instances.mockResolvedValue({ map: new Map([[`a1:${TODAY}`, inst('a1', { display_days })]]), ready: true });
      const s = db({ athletes: [dana], days: '7' });
      await publishBirthdayPosts(s.client, TODAY, NOW);
      expect((s.inserts[0].payload as { until: string }).until).toBe(last);
    });

  it('a display_days override with a later hour the same day still counts that day', async () => {
    instances.mockResolvedValue({ map: new Map([[`a1:${TODAY}`, inst('a1', { display_days: 1, publish_at: '2026-12-18T07:30:00Z' })]]), ready: true });
    const s = db({ athletes: [dana] });
    await publishBirthdayPosts(s.client, TODAY, NOW);
    expect((s.inserts[0].payload as { until: string }).until).toBe(TODAY);
  });

  it('a publish time set to the day before still counts from the birthday, when the post goes up', async () => {
    instances.mockResolvedValue({ map: new Map([[`a1:${TODAY}`, inst('a1', { display_days: 1, publish_at: '2026-12-17T07:30:00Z' })]]), ready: true });
    const s = db({ athletes: [dana] });
    await publishBirthdayPosts(s.client, TODAY, NOW);
    expect((s.inserts[0].payload as { until: string }).until).toBe(TODAY);
  });

  it('a hand-set end wins over a hand-set number of days', async () => {
    instances.mockResolvedValue({ map: new Map([[`a1:${TODAY}`, inst('a1', { display_days: 1, until_at: '2026-12-22T10:00:00Z' })]]), ready: true });
    const s = db({ athletes: [dana] });
    await publishBirthdayPosts(s.client, TODAY, NOW);
    expect((s.inserts[0].payload as { until: string }).until).toBe('2026-12-22');
  });

  it.each([
    ['circle', { circleOnly: true }],
    ['feed', { noCircle: true }],
    ['both', {}],
  ])('placement %s sets the right payload flag', async (placement, flags) => {
    instances.mockResolvedValue({ map: new Map([[`a1:${TODAY}`, inst('a1', { placement: placement as 'feed' })]]), ready: true });
    const s = db({ athletes: [dana] });
    await publishBirthdayPosts(s.client, TODAY, NOW);
    const p = s.inserts[0].payload as Record<string, unknown>;
    expect(p.circleOnly).toBe((flags as Record<string, unknown>).circleOnly);
    expect(p.noCircle).toBe((flags as Record<string, unknown>).noCircle);
  });

  it('before 06:00 Israel nothing is posted yet', async () => {
    const s = db({ athletes: [dana] });
    expect(await publishBirthdayPosts(s.client, TODAY, new Date('2026-12-18T03:59:00Z'))).toBe(0);
    expect(s.inserts).toEqual([]);
  });

  it('a postponed person waits for their own time; the rest post', async () => {
    instances.mockResolvedValue({ map: new Map([[`a1:${TODAY}`, inst('a1', { publish_at: '2026-12-18T15:00:00Z' })]]), ready: true });
    const s = db({ athletes: [dana, yoni] });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(1);
    expect((s.inserts[0].payload as { birthdayOf: string }).birthdayOf).toBe('a2');
    const later = db({ athletes: [dana] });
    expect(await publishBirthdayPosts(later.client, TODAY, new Date('2026-12-18T15:00:00Z'))).toBe(1);
  });

  it('once each: an existing post for the person and day is not repeated', async () => {
    const s = db({ athletes: [dana, yoni], existing: new Set(['a1']) });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(1);
    expect(s.inserts.map((p) => (p.payload as { birthdayOf: string }).birthdayOf)).toEqual(['a2']);
    const check = s.chains.find((c) => c.table === 'feed_items')!.calls;
    expect(check).toEqual(expect.arrayContaining([
      { m: 'eq', a: ['type', 'announcement'] },
      { m: 'eq', a: ['payload->>birthdayOf', 'a1'] },
      { m: 'eq', a: ['payload->>date', TODAY] },
    ]));
  });

  it('a failed insert is warned, not counted, and does not stop the others', async () => {
    const s = db({ athletes: [dana, yoni], insertError: (p) => ((p.payload as { birthdayOf: string }).birthdayOf === 'a1' ? 'dup' : null) });
    expect(await publishBirthdayPosts(s.client, TODAY, NOW)).toBe(1);
    expect(warn).toHaveBeenCalledWith('publishBirthdayPosts a1 failed:', 'dup');
  });
});

describe('publishBirthdayPosts — never throws', () => {
  it('a thrown settings read → 0 with a warning', async () => {
    settingsOf.mockRejectedValue(new Error('down'));
    expect(await publishBirthdayPosts(db({}).client, TODAY, NOW)).toBe(0);
    expect(warn).toHaveBeenCalledWith('publishBirthdayPosts failed:', expect.stringMatching(/^\w+$/));
  });

  it('a thrown DB call → 0 with a warning', async () => {
    expect(await publishBirthdayPosts(db({ throwOn: 'athletes' }).client, TODAY, NOW)).toBe(0);
    expect(warn).toHaveBeenCalledWith('publishBirthdayPosts failed:', expect.stringMatching(/^\w+$/));
  });

  it('a failed hidden-ids lookup → 0', async () => {
    hidden.mockRejectedValue(new Error('youth read'));
    expect(await publishBirthdayPosts(db({ athletes: [dana] }).client, TODAY, NOW)).toBe(0);
  });

  it('a failed gate read → 0', async () => {
    gateMany.mockRejectedValue(new Error('gate'));
    expect(await publishBirthdayPosts(db({ athletes: [dana] }).client, TODAY, NOW)).toBe(0);
  });
});
