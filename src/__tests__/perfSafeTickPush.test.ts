import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONFIRM_MS, IMPORTANT_KINDS, groupByPush, importantToConfirm, lastHalfHour, pushHealthSince,
  readDeliveries, silentPeople, tally, type DeliveryRow,
} from '@/lib/push-deliveries';
import { qualitySessionCopy } from '@/lib/notifications/catalog';

// EFFICIENCY Q7 item 4 (no behaviour change) on cron/tick: the push-health read reaches back
// 48 h only on the 09:00 tick, and the quality-session push goes through notifyAthletes.

const tick = readFileSync('src/app/api/cron/tick/route.ts', 'utf8');

describe('push health: a 60-minute read outside 09:00 judges exactly the same rows', () => {
  const now = new Date('2026-12-21T10:17:00.000Z');
  const nowMs = now.getTime();
  // Every minute of two days, a few kinds and states; the rows right on the 10/40/60-minute
  // edges included (to the millisecond and one either side).
  const rows: DeliveryRow[] = [];
  const kinds = [...IMPORTANT_KINDS, 'feed_like', 'push_health'];
  const edges = [CONFIRM_MS, 40 * 60_000, 60 * 60_000].flatMap((e) => [e - 1, e, e + 1]);
  const ages = [...Array.from({ length: 48 * 60 }, (_, m) => m * 60_000 + 7_000), ...edges];
  ages.forEach((age, i) => rows.push({
    id: `r${String(i).padStart(5, '0')}`, nid: `n${Math.floor(i / 3)}`, athlete_id: `a${i % 7}`, subscription_id: null,
    kind: kinds[i % kinds.length], title: 't', sent_at: new Date(nowMs - age).toISOString(),
    accepted: i % 5 !== 0, error: null, shown_at: i % 4 === 0 ? new Date(nowMs - age + 1000).toISOString() : null,
  }));
  rows.sort((a, b) => (a.sent_at < b.sent_at ? 1 : a.sent_at > b.sent_at ? -1 : a.id.localeCompare(b.id)));

  /** readDeliveries' statement against `rows`: gte, newest first, 1000-row pages. */
  const db = () => {
    let pages = 0;
    const client = {
      from: () => {
        let since = '';
        let from = 0, to = 0;
        const chain: Record<string, unknown> = {
          select: () => chain, order: () => chain,
          gte: (_k: string, v: string) => { since = v; return chain; },
          range: (a: number, b: number) => { from = a; to = b; return chain; },
          then: (ok: (v: unknown) => unknown) => {
            pages++;
            return Promise.resolve({ data: rows.filter((r) => r.sent_at >= since).slice(from, to + 1), error: null }).then(ok);
          },
        };
        return chain;
      },
    };
    return { client, pages: () => pages };
  };

  it('48 h at 09:00 only', () => {
    expect(Date.parse(pushHealthSince(now, 9))).toBe(nowMs - 48 * 3600_000);
    for (const hour of [0, 8, 10, 20, 23]) expect(Date.parse(pushHealthSince(now, hour))).toBe(nowMs - 60 * 60_000);
  });

  it('rules 1 and 3 see the same rows, from one page instead of three', async () => {
    const wide = db();
    const all = (await readDeliveries(wide.client as never, new Date(nowMs - 48 * 3600_000).toISOString()))!;
    const narrow = db();
    const recent = (await readDeliveries(narrow.client as never, pushHealthSince(now, 10)))!;
    expect(all.length).toBe(rows.length);
    expect(narrow.pages()).toBe(1);
    expect(wide.pages()).toBe(3);
    const judge = (rs: DeliveryRow[]) => rs.filter((r) => r.kind !== 'push_health');
    // Rule 1: same rows, same groups.
    expect(importantToConfirm(judge(recent), nowMs)).toEqual(importantToConfirm(judge(all), nowMs));
    expect(groupByPush(importantToConfirm(judge(recent), nowMs), nowMs)).toEqual(groupByPush(importantToConfirm(judge(all), nowMs), nowMs));
    expect(importantToConfirm(judge(all), nowMs).length).toBeGreaterThan(0);
    // Rule 3: same rows, same tally.
    expect(lastHalfHour(judge(recent), nowMs)).toEqual(lastHalfHour(judge(all), nowMs));
    expect(tally(lastHalfHour(judge(recent), nowMs), nowMs)).toEqual(tally(lastHalfHour(judge(all), nowMs), nowMs));
  });

  it('rule 2 still gets the two days at 09:00', async () => {
    const at9 = new Date('2026-12-21T07:00:00.000Z'); // 09:00 Israel; the hour is passed in, not derived
    const read = (await readDeliveries(db().client as never, pushHealthSince(at9, 9)))!;
    expect(silentPeople(read, 3, nowMs)).toEqual(silentPeople(rows.filter((r) => r.sent_at >= pushHealthSince(at9, 9)), 3, nowMs));
  });

  it('the predicates are the ones the tick had inline', () => {
    const r = (ageMs: number, kind = 'quality_session') => ({ ...rows[0], kind, sent_at: new Date(nowMs - ageMs).toISOString() });
    const inline1 = (x: DeliveryRow) => IMPORTANT_KINDS.includes(x.kind ?? '') && nowMs - Date.parse(x.sent_at) >= CONFIRM_MS && nowMs - Date.parse(x.sent_at) < 60 * 60_000;
    const inline3 = (x: DeliveryRow) => nowMs - Date.parse(x.sent_at) >= CONFIRM_MS && nowMs - Date.parse(x.sent_at) < 40 * 60_000;
    const sample = [...edges, 0, 5 * 60_000, 30 * 60_000, 2 * 3600_000].flatMap((a) => [r(a), r(a, 'feed_like')]);
    expect(importantToConfirm(sample, nowMs)).toEqual(sample.filter(inline1));
    expect(lastHalfHour(sample, nowMs)).toEqual(sample.filter(inline3));
  });

  it('the tick reads through pushHealthSince and judges with the shared predicates', () => {
    expect(tick).toContain('readDeliveries(supabase, pushHealthSince(now, hour))');
    expect(tick).toContain('importantToConfirm(judged, nowMs)');
    expect(tick).toContain('lastHalfHour(judged, nowMs)');
    expect(tick).not.toContain('48 * 3600_000');
  });
});

// ── The quality-session fan-out ────────────────────────────────────────────────────────────
const h = vi.hoisted(() => ({
  localeReads: 0,
  inbox: [] as Array<Record<string, unknown>>,
  deliveries: [] as Array<Record<string, unknown>>,
  english: new Set<string>(),
}));

function fakeDb(): unknown {
  let table = '';
  let cols = '';
  let ids: string[] = [];
  const result = () => {
    if (table === 'athletes' && cols === 'id, notification_prefs' && ids.length) {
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
        const list = (Array.isArray(r) ? r : [r]) as Array<Record<string, unknown>>;
        if (table === 'scheduled_notifications') h.inbox.push(...list);
        if (table === 'push_deliveries') h.deliveries.push(...list);
        return chain;
      };
      return () => chain;
    },
  });
  return chain;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb() }));

const { notifyAthlete, notifyAthletes } = await import('@/lib/push');

describe('quality-session push: notifyAthletes sends what the loop sent', () => {
  const today = '2026-12-21';
  const tag = `qualitySession:${today}`;
  const push = { copy: (locale: 'he' | 'en') => qualitySessionCopy(locale, { workout: 'Intervals 6x800', finished: 4 }) };
  const ids = Array.from({ length: 14 }, (_, i) => `s${i}`);
  const opts = (athleteId: string) => ({ athleteId, kind: 'quality_session', url: `/dashboard/quality-session?date=${today}`, tag, ...push });
  // What is compared: everything but the send time and the delivery's random id.
  const strip = (rows: Array<Record<string, unknown>>) => rows
    .map(({ last_sent_at: _l, nid: _n, ...rest }) => rest)
    .sort((a, b) => String(a.audience_id ?? a.athlete_id).localeCompare(String(b.audience_id ?? b.athlete_id)));

  beforeEach(() => { h.localeReads = 0; h.inbox = []; h.deliveries = []; h.english = new Set(['s2', 's9']); });

  it('the same inbox rows and delivery rows, each in its own language, with one language read', async () => {
    for (const id of ids) await notifyAthlete(opts(id));
    const loop = { inbox: strip(h.inbox), deliveries: strip(h.deliveries), reads: h.localeReads };
    h.inbox = []; h.deliveries = []; h.localeReads = 0;
    const res = await notifyAthletes(ids.map(opts));
    expect(res.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(strip(h.inbox)).toEqual(loop.inbox);
    expect(strip(h.deliveries)).toEqual(loop.deliveries);
    expect(loop.inbox).toHaveLength(ids.length);
    expect(loop.inbox.find((r) => r.audience_id === 's2')?.title_he).toBe(qualitySessionCopy('en', { workout: 'Intervals 6x800', finished: 4 }).title);
    expect(loop.inbox.find((r) => r.audience_id === 's0')?.title_he).toBe(qualitySessionCopy('he', { workout: 'Intervals 6x800', finished: 4 }).title);
    expect(loop.reads).toBe(ids.length);
    expect(h.localeReads).toBe(1);
  });

  it('the tick fans out once, and a failed send still fails the stage', () => {
    const stage = tick.slice(tick.indexOf('const tag = `qualitySession:'), tick.indexOf("cron.fail('quality session push'"));
    expect(stage).toMatch(/await notifyAthletes\(ids\.map\(\(athleteId\) => \(\{/);
    expect(stage).not.toMatch(/for \(const athleteId of ids\)/);
    expect(stage.indexOf("if (failedSend) throw failedSend.reason")).toBeGreaterThan(-1);
    // Inside the claim: a throw there gives it back when nobody was told.
    expect(stage.indexOf('sendOnce(tag')).toBeLessThan(stage.indexOf('await notifyAthletes('));
    expect(stage.indexOf('if (failedSend) throw')).toBeLessThan(stage.indexOf('return ids.length'));
  });
});
