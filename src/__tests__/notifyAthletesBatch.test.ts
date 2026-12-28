import { beforeEach, describe, expect, it, vi } from 'vitest';

// Q-083 gate finding (16.12): a `copy:` fan-out read each recipient's language with its own
// query. notifyAthletes reads the whole fan-out's languages in one query and passes each one
// down; the wording must still follow each recipient's own setting.

const h = vi.hoisted(() => ({
  localeReads: 0,
  rows: [] as Array<{ audience_id: string; title_he?: string }>,
  english: new Set<string>(),
}));

function fakeDb(): unknown {
  let table = '';
  let cols = '';
  let ids: string[] = [];
  const result = () => {
    if (table === 'athletes' && cols.includes('notification_prefs') && ids.length) {
      return { data: ids.map((id) => ({ id, notification_prefs: { language: h.english.has(id) ? 'en' : 'he' } })), error: null };
    }
    return { data: [], error: null, count: 0 };
  };
  const chain: unknown = new Proxy({}, {
    get(_t, prop: string) {
      if (prop === 'then') return (res: (v: unknown) => unknown) => Promise.resolve(result()).then(res);
      if (prop === 'from') return (t: string) => { table = t; cols = ''; ids = []; return chain; };
      if (prop === 'select') return (c: string) => { cols = c ?? ''; return chain; };
      if (prop === 'in') return (col: string, v: string[]) => {
        if (table === 'athletes' && col === 'id' && cols === 'id, notification_prefs') { ids = v; h.localeReads++; }
        return chain;
      };
      if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(result());
      if (prop === 'insert') return (r: unknown) => {
        if (table === 'scheduled_notifications') for (const x of (Array.isArray(r) ? r : [r]) as typeof h.rows) h.rows.push(x);
        return chain;
      };
      return () => chain;
    },
  });
  return chain;
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb() }));

import { notifyAthlete, notifyAthletes, NOTIFY_FANOUT_CONCURRENCY } from '@/lib/push';

const ids = Array.from({ length: 25 }, (_, i) => `a${i}`);
const opts = (athleteId: string) => ({
  athleteId, kind: 'plan_published', url: '/today',
  copy: (locale: 'he' | 'en') => ({ title: locale === 'en' ? 'Plan is up' : 'התוכנית עלתה', body: '' }),
});

beforeEach(() => { h.localeReads = 0; h.rows = []; h.english = new Set(['a3', 'a17']); });

describe('notifyAthletes — one language read per fan-out', () => {
  it('reads every recipient language in one query, where one-by-one reads 25', async () => {
    for (const id of ids) await notifyAthlete(opts(id));
    const oneByOne = h.localeReads;
    h.localeReads = 0;
    await notifyAthletes(ids.map(opts));
    expect(oneByOne - h.localeReads).toBe(ids.length - 1);
  });

  it('each recipient still gets their own language', async () => {
    const res = await notifyAthletes(ids.map(opts));
    expect(res).toHaveLength(ids.length);
    expect(res.every((r) => r.status === 'fulfilled')).toBe(true);
    const titles = new Map(h.rows.map((r) => [r.audience_id, r.title_he]));
    expect(titles.get('a3')).toBe('Plan is up');
    expect(titles.get('a17')).toBe('Plan is up');
    expect(titles.get('a0')).toBe('התוכנית עלתה');
  });

  it('a caller-supplied locale skips the read', async () => {
    await notifyAthletes(ids.map((id) => ({ ...opts(id), locale: 'he' as const })));
    expect(h.localeReads).toBe(0);
  });

  it('caps concurrency at 10', () => {
    expect(NOTIFY_FANOUT_CONCURRENCY).toBe(10);
  });
});

describe('onStart — before anything leaves', () => {
  it('called before the inbox row is written, and not when the words could not be made', async () => {
    const before: number[] = [];
    await notifyAthlete({ ...opts('a1'), onStart: () => { before.push(h.rows.length); } });
    expect(before[0]).toBe(0);
    expect(h.rows).toHaveLength(1);
    const started = vi.fn();
    await expect(notifyAthlete({ ...opts('a1'), copy: () => { throw new Error('no words'); }, onStart: started })).rejects.toThrow('no words');
    expect(started).not.toHaveBeenCalled();
    expect(h.rows).toHaveLength(1);
  });
});
