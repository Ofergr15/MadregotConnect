import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The review pushes (cron/tick → runSessionReviewPushes): 10:00–14:00 Israel on a Tuesday or Friday
 * quality morning, once per runner who took part; 18:00–21:00 on Saturday for the plan week ending that
 * day, once per runner who ran in it. Only with the switch on and only for those who have not answered.
 */

type Row = Record<string, unknown>;

const workout = vi.fn((): Row | null => ({ name: 'Intervals', type: 'intervals' }));
const onlyPublished: unknown[] = [];
vi.mock('@/lib/quality-session/server', () => ({ loadQualityWorkout: async (_db: unknown, _d: string, only?: unknown) => { onlyPublished.push(only); return workout(); } }));

const came = vi.fn(() => ['a', 'b', 'answered', 'coach', 'off']);
const missing = vi.hoisted(() => ({ value: false }));
vi.mock('@/lib/attendance/real-server', () => ({
  sessionsBetween: async (_db: unknown, from: string) => [{ date: from, held: true, groups: [], came: came(), said: [], ...(missing.value ? { runsMissing: true } : {}) }],
  presenceBetween: async () => marks(),
}));
const marks = vi.fn((): Record<string, unknown> | null => ({}));

const rows = vi.fn((): Row[] => [{ feature: 'session_review', scope_type: 'squad', scope_id: 'g1', enabled: true }]);
vi.mock('@/lib/features/server', () => ({ enablementRows: async () => rows() }));

const pushes: Array<{ athleteId: string; kind: string; url: string; title: string }> = [];
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: { athleteId: string; kind: string; url: string; copy: (l: 'he') => { title: string } }) => {
    pushes.push({ athleteId: o.athleteId, kind: o.kind, url: o.url, title: o.copy('he').title });
    return { subscriptions: 1, delivered: 1 };
  },
}));

let ledger: Row[] = [];
const activities: Row[] = [
  { athlete_id: 'a', activity_type: 'running', start_time: '2026-12-14T06:00:00' },
  { athlete_id: 'b', activity_type: 'cycling', start_time: '2026-12-15T06:00:00' },
  { athlete_id: 'b', activity_type: 'running', start_time: '2026-12-20T06:00:00' }, // next week
  { athlete_id: 'answered', activity_type: 'running', start_time: '2026-12-16T06:00:00' },
  { athlete_id: 'coach', activity_type: 'running', start_time: '2026-12-16T06:00:00' },
];
const reviews: Row[] = [
  { athlete_id: 'answered', kind: 'session', review_date: '2026-12-15' },
  { athlete_id: 'answered', kind: 'week', review_date: '2026-12-13' },
];
const athletes: Row[] = [
  { id: 'a', name: 'A', status: 'active', approved: true, group_id: 'g1', role: 'runner' },
  { id: 'b', name: 'B', status: 'active', approved: true, group_id: 'g1', role: 'runner' },
  { id: 'answered', name: 'C', status: 'active', approved: true, group_id: 'g1', role: 'runner' },
  { id: 'coach', name: 'Coach', status: 'active', approved: true, group_id: 'g1', role: 'coach' },
  { id: 'off', name: 'Off', status: 'active', approved: true, group_id: 'g2', role: 'runner' },
];

function fakeDb(failing?: string, missingTable?: string) {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      const data = (): Row[] => {
        const src = table === 'athletes' ? athletes
          : table === 'scheduled_notifications' ? ledger
            : table === 'session_reviews' ? reviews
              : table === 'athlete_activities' ? activities
                : [];
        return src.filter((r) => filters.every((f) => f(r)));
      };
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => { filters.push((r) => r[k] === undefined || r[k] === v); return q; },
        in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return q; },
        like: (k: string, p: string) => { filters.push((r) => String(r[k]).startsWith(p.replace('%', ''))); return q; },
        gte: (k: string, v: string) => { filters.push((r) => String(r[k]) >= v); return q; },
        lt: (k: string, v: string) => { filters.push((r) => String(r[k]) < v); return q; },
        order: () => q,
        range: () => q,
        limit: () => q,
        insert: async (row: Row) => { ledger.push(row); return { error: null }; },
        then: (res: (v: { data: Row[] | null; error: { message: string } | null }) => unknown) =>
          res(table === failing ? { data: null, error: { message: 'timeout' } }
            : table === missingTable ? { data: null, error: { code: '42P01', message: 'missing' } as never } : { data: data(), error: null }),
      };
      return q;
    },
  };
}

// 2026-12-15 is a Tuesday; 08:30 UTC = 10:30 Israel (UTC+2).
const TUE_1030 = new Date('2026-12-15T08:30:00Z');

describe('runSessionReviewPushes', () => {
  beforeEach(() => {
    pushes.length = 0;
    ledger = [];
    workout.mockReturnValue({ name: 'Intervals', type: 'intervals' });
    rows.mockReturnValue([{ feature: 'session_review', scope_type: 'squad', scope_id: 'g1', enabled: true }]);
  });

  it('asks each participant once, skipping coaches, those who answered and those with the switch off', async () => {
    const { runSessionReviewPushes } = await import('@/lib/session-review/server');
    const db = fakeDb() as never;
    const first = await runSessionReviewPushes(db, TUE_1030);
    expect(first).toEqual({ kind: 'session', date: '2026-12-15', participants: 4, sent: 2 });
    expect(pushes.map((p) => p.athleteId).sort()).toEqual(['a', 'b']);
    expect(pushes[0]).toMatchObject({ kind: 'session_review_prompt', url: '/dashboard/session-review?date=2026-12-15' });
    // The session comes from the published week only, and each runner's ledger row has an id of its own tag.
    expect(onlyPublished.every((o) => (o as { published?: boolean } | undefined)?.published === true)).toBe(true);
    const ids = ledger.map((r) => r.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id as string))).toBe(true);

    const again = await runSessionReviewPushes(db, new Date('2026-12-15T09:30:00Z'));
    expect(again.sent).toBe(0);
    expect(pushes).toHaveLength(2);
  });

  it('sends nothing when it cannot read who was already asked or who answered', async () => {
    const { runSessionReviewPushes } = await import('@/lib/session-review/server');
    for (const table of ['scheduled_notifications', 'session_reviews']) {
      await expect(runSessionReviewPushes(fakeDb(table) as never, TUE_1030)).rejects.toBeTruthy();
    }
    expect(pushes).toEqual([]);
    expect(ledger).toEqual([]);
  });

  it('sends nothing when the coach marks or the morning’s runs cannot be read', async () => {
    const { runSessionReviewPushes } = await import('@/lib/session-review/server');
    marks.mockReturnValue(null);
    await expect(runSessionReviewPushes(fakeDb() as never, TUE_1030)).rejects.toBeTruthy();
    expect(pushes).toEqual([]);
    marks.mockReturnValue({});
    missing.value = true;
    await expect(runSessionReviewPushes(fakeDb() as never, TUE_1030)).rejects.toBeTruthy();
    expect(pushes).toEqual([]);
    missing.value = false;
  });

  it('reads a missing coach-marks table as no marks, not as a failed read', async () => {
    const { runSessionReviewPushes } = await import('@/lib/session-review/server');
    marks.mockReturnValue(null);
    expect((await runSessionReviewPushes(fakeDb(undefined, 'practice_presence') as never, TUE_1030)).sent).toBe(2);
    marks.mockReturnValue({});
  });

  it('stays quiet outside the window, on other days, on an easy morning and with no switch on', async () => {
    const { runSessionReviewPushes } = await import('@/lib/session-review/server');
    const db = fakeDb() as never;
    expect((await runSessionReviewPushes(db, new Date('2026-12-15T07:30:00Z'))).skipped).toBe('not now'); // 09:30
    expect((await runSessionReviewPushes(db, new Date('2026-12-15T12:00:00Z'))).sent).toBe(0); // 14:00
    expect((await runSessionReviewPushes(db, new Date('2026-12-17T08:30:00Z'))).sent).toBe(0); // Thursday
    workout.mockReturnValue(null);
    expect((await runSessionReviewPushes(db, TUE_1030)).skipped).toBe('no session');
    workout.mockReturnValue({ name: 'Intervals', type: 'intervals' });
    rows.mockReturnValue([]);
    expect((await runSessionReviewPushes(db, TUE_1030)).skipped).toBe('off');
    expect(pushes).toEqual([]);
  });

  it('asks after a long run too', async () => {
    const { runSessionReviewPushes } = await import('@/lib/session-review/server');
    workout.mockReturnValue({ name: 'Long 30 km', type: 'long_run', long: true });
    const run = await runSessionReviewPushes(fakeDb() as never, new Date('2026-12-18T08:30:00Z')); // Friday 10:30
    expect(run).toMatchObject({ kind: 'session', date: '2026-12-18', sent: 3 }); // Tuesday's answer doesn't count for Friday
    expect(pushes[0].title).toBe('📋 איך היה האימון הבוקר?');
  });

  it('on Saturday evening asks everyone who ran that plan week, once', async () => {
    const { runSessionReviewPushes } = await import('@/lib/session-review/server');
    rows.mockReturnValue([{ feature: 'session_review', scope_type: 'club', scope_id: '*', enabled: true }]);
    const db = fakeDb() as never;
    // 2026-12-19 is the Saturday closing the week of Sunday 2026-12-13; 16:30 UTC = 18:30 Israel.
    expect((await runSessionReviewPushes(db, new Date('2026-12-19T14:30:00Z'))).skipped).toBe('not now'); // 16:30
    const first = await runSessionReviewPushes(db, new Date('2026-12-19T16:30:00Z'));
    expect(first).toEqual({ kind: 'week', date: '2026-12-13', participants: 2, sent: 1 });
    expect(pushes).toEqual([{ athleteId: 'a', kind: 'week_review_prompt', url: '/dashboard/session-review?kind=week&date=2026-12-13', title: '📋 איך היה השבוע?' }]);
    expect((await runSessionReviewPushes(db, new Date('2026-12-19T18:00:00Z'))).sent).toBe(0);
    expect((await runSessionReviewPushes(db, new Date('2026-12-19T19:30:00Z'))).skipped).toBe('not now'); // 21:30
  });
});
